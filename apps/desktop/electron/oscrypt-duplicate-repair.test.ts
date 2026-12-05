import { describe, it, expect, vi, afterEach } from 'vitest';
import * as crypto from 'crypto';
import {
    planOsCryptRepair, repairOsCryptDuplicates, quarantineAttributes, restoreAttributes, quarantinedApplication,
    shouldRepairOsCrypt, shouldRelaunchAfterOsCryptRepair, describeRepairOutcome,
    OS_CRYPT_V2_SCHEMA, QUARANTINE_FROM_ATTR, QUARANTINE_AT_ATTR, OSCRYPT_REPAIR_RELAUNCH_ARG,
    type RepairItem, type RepairOutcome, type RepairDeps,
} from './oscrypt-duplicate-repair';
import type { SecretItemsKeyring } from './secret-service-client';

const APP = 'Cipherline';
const MASTER = crypto.randomBytes(32).toString('hex');
const NOW = '2026-12-03T00:00:00.000Z';

/** Chromium's v11 wrap, written here independently of oscrypt-v11.ts (which only decodes). */
function v11(password: string, plaintext: string): Buffer {
    const key = crypto.pbkdf2Sync(Buffer.from(password), 'saltysalt', 1, 16, 'sha1');
    const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
    return Buffer.concat([Buffer.from('v11'), c.update(plaintext, 'latin1'), c.final()]);
}

type FakeItem = { attrs: Record<string, string>; secret: Buffer; locked: boolean };

/**
 * An in-memory Secret Service with GNOME Keyring's relevant behaviour: exact
 * attribute matching, a search ORDER that is not creation order, locked items
 * reported apart, and attributes as the only thing a client may change.
 */
class FakeKeyring implements SecretItemsKeyring {
    items = new Map<string, FakeItem>();
    order: string[] = [];
    calls: string[] = [];
    closed = false;
    /** Throw from this method (on its nth call, 1-based). */
    failOn: { method: string; nth: number } | null = null;
    /** Never answer this method. */
    hangOn: string | null = null;
    /** Accept Set but change nothing (a service that ignores it). */
    ignoreSet = false;
    handedOut: Buffer[] = [];
    private counts = new Map<string, number>();

    add(path: string, password: string, opts: { quarantined?: boolean; locked?: boolean; attrs?: Record<string, string> } = {}) {
        const base = { application: APP, 'xdg:schema': OS_CRYPT_V2_SCHEMA };
        this.items.set(path, {
            attrs: opts.attrs ?? (opts.quarantined ? quarantineAttributes(base, APP, NOW) : base),
            secret: Buffer.from(password),
            locked: opts.locked ?? false,
        });
        this.order.push(path);
        return this;
    }
    snapshot() { return JSON.stringify([...this.items].map(([p, i]) => [p, i.attrs, i.secret.toString('hex'), i.locked])); }
    /** What Chromium's sync client would take: the first match for {application}. */
    chromiumPick(): string | undefined {
        return this.order.find(p => this.items.get(p)?.attrs.application === APP);
    }

    private async step(method: string) {
        this.calls.push(method);
        const n = (this.counts.get(method) ?? 0) + 1;
        this.counts.set(method, n);
        if (this.hangOn === method) await new Promise(() => { /* never */ });
        if (this.failOn && this.failOn.method === method && this.failOn.nth === n) throw new Error(`${method} failed`);
    }
    async search(attributes: Record<string, string>) {
        await this.step('search');
        const hit = this.order.filter(p => Object.entries(attributes).every(([k, v]) => this.items.get(p)!.attrs[k] === v));
        return { unlocked: hit.filter(p => !this.items.get(p)!.locked), locked: hit.filter(p => this.items.get(p)!.locked) };
    }
    async attributes(item: string) { await this.step('attributes'); return { ...this.items.get(item)!.attrs }; }
    async secrets(paths: string[]) {
        await this.step('secrets');
        const out = new Map<string, Buffer>();
        for (const p of paths) {
            const it = this.items.get(p);
            if (it && !it.locked) { const b = Buffer.from(it.secret); this.handedOut.push(b); out.set(p, b); }
        }
        return out;
    }
    async setAttributes(item: string, attributes: Record<string, string>) {
        await this.step(`set:${item}`);
        if (!this.ignoreSet) this.items.get(item)!.attrs = { ...attributes };
    }
    close() { this.closed = true; this.calls.push('close'); }
}

const P = (n: number) => `/org/freedesktop/secrets/collection/login/${n}`;

function deps(kr: FakeKeyring, over: Partial<RepairDeps> = {}): RepairDeps {
    return {
        app: APP,
        phase: 'before-first-call',
        wrappedKey: v11('right', MASTER),
        validateKeyHex: (hex) => hex === MASTER,
        openKeyring: async () => kr,
        nowIso: () => NOW,
        ...over,
    };
}

afterEach(() => { vi.useRealTimers(); });

describe('planOsCryptRepair (decision table)', () => {
    const item = (path: string, secret: string | null, quarantined = false, attrs?: Record<string, string>): RepairItem => ({
        path, quarantined, secret: secret === null ? null : Buffer.from(secret),
        attributes: attrs ?? (quarantined ? quarantineAttributes({ application: APP, 'xdg:schema': OS_CRYPT_V2_SCHEMA }, APP, NOW) : { application: APP, 'xdg:schema': OS_CRYPT_V2_SCHEMA }),
    });
    const opens = (s: Buffer) => s.toString() === 'right';

    it.each([
        ['one item', [item(P(1), 'right')], { action: 'none', why: 'single' }],
        ['two, one opens', [item(P(1), 'wrong'), item(P(2), 'right')], { action: 'apply', keep: [P(2)], restore: [], quarantine: [P(1)] }],
        ['two, order reversed', [item(P(2), 'right'), item(P(1), 'wrong')], { action: 'apply', keep: [P(2)], restore: [], quarantine: [P(1)] }],
        ['three, one opens', [item(P(1), 'w1'), item(P(2), 'right'), item(P(3), 'w3')], { action: 'apply', keep: [P(2)], restore: [], quarantine: [P(1), P(3)] }],
        ['none opens', [item(P(1), 'w1'), item(P(2), 'w2')], { action: 'none', why: 'no-candidate' }],
        ['all open (same password twice)', [item(P(1), 'right'), item(P(2), 'right')], { action: 'none', why: 'clean' }],
        ['opener active, non-opener quarantined', [item(P(2), 'right'), item(P(1), 'wrong', true)], { action: 'none', why: 'clean' }],
        ['opener quarantined, non-opener active', [item(P(1), 'wrong'), item(P(2), 'right', true)], { action: 'apply', keep: [P(2)], restore: [P(2)], quarantine: [P(1)] }],
        ['a secret missing', [item(P(1), 'wrong'), item(P(2), null)], { action: 'none', why: 'secret-missing' }],
        ['another schema', [item(P(1), 'wrong', false, { application: APP, 'xdg:schema': 'something_else' }), item(P(2), 'right')], { action: 'none', why: 'unexpected-item' }],
        ['no schema attribute', [item(P(1), 'wrong', false, { application: APP }), item(P(2), 'right')], { action: 'none', why: 'unexpected-item' }],
        ['another app', [item(P(1), 'wrong', false, { application: 'Other', 'xdg:schema': OS_CRYPT_V2_SCHEMA }), item(P(2), 'right')], { action: 'none', why: 'unexpected-item' }],
        ['a quarantine marker for another app', [item(P(1), 'wrong'), item(P(2), 'right', true, quarantineAttributes({ application: 'Other', 'xdg:schema': OS_CRYPT_V2_SCHEMA }, 'Other', NOW))], { action: 'none', why: 'unexpected-item' }],
        ['an active item carrying our marker', [item(P(1), 'wrong', false, { ...quarantineAttributes({ application: APP, 'xdg:schema': OS_CRYPT_V2_SCHEMA }, APP, NOW), application: APP }), item(P(2), 'right')], { action: 'none', why: 'unexpected-item' }],
        ['the same path twice', [item(P(1), 'wrong'), item(P(1), 'right', true)], { action: 'none', why: 'unexpected-item' }],
    ] as const)('%s', (_name, items, want) => {
        expect(planOsCryptRepair({ app: APP, items: [...items], opens })).toEqual(want);
    });

    it('never plans to quarantine an item that opens the store, for any mix (exhaustive over 1-4 items)', () => {
        const kinds = ['right', 'wrong'] as const;
        for (let n = 1; n <= 4; n++) {
            for (let mask = 0; mask < 4 ** n; mask++) {
                const items: RepairItem[] = [];
                for (let i = 0; i < n; i++) {
                    const k = (mask >> (2 * i)) & 3;
                    items.push(item(P(i + 1), kinds[k & 1], (k & 2) !== 0));
                }
                const plan = planOsCryptRepair({ app: APP, items, opens });
                const openers = items.filter(i => i.secret!.toString() === 'right').map(i => i.path);
                if (plan.action === 'apply') {
                    expect(plan.quarantine.some(p => openers.includes(p))).toBe(false);
                    expect(plan.keep.sort()).toEqual([...openers].sort());
                    // After the plan, the active set is exactly the openers.
                    const activeAfter = items.filter(i => (i.quarantined ? plan.restore.includes(i.path) : !plan.quarantine.includes(i.path))).map(i => i.path);
                    expect(activeAfter.sort()).toEqual([...openers].sort());
                } else if (openers.length === 0 && n >= 2) {
                    expect(plan.why).toBe('no-candidate');
                }
            }
        }
    });
});

describe('quarantine attributes', () => {
    it('rename application, record where it came from and when, keep the rest; restore is the exact inverse', () => {
        const orig = { application: APP, 'xdg:schema': OS_CRYPT_V2_SCHEMA, extra: 'kept' };
        const q = quarantineAttributes(orig, APP, NOW);
        expect(q).toEqual({ ...orig, application: quarantinedApplication(APP), [QUARANTINE_FROM_ATTR]: APP, [QUARANTINE_AT_ATTR]: NOW });
        expect(q.application).not.toBe(APP);
        expect(restoreAttributes(q)).toEqual(orig);
    });
});

describe('repairOsCryptDuplicates against a keyring', () => {
    it('wrong item first: quarantines it, keeps the one that opens store.key; Chromium then finds only that one', async () => {
        const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
        expect(kr.chromiumPick()).toBe(P(1)); // the lock-out, before
        const o = await repairOsCryptDuplicates(deps(kr));
        expect(o).toEqual({ kind: 'repaired', items: 2, restored: 0, quarantined: 1, verified: true });
        expect(kr.chromiumPick()).toBe(P(2));
        expect(kr.items.get(P(1))!.attrs).toEqual(quarantineAttributes({ application: APP, 'xdg:schema': OS_CRYPT_V2_SCHEMA }, APP, NOW));
        expect(kr.items.get(P(2))!.attrs).toEqual({ application: APP, 'xdg:schema': OS_CRYPT_V2_SCHEMA });
        expect(kr.closed).toBe(true);
    });

    it('both search orders end in the same state, and every later order opens', async () => {
        for (const order of [[P(1), P(2)], [P(2), P(1)]]) {
            const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
            kr.order = order;
            expect((await repairOsCryptDuplicates(deps(kr))).kind).toBe('repaired');
            for (const later of [[P(1), P(2)], [P(2), P(1)]]) { kr.order = later; expect(kr.chromiumPick()).toBe(P(2)); }
        }
    });

    it('never deletes, never changes a secret: same items, same secrets, before and after', async () => {
        const kr = new FakeKeyring().add(P(1), 'w1').add(P(2), 'right').add(P(3), 'w3');
        const secrets = [...kr.items].map(([p, i]) => [p, i.secret.toString('hex')]);
        expect((await repairOsCryptDuplicates(deps(kr))).kind).toBe('repaired');
        expect([...kr.items].map(([p, i]) => [p, i.secret.toString('hex')])).toEqual(secrets);
        expect(kr.calls.filter(c => c.startsWith('set:'))).toEqual([`set:${P(1)}`, `set:${P(3)}`]);
    });

    it('one active item before the first call: two searches, no secret read, nothing written', async () => {
        const kr = new FakeKeyring().add(P(1), 'right');
        expect(await repairOsCryptDuplicates(deps(kr))).toEqual({ kind: 'none', why: 'single', items: 1 });
        expect(kr.calls).toEqual(['search', 'search', 'close']);
    });

    it('one active + our quarantined opener: before the first call it reads nothing; after a failure it restores', async () => {
        const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right', { quarantined: true });
        expect(await repairOsCryptDuplicates(deps(kr))).toEqual({ kind: 'none', why: 'single', items: 2 });
        expect(kr.calls).not.toContain('secrets');
        const o = await repairOsCryptDuplicates(deps(kr, { phase: 'after-unlock-failure' }));
        expect(o).toEqual({ kind: 'repaired', items: 2, restored: 1, quarantined: 1, verified: true });
        expect(kr.chromiumPick()).toBe(P(2));
        // Restore BEFORE quarantine: no moment with no opener active.
        const sets = kr.calls.filter(c => c.startsWith('set:'));
        expect(sets).toEqual([`set:${P(2)}`, `set:${P(1)}`]);
    });

    it('no item opens store.key: nothing written, keyring byte-for-byte as found', async () => {
        const kr = new FakeKeyring().add(P(1), 'w1').add(P(2), 'w2');
        const before = kr.snapshot();
        for (const phase of ['before-first-call', 'after-unlock-failure'] as const) {
            expect(await repairOsCryptDuplicates(deps(kr, { phase }))).toEqual({ kind: 'none', why: 'no-candidate', items: 2 });
        }
        expect(kr.snapshot()).toBe(before);
        expect(kr.calls.some(c => c.startsWith('set:'))).toBe(false);
    });

    it('the vault check decides, not just the key shape: a key that unwraps but does not open the vault is no candidate', async () => {
        const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
        const before = kr.snapshot();
        expect((await repairOsCryptDuplicates(deps(kr, { validateKeyHex: () => false }))).kind).toBe('none');
        expect((await repairOsCryptDuplicates(deps(kr, { validateKeyHex: () => { throw new Error('boom'); } }))).kind).toBe('none');
        expect(kr.snapshot()).toBe(before);
    });

    it('the validator only ever sees the decoded 64 hex characters of the RIGHT item', async () => {
        const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
        const seen: string[] = [];
        await repairOsCryptDuplicates(deps(kr, { validateKeyHex: (h) => { seen.push(h); return h === MASTER; } }));
        expect(seen).toEqual([MASTER]);
    });

    it('locked items: nothing read, nothing written', async () => {
        const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right', { locked: true });
        const before = kr.snapshot();
        expect(await repairOsCryptDuplicates(deps(kr))).toEqual({ kind: 'none', why: 'items-locked', items: 2 });
        expect(kr.calls).not.toContain('secrets');
        expect(kr.snapshot()).toBe(before);
    });

    it('an unexpected item anywhere: nothing written', async () => {
        const kr = new FakeKeyring().add(P(1), 'wrong', { attrs: { application: APP, 'xdg:schema': 'not_os_crypt' } }).add(P(2), 'right');
        const before = kr.snapshot();
        expect((await repairOsCryptDuplicates(deps(kr))).kind).toBe('none');
        expect(kr.snapshot()).toBe(before);
    });

    it('secrets handed out are wiped once the plan is made', async () => {
        const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
        await repairOsCryptDuplicates(deps(kr));
        expect(kr.handedOut.length).toBe(2);
        for (const b of kr.handedOut) expect(b.every(x => x === 0)).toBe(true);
    });

    it('store.key that is not v11 (absent, plaintext, another backend): nothing is even opened', async () => {
        const open = vi.fn();
        for (const k of [Buffer.from(MASTER), Buffer.from('v10' + 'x'.repeat(32)), Buffer.alloc(0)]) {
            expect(await repairOsCryptDuplicates(deps(new FakeKeyring(), { wrappedKey: k, openKeyring: open }))).toEqual({ kind: 'none', why: 'not-v11', items: 0 });
        }
        expect(open).not.toHaveBeenCalled();
    });

    describe('failures stop where they are, and every write made was a safe one', () => {
        it('cannot connect', async () => {
            const o = await repairOsCryptDuplicates(deps(new FakeKeyring(), { openKeyring: async () => { throw new Error('ServiceUnknown'); } }));
            expect(o).toEqual({ kind: 'failed', stage: 'connect', message: 'ServiceUnknown', wrote: 0 });
        });
        it('search / attributes / secrets fail: nothing written', async () => {
            for (const [method, stage] of [['search', 'search'], ['attributes', 'read'], ['secrets', 'read']] as const) {
                const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
                const before = kr.snapshot();
                kr.failOn = { method, nth: 1 };
                const o = await repairOsCryptDuplicates(deps(kr));
                expect(o).toMatchObject({ kind: 'failed', stage, wrote: 0 });
                expect(kr.snapshot()).toBe(before);
                expect(kr.closed).toBe(true);
            }
        });
        it('a failed RESTORE stops before any quarantine (never fewer openers active)', async () => {
            const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right', { quarantined: true });
            kr.failOn = { method: `set:${P(2)}`, nth: 1 };
            const o = await repairOsCryptDuplicates(deps(kr, { phase: 'after-unlock-failure' }));
            expect(o).toMatchObject({ kind: 'failed', stage: 'write', wrote: 0 });
            expect(kr.items.get(P(1))!.attrs.application).toBe(APP); // the active one was NOT set aside
        });
        it('a failed second quarantine leaves the first one done and the opener untouched', async () => {
            const kr = new FakeKeyring().add(P(1), 'w1').add(P(2), 'right').add(P(3), 'w3');
            kr.failOn = { method: `set:${P(3)}`, nth: 1 };
            const o = await repairOsCryptDuplicates(deps(kr));
            expect(o).toMatchObject({ kind: 'failed', stage: 'write', wrote: 1 });
            expect(kr.items.get(P(2))!.attrs.application).toBe(APP);
            // Next launch finishes the job.
            kr.failOn = null;
            expect(await repairOsCryptDuplicates(deps(kr))).toEqual({ kind: 'repaired', items: 3, restored: 0, quarantined: 1, verified: true });
        });
        it('a service that ignores Set: reported, not verified', async () => {
            const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
            kr.ignoreSet = true;
            expect(await repairOsCryptDuplicates(deps(kr))).toEqual({ kind: 'repaired', items: 2, restored: 0, quarantined: 1, verified: false });
        });
        it('a keyring that never answers: bounded by the budget, closed, nothing written afterwards', async () => {
            vi.useFakeTimers();
            const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
            kr.hangOn = 'secrets';
            const p = repairOsCryptDuplicates(deps(kr, { budgetMs: 5000 }));
            await vi.advanceTimersByTimeAsync(4999);
            let settled = false;
            void p.then(() => { settled = true; });
            await Promise.resolve();
            expect(settled).toBe(false);
            await vi.advanceTimersByTimeAsync(2);
            expect(await p).toEqual({ kind: 'timeout', wrote: 0 });
            expect(kr.closed).toBe(true);
            expect(kr.calls.some(c => c.startsWith('set:'))).toBe(false);
        });
        it('a slow connect that lands after the budget is closed at once', async () => {
            vi.useFakeTimers();
            const kr = new FakeKeyring().add(P(1), 'wrong').add(P(2), 'right');
            let resolveOpen: (k: SecretItemsKeyring) => void = () => {};
            const p = repairOsCryptDuplicates(deps(kr, { budgetMs: 100, openKeyring: () => new Promise(r => { resolveOpen = r; }) }));
            await vi.advanceTimersByTimeAsync(101);
            expect(await p).toEqual({ kind: 'timeout', wrote: 0 });
            resolveOpen(kr);
            await vi.advanceTimersByTimeAsync(1);
            expect(kr.closed).toBe(true);
            expect(kr.calls).toEqual(['close']);
        });
    });
});

describe('gates', () => {
    it('shouldRepairOsCrypt: Linux + Secret Service only, and the env switch turns it off', () => {
        expect(shouldRepairOsCrypt('linux', 'gnome_libsecret', {})).toBe(true);
        expect(shouldRepairOsCrypt('linux', 'gnome_libsecret', { CIPHERLINE_OSCRYPT_REPAIR: 'off' })).toBe(false);
        expect(shouldRepairOsCrypt('linux', 'gnome_libsecret', { CIPHERLINE_OSCRYPT_REPAIR: 'on' })).toBe(true);
        for (const b of ['kwallet', 'kwallet5', 'kwallet6', 'basic_text', 'unknown', null, undefined]) expect(shouldRepairOsCrypt('linux', b, {})).toBe(false);
        for (const p of ['win32', 'darwin']) expect(shouldRepairOsCrypt(p, 'gnome_libsecret', {})).toBe(false);
    });

    it('shouldRelaunchAfterOsCryptRepair: only a repair on the locked path, still locked, never twice', () => {
        const repaired: RepairOutcome = { kind: 'repaired', items: 2, restored: 1, quarantined: 1, verified: true };
        const base = { platform: 'linux', afterFailure: repaired, storeStatus: 'locked', argv: ['/opt/Cipherline/cipherline'] };
        expect(shouldRelaunchAfterOsCryptRepair(base)).toBe(true);
        expect(shouldRelaunchAfterOsCryptRepair({ ...base, argv: [...base.argv, OSCRYPT_REPAIR_RELAUNCH_ARG] })).toBe(false);
        expect(shouldRelaunchAfterOsCryptRepair({ ...base, storeStatus: 'ok' })).toBe(false);
        expect(shouldRelaunchAfterOsCryptRepair({ ...base, afterFailure: null })).toBe(false);
        expect(shouldRelaunchAfterOsCryptRepair({ ...base, afterFailure: { kind: 'none', why: 'no-candidate', items: 2 } })).toBe(false);
        expect(shouldRelaunchAfterOsCryptRepair({ ...base, afterFailure: { kind: 'failed', stage: 'write', message: 'x', wrote: 1 } })).toBe(false);
        expect(shouldRelaunchAfterOsCryptRepair({ ...base, platform: 'win32' })).toBe(false);
    });
});

describe('describeRepairOutcome', () => {
    it('counts and reasons only, never a secret', async () => {
        const kr = new FakeKeyring().add(P(1), 'SECRET-MARKER-wrong').add(P(2), 'right');
        const o = await repairOsCryptDuplicates(deps(kr));
        const text = describeRepairOutcome(o);
        expect(text).toBe('repaired: 1 quarantined, 0 restored of 2 items; keyring now returns only the key that opens this store: verified');
        expect(text).not.toMatch(/SECRET-MARKER|right/);
        expect(text).not.toContain(MASTER);
        expect(describeRepairOutcome({ kind: 'none', why: 'single', items: 1 })).toBe('nothing to do (single, 1 item)');
        expect(describeRepairOutcome({ kind: 'none', why: 'single', items: 2 })).toBe('nothing to do (single active key; 2 items counting set-aside duplicates)');
        expect(describeRepairOutcome({ kind: 'none', why: 'no-candidate', items: 3 })).toBe('nothing to do (no-candidate, 3 items)');
        expect(describeRepairOutcome({ kind: 'failed', stage: 'connect', message: 'ServiceUnknown', wrote: 0 })).toBe('stopped at connect (ServiceUnknown); 0 writes made');
        expect(describeRepairOutcome({ kind: 'timeout', wrote: 1 })).toBe('gave up after the time budget; 1 write made');
    });
});
