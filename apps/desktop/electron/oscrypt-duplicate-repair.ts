/**
 * Linux, Secret Service (GNOME Keyring, KeePassXC, ...): repair a keyring that
 * ALREADY holds two or more os_crypt keys for this app, so the store stops
 * being one keyring-daemon restart away from "locked".
 *
 * The problem (oscrypt-settle.ts stops NEW duplicates; this is for people who
 * already have them). A first-launch race could create two items with
 * attribute `application: Cipherline` (schema chrome_libsecret_os_crypt_password_v2).
 * store.key is wrapped with ONE of them. Chromium's sync client (safeStorage)
 * and async client (cookie encryption) both search on `{application}` only
 * (measured, dbus-monitor) and take the FIRST item the keyring returns; GNOME
 * Keyring's order changes across daemon restarts (measured: 5 items, 3
 * different orders over 3 sessions). So the store opens or locks depending on
 * the session, and recovering with the recovery key does not help for long:
 * it re-wraps with whichever item came first that session.
 * `safeStorage.decryptStringAsync` is no way out: both clients pick the same
 * first item.
 *
 * The repair, run BEFORE safeStorage's first synchronous call (so the sync
 * client has not fetched and cached a key yet):
 *   1. one D-Bus connection (secret-service-client.ts): SearchItems
 *      {application} and {our quarantine marker}; with fewer than two items
 *      there is nothing to do and nothing more is read;
 *   2. GetSecrets of every candidate (a "plain" session, like Chromium's own
 *      async client), and decode store.key with each (oscrypt-v11.ts);
 *   3. an item "opens" the store when store.key decodes under it to 64 hex
 *      characters AND that key decrypts the vault (the caller's check: the
 *      same AES-GCM test recoverWithKey uses);
 *   4. the active set becomes exactly the items that open the store: items
 *      that do not open it are QUARANTINED (their `application` attribute is
 *      renamed, so neither Chromium client finds them; the original value and
 *      the time are recorded in two `cipherline:` attributes), and an item we
 *      quarantined earlier that DOES open it is restored. Restores go first, so
 *      no intermediate state has fewer openers active than before;
 *   5. a second SearchItems checks the keyring now returns exactly the openers.
 * The sync call that follows then finds only the right item, in any order,
 * after any number of restarts.
 *
 * Invariants (each one unit-tested):
 *   - NEVER deletes a keyring item; never creates one; never changes a secret,
 *     a label or a collection. The only write is an item's Attributes, and it
 *     is reversible (the original application name is kept on the item).
 *   - NEVER writes store.key or the vault. Nothing is re-wrapped.
 *   - An item that opens the store is never quarantined. When NO item opens
 *     it, the keyring is left exactly as found and the store reports locked,
 *     as today. (With an empty vault, "opens" rests on the v11 padding and the
 *     64 hex characters alone, which is still certain: see oscrypt-v11.ts.)
 *   - Locked items, an item with an unexpected schema, a missing secret, a
 *     service that is not running (NO_AUTO_START), a timeout or any D-Bus
 *     error: nothing is written, or the writes stop where they are (every
 *     write already made moved a non-opener aside or put an opener back).
 *   - Our own quarantine is self-reversing: if two stores ever share the item
 *     namespace (two user-data dirs under one app name), each launch restores
 *     the item ITS store.key needs, so neither is ever worse off than today.
 *
 * Pure apart from the injected keyring and clock: no `electron` import.
 */
import { isV11Blob, unwrapV11 } from './oscrypt-v11';
import type { SecretItemsKeyring } from './secret-service-client';

export const OS_CRYPT_V2_SCHEMA = 'chrome_libsecret_os_crypt_password_v2';
/** Set on a quarantined item: the `application` value it had. Also how we find our quarantined items again. */
export const QUARANTINE_FROM_ATTR = 'cipherline:quarantined-from-application';
/** Set on a quarantined item: when (ISO 8601). */
export const QUARANTINE_AT_ATTR = 'cipherline:quarantined-at';
/** The `application` value a quarantined item gets: no Chromium client searches for it. */
export function quarantinedApplication(app: string): string { return `${app} (quarantined duplicate key)`; }

/** The whole repair, connect to verify. A healthy keyring answers in milliseconds. */
export const OSCRYPT_REPAIR_BUDGET_MS = 5_000;
/** Per D-Bus call. */
export const OSCRYPT_REPAIR_CALL_MS = 2_000;
/** The one automatic relaunch after a repair made on the locked path carries this; it never relaunches again. */
export const OSCRYPT_REPAIR_RELAUNCH_ARG = '--oscrypt-repair-relaunch';
/** `CIPHERLINE_OSCRYPT_REPAIR=off`: never run (support lever, and the repro's control arm). */
export const OSCRYPT_REPAIR_ENV = 'CIPHERLINE_OSCRYPT_REPAIR';

/** Same gate as the settle wait (oscrypt-settle.ts): only the Secret Service backend has this problem. */
export function shouldRepairOsCrypt(platform: string, backend: string | null | undefined, env: Record<string, string | undefined>): boolean {
    return platform === 'linux' && backend === 'gnome_libsecret' && env[OSCRYPT_REPAIR_ENV] !== 'off';
}

export type RepairPhase =
    /** Every launch with a wrapped store.key, before the first sync safeStorage call. */
    | 'before-first-call'
    /** safeStorage could not unwrap store.key (the keyring may have been locked before, so step 1 could not read secrets). */
    | 'after-unlock-failure';

export interface RepairItem {
    path: string;
    attributes: Record<string, string>;
    /** Found by our quarantine marker rather than by `application`. */
    quarantined: boolean;
    secret: Buffer | null;
}

export type NoRepairReason =
    /** Fewer than two items: nothing to choose between (or, before the first call, fewer than two ACTIVE ones). */
    | 'single'
    /** An item is locked: its secret cannot be read without a prompt. Untouched. */
    | 'items-locked'
    /** An item does not look like os_crypt's (or our quarantine's): not ours to judge. Untouched. */
    | 'unexpected-item'
    /** The keyring did not hand over a secret we asked for. Untouched. */
    | 'secret-missing'
    /** No item opens store.key: nothing to keep. Untouched; the store stays locked as before. */
    | 'no-candidate'
    /** Every active item opens it and none of ours is set aside wrongly: nothing to do. */
    | 'clean'
    /** store.key is not a v11 blob (absent, plaintext, or another backend's format). */
    | 'not-v11';

export type RepairPlan =
    | { action: 'none'; why: NoRepairReason }
    | { action: 'apply'; keep: string[]; restore: string[]; quarantine: string[] };

function isActiveOsCryptItem(a: Record<string, string>, app: string): boolean {
    return a.application === app && a['xdg:schema'] === OS_CRYPT_V2_SCHEMA && a[QUARANTINE_FROM_ATTR] === undefined;
}

function isOurQuarantinedItem(a: Record<string, string>, app: string): boolean {
    return a[QUARANTINE_FROM_ATTR] === app && a.application === quarantinedApplication(app) && a['xdg:schema'] === OS_CRYPT_V2_SCHEMA;
}

/**
 * Which items to restore and which to quarantine. Pure. `opens(secret)`
 * decides whether store.key unwraps under that item's password to a key that
 * opens the vault.
 */
export function planOsCryptRepair(input: { app: string; items: RepairItem[]; opens: (secret: Buffer) => boolean }): RepairPlan {
    const { app, items } = input;
    if (items.length < 2) return { action: 'none', why: 'single' };
    if (new Set(items.map(i => i.path)).size !== items.length) return { action: 'none', why: 'unexpected-item' };
    for (const it of items) {
        const ok = it.quarantined ? isOurQuarantinedItem(it.attributes, app) : isActiveOsCryptItem(it.attributes, app);
        if (!ok) return { action: 'none', why: 'unexpected-item' };
    }
    if (items.some(i => i.secret === null)) return { action: 'none', why: 'secret-missing' };
    const openers = items.filter(i => input.opens(i.secret as Buffer));
    if (openers.length === 0) return { action: 'none', why: 'no-candidate' };
    const restore = openers.filter(i => i.quarantined).map(i => i.path);
    const quarantine = items.filter(i => !i.quarantined && !openers.includes(i)).map(i => i.path);
    if (restore.length === 0 && quarantine.length === 0) return { action: 'none', why: 'clean' };
    return { action: 'apply', keep: openers.map(i => i.path), restore, quarantine };
}

/** The attributes a quarantined item gets: everything it had, `application` renamed, the original recorded. */
export function quarantineAttributes(current: Record<string, string>, app: string, nowIso: string): Record<string, string> {
    return { ...current, application: quarantinedApplication(app), [QUARANTINE_FROM_ATTR]: app, [QUARANTINE_AT_ATTR]: nowIso };
}

/** The attributes a restored item gets back: ours removed, `application` as it was. */
export function restoreAttributes(current: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = { ...current, application: current[QUARANTINE_FROM_ATTR] };
    delete out[QUARANTINE_FROM_ATTR];
    delete out[QUARANTINE_AT_ATTR];
    return out;
}

export type RepairOutcome =
    | { kind: 'none'; why: NoRepairReason; items: number }
    | { kind: 'repaired'; items: number; restored: number; quarantined: number; verified: boolean }
    | { kind: 'failed'; stage: 'connect' | 'search' | 'read' | 'write'; message: string; wrote: number }
    | { kind: 'timeout'; wrote: number };

export interface RepairDeps {
    app: string;
    phase: RepairPhase;
    /** store.key as read from disk. */
    wrappedKey: Buffer;
    /** Does this 64-hex-character master key open the vault? (SecureStore's AES-GCM check.) */
    validateKeyHex: (hex: string) => boolean;
    openKeyring: () => Promise<SecretItemsKeyring>;
    budgetMs?: number;
    nowIso?: () => string;
}

class Stopped extends Error {}

/** Never throws. */
export async function repairOsCryptDuplicates(deps: RepairDeps): Promise<RepairOutcome> {
    if (!isV11Blob(deps.wrappedKey)) return { kind: 'none', why: 'not-v11', items: 0 };
    let kr: SecretItemsKeyring | null = null;
    let stopped = false;
    let wrote = 0;
    let stage: 'connect' | 'search' | 'read' | 'write' = 'connect';
    const opens = (secret: Buffer): boolean => {
        const pt = unwrapV11(deps.wrappedKey, secret);
        if (!pt) return false;
        try {
            return pt.length === 64 && deps.validateKeyHex(pt.toString('latin1'));
        } catch {
            return false;
        } finally {
            pt.fill(0);
        }
    };

    const work = async (): Promise<RepairOutcome> => {
        kr = await deps.openKeyring();
        if (stopped) { kr.close(); throw new Stopped(); }
        stage = 'search';
        const app = deps.app;
        const active = await kr.search({ application: app });
        const parked = await kr.search({ [QUARANTINE_FROM_ATTR]: app });
        const activeCount = active.unlocked.length + active.locked.length;
        const total = activeCount + parked.unlocked.length + parked.locked.length;
        // Before the first call the common steady state is ONE active item
        // (healthy, or already repaired): it costs two searches and no secret
        // is read. Whether that one item is the right one, safeStorage finds
        // out next; if not, the after-failure pass looks at our quarantine too.
        if (deps.phase === 'before-first-call' ? activeCount < 2 : total < 2) return { kind: 'none', why: 'single', items: total };
        if (active.locked.length > 0 || parked.locked.length > 0) return { kind: 'none', why: 'items-locked', items: total };

        stage = 'read';
        const items: RepairItem[] = [];
        for (const [paths, quarantined] of [[active.unlocked, false], [parked.unlocked, true]] as const) {
            for (const path of paths) items.push({ path, quarantined, attributes: await kr.attributes(path), secret: null });
        }
        if (stopped) throw new Stopped();
        const secrets = await kr.secrets(items.map(i => i.path));
        let plan: RepairPlan;
        try {
            for (const it of items) it.secret = secrets.get(it.path) ?? null;
            plan = planOsCryptRepair({ app, items, opens });
        } finally {
            for (const s of secrets.values()) s.fill(0);
            for (const it of items) it.secret = null;
        }
        if (plan.action === 'none') return { kind: 'none', why: plan.why, items: total };

        // Restores first: at no point are fewer of the items that open the
        // store active than there were before we started.
        stage = 'write';
        const byPath = new Map(items.map(i => [i.path, i] as const));
        const now = (deps.nowIso ?? (() => new Date().toISOString()))();
        for (const path of plan.restore) {
            if (stopped) throw new Stopped();
            await kr.setAttributes(path, restoreAttributes(byPath.get(path)!.attributes));
            wrote++;
        }
        for (const path of plan.quarantine) {
            if (stopped) throw new Stopped();
            await kr.setAttributes(path, quarantineAttributes(byPath.get(path)!.attributes, app, now));
            wrote++;
        }

        // What Chromium will find now: exactly the items that open the store.
        const after = await kr.search({ application: app });
        const found = [...after.unlocked, ...after.locked].sort();
        const verified = found.length === plan.keep.length && [...plan.keep].sort().every((p, i) => p === found[i]);
        return { kind: 'repaired', items: total, restored: plan.restore.length, quarantined: plan.quarantine.length, verified };
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    const running = work().catch((e: unknown): RepairOutcome => {
        if (e instanceof Stopped) return { kind: 'timeout', wrote };
        return { kind: 'failed', stage, message: e instanceof Error ? e.message : String(e), wrote };
    });
    const timeout = new Promise<'timeout'>(resolve => {
        timer = setTimeout(() => resolve('timeout'), Math.max(0, deps.budgetMs ?? OSCRYPT_REPAIR_BUDGET_MS));
    });
    try {
        const r = await Promise.race([running, timeout]);
        if (r === 'timeout') {
            stopped = true;
            return { kind: 'timeout', wrote };
        }
        return r;
    } finally {
        if (timer) clearTimeout(timer);
        stopped = true;
        try { (kr as SecretItemsKeyring | null)?.close(); } catch { /* already closed */ }
    }
}

/** One line for the log. Never contains a secret: counts and reasons only. */
export function describeRepairOutcome(o: RepairOutcome): string {
    switch (o.kind) {
        case 'none': {
            const n = `${o.items} item${o.items === 1 ? '' : 's'}`;
            // After a repair the count includes the duplicates we set aside; say so, or "single, 2 items" reads as a contradiction.
            return o.why === 'single' && o.items > 1
                ? `nothing to do (single active key; ${n} counting set-aside duplicates)`
                : `nothing to do (${o.why}, ${n})`;
        }
        case 'repaired': return `repaired: ${o.quarantined} quarantined, ${o.restored} restored of ${o.items} items; keyring now returns only the key that opens this store: ${o.verified ? 'verified' : 'NOT verified'}`;
        case 'failed': return `stopped at ${o.stage} (${o.message}); ${o.wrote} write${o.wrote === 1 ? '' : 's'} made`;
        case 'timeout': return `gave up after the time budget; ${o.wrote} write${o.wrote === 1 ? '' : 's'} made`;
    }
}

/**
 * After a repair made on the LOCKED path (safeStorage had already fetched,
 * and cached for the life of the process, the wrong item), relaunch once so
 * the new process fetches the right one. Never twice: the relaunched process
 * carries OSCRYPT_REPAIR_RELAUNCH_ARG.
 */
export function shouldRelaunchAfterOsCryptRepair(input: {
    platform: string;
    afterFailure: RepairOutcome | null;
    storeStatus: string;
    argv: readonly string[];
}): boolean {
    return input.platform === 'linux'
        && input.afterFailure?.kind === 'repaired'
        && input.storeStatus === 'locked'
        && !input.argv.includes(OSCRYPT_REPAIR_RELAUNCH_ARG);
}
