/**
 * Email-style rows for the Mod inbox (owner 2026-12-03: "make it feel like an email inbox where you have delete and controls on
 * the actual item"). The behaviour is shared with the phone app through /cn-wt/mod-parity/INBOX-EMAIL-SPEC.md, so every rule
 * here is a rule there. Pure (no React, no I/O): unit-tested in modInboxRows.test.ts.
 *
 *  - Read / unread: `{ itemKey: readAtMs }` kept on THIS device (useInboxReadState, encrypted secureLocalStore). An item is
 *    unread until the moderator opens it or marks it read, and comes back unread when it has newer activity than that.
 *  - Delete = what Done / Dismiss already does for that kind (never a permanent server delete). Join requests and appeals
 *    need a decision, so they have no Delete.
 *  - Bulk: the same per-kind limits, applied to the checked rows.
 */
import { actionsFor, type InboxItem, type Viewer } from './modInboxModel';
import * as i18n from '../../i18n';

// ── Read / unread ──────────────────────────────────────────────────────────────────────────────

export type ReadMap = Readonly<Record<string, number>>;
export const EMPTY_READ: ReadMap = Object.freeze({}) as ReadMap;

/** More than any server can list at once (100 reports + 50 alerts + appeals); a corrupt or hostile blob cannot grow past it. */
export const READ_MAP_CAP = 600;
const MAX_KEY_LEN = 200;

/** The stored blob -> a clean map. Anything that is not `{ string: finite number }` is dropped, never thrown. */
export function parseReadMap(raw: string | null | undefined): ReadMap {
    if (!raw) return EMPTY_READ;
    let v: unknown;
    try { v = JSON.parse(raw); } catch { return EMPTY_READ; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return EMPTY_READ;
    const out: Record<string, number> = {};
    let n = 0;
    for (const [k, t] of Object.entries(v as Record<string, unknown>)) {
        if (n >= READ_MAP_CAP) break;
        if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0 || !k || k.length > MAX_KEY_LEN) continue;
        out[k] = t; n++;
    }
    return n ? out : EMPTY_READ;
}

/** When the item last had activity. A report counts every open report about the same message (or member), so "x1 -> x2" is new. */
export const activityAt = (item: InboxItem): number => item.activityAt ?? item.at;

/** Unread: never read, or read before its latest activity. Done items are never unread (they are closed, not news). */
export function isUnread(item: InboxItem, read: ReadMap): boolean {
    if (item.done) return false;
    const t = read[item.key];
    return t === undefined || activityAt(item) > t;
}

export function unreadCount(items: readonly InboxItem[], read: ReadMap): number {
    let n = 0;
    for (const i of items) if (isUnread(i, read)) n++;
    return n;
}

/**
 * Mark items read. The stamp is max(now, the item's activity time): a device clock that runs behind the server can then never
 * leave a just-read item looking unread. Returns the SAME map when nothing changed (so callers can skip the write).
 */
export function markRead(read: ReadMap, items: readonly InboxItem[], now: number): ReadMap {
    let next: Record<string, number> | null = null;
    for (const i of items) {
        if (i.done || !isUnread(i, next ?? read)) continue;
        next ??= { ...read };
        next[i.key] = Math.max(now, activityAt(i));
    }
    return next ?? read;
}

/** Mark items unread (forget that they were read). Same map back when nothing changed. */
export function markUnread(read: ReadMap, keys: readonly string[]): ReadMap {
    if (!keys.some(k => k in read)) return read;
    const next = { ...read };
    for (const k of keys) delete next[k];
    return next;
}

/** Put back exactly what `before` had for these keys (Undo after a delete: the row returns as read or unread as it was). */
export function restoreRead(read: ReadMap, before: Readonly<Record<string, number | undefined>>): ReadMap {
    let next: Record<string, number> | null = null;
    for (const [k, t] of Object.entries(before)) {
        if (read[k] === t) continue;
        next ??= { ...read };
        if (t === undefined) delete next[k]; else next[k] = t;
    }
    return next ?? read;
}

/** Drop entries for items no longer listed (rule 1: prune). Same map back when nothing was dropped. */
export function pruneRead(read: ReadMap, listed: ReadonlySet<string>): ReadMap {
    const keys = Object.keys(read);
    if (keys.every(k => listed.has(k))) return read;
    const next: Record<string, number> = {};
    for (const k of keys) if (listed.has(k)) next[k] = read[k];
    return next;
}

export function snapshotRead(read: ReadMap, keys: readonly string[]): Record<string, number | undefined> {
    const out: Record<string, number | undefined> = {};
    for (const k of keys) out[k] = read[k];
    return out;
}

// ── Delete (= Done) ────────────────────────────────────────────────────────────────────────────

/** Delete is offered exactly where Done / Dismiss is today: open reports, filter alerts, safety alerts. Never join requests or appeals. */
export function canTrash(item: InboxItem, v: Viewer): boolean {
    return !item.done && (item.kind === 'report' || item.kind === 'automod' || item.kind === 'safety') && actionsFor(item, v).includes('dismiss');
}

/** Only reports can be put back (PATCH status=open), so only they get an Undo. */
export const canUndoTrash = (item: InboxItem): boolean => item.kind === 'report' && !item.done;

/** The Delete tooltip, true for the kind: reports land in Done; alerts have no Done list, they just close for every moderator. */
export const trashHint = (item: InboxItem): string => (item.kind === 'report' ? i18n.t('Moves it to Done') : i18n.t('Closes it for every moderator'));

/** The toast after deleting one item. */
export function trashToast(item: InboxItem): string {
    if (item.kind === 'report') return 'Moved to Done';
    if (item.kind === 'automod') return 'Filter alert closed';
    return 'Safety alert closed';
}

// ── Row controls ───────────────────────────────────────────────────────────────────────────────

export type RowActionId = 'read' | 'unread' | 'claim' | 'trash' | 'reopen';
export interface RowAction { id: RowActionId; label: string; hint?: string; pressed?: boolean; danger?: boolean }

/** "I'm on it" / "Take over from Kenji" / "Release": the same words as the detail pane's claim button. */
export function claimLabel(item: InboxItem, userId: string | null): { label: string; mine: boolean } {
    const r = item.src.kind === 'report' ? item.src.report : null;
    const mine = !!r && !!userId && r.claimed_by === userId;
    if (mine) return { label: i18n.t('Release'), mine };
    if (r?.claimed_by) return { label: r.claimed_by_username ? i18n.t('Take over from {claimed_by_username}', { claimed_by_username: r.claimed_by_username }) : i18n.t('Take over'), mine };
    return { label: i18n.t('I\'m on it'), mine };
}

/**
 * The icon buttons a row shows on hover / keyboard focus, left to right. Only what the viewer may do (rule 7). A Done row only
 * offers Reopen (reports; the API has no reopen for the others).
 */
export function rowActions(item: InboxItem, v: Viewer, unread: boolean, userId: string | null): RowAction[] {
    if (item.done) return item.kind === 'report' ? [{ id: 'reopen', label: i18n.t('Reopen'), hint: i18n.t('Puts it back in the inbox') }] : [];
    const out: RowAction[] = [unread ? { id: 'read', label: i18n.t('Mark as read') } : { id: 'unread', label: i18n.t('Mark as unread') }];
    if (actionsFor(item, v).includes('claim')) {
        const c = claimLabel(item, userId);
        out.push({ id: 'claim', label: c.label, pressed: c.mine, hint: c.mine ? i18n.t('Stop handling this') : i18n.t('Tell other moderators you are handling this') });
    }
    if (canTrash(item, v)) out.push({ id: 'trash', label: i18n.t('Delete'), hint: trashHint(item), danger: true });
    return out;
}

// ── Multi-select ───────────────────────────────────────────────────────────────────────────────

/**
 * Toggle one row's checkbox. With Shift (and a previous click as the anchor) the whole range between them takes the new state of
 * the clicked row, like an email client.
 */
export function toggleChecked(checked: ReadonlySet<string>, keys: readonly string[], key: string, anchor: string | null, range: boolean): Set<string> {
    const next = new Set(checked);
    const on = !checked.has(key);
    const a = range && anchor ? keys.indexOf(anchor) : -1;
    const b = keys.indexOf(key);
    if (a >= 0 && b >= 0) {
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) { if (on) next.add(keys[i]); else next.delete(keys[i]); }
    } else if (on) next.add(key); else next.delete(key);
    return next;
}

/** Keep only checks on rows still listed (an item closed by someone else, a filter change). Same set back when nothing dropped. */
export function pruneChecked(checked: ReadonlySet<string>, keys: readonly string[]): ReadonlySet<string> {
    if (checked.size === 0) return checked;
    const listed = new Set(keys);
    for (const k of checked) if (!listed.has(k)) return new Set([...checked].filter(x => listed.has(x)));
    return checked;
}

export interface BulkPlan {
    /** The checked items, in list order. */
    items: InboxItem[];
    /** What Delete would close (rule 2 per kind). */
    trash: InboxItem[];
    /** Checked items Delete leaves alone (join requests, appeals). */
    kept: number;
    /** Of `trash`, the ones an Undo can bring back (reports). */
    undoable: number;
    anyUnread: boolean;
    anyRead: boolean;
}

export function bulkPlan(items: readonly InboxItem[], checked: ReadonlySet<string>, v: Viewer, read: ReadMap): BulkPlan {
    const sel = items.filter(i => checked.has(i.key));
    const trash = sel.filter(i => canTrash(i, v));
    return {
        items: sel, trash, kept: sel.length - trash.length, undoable: trash.filter(canUndoTrash).length,
        anyUnread: sel.some(i => isUnread(i, read)), anyRead: sel.some(i => !i.done && !isUnread(i, read)),
    };
}

/** "Delete 3" plus what stays, in plain words. */
export function bulkTrashHint(p: BulkPlan): string {
    if (!p.trash.length) return i18n.t('Join requests and appeals need a decision, so they cannot be deleted');
    const base = `Delete ${p.trash.length}`;
    return p.kept ? i18n.t('{kept, plural, one {{base}. # needs a decision and stays} other {{base}. # need a decision and stay}}', { base, kept: p.kept }) : base;
}

export function bulkTrashToast(n: number): string { return n === 1 ? '1 marked done' : `${n} marked done`; }

/** After several rows go away at once: the first remaining row at or after the old selection, else the one before it. */
export function selectionAfterRemoveMany(keys: readonly string[], removed: ReadonlySet<string>, current: string | null): string | null {
    const left = keys.filter(k => !removed.has(k));
    if (!left.length) return null;
    if (!current || !removed.has(current)) return current && left.includes(current) ? current : left[0];
    const i = keys.indexOf(current);
    for (let j = i + 1; j < keys.length; j++) if (!removed.has(keys[j])) return keys[j];
    for (let j = i - 1; j >= 0; j--) if (!removed.has(keys[j])) return keys[j];
    return left[0];
}

// ── Keyboard (on top of SPEC 2.8: J/K, E, D, W, T, B, C are unchanged) ──────────────────────────

export type ListKey = 'trash' | 'read' | 'unread' | 'check';

/**
 * The email keys: `#`, Delete or Backspace = Delete (Gmail; D stays "delete message for everyone"), Shift+I = mark read,
 * Shift+U = mark unread, X = check the row. `#` is Shift+3 on US keyboards and a key of its own elsewhere, so Shift is ignored
 * for it. Ctrl / Cmd / Alt or a held key are never ours.
 */
export function listKeyAction(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; repeat?: boolean }): ListKey | null {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null;
    if (e.key === '#') return 'trash';
    if (e.shiftKey) {
        const k = e.key.toLowerCase();
        if (k === 'i') return 'read';
        if (k === 'u') return 'unread';
        return null;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') return 'trash';
    if (e.key === 'x' || e.key === 'X') return 'check';
    return null;
}

/** The keyboard legend, in the order shown under the filters. */
export const LEGEND: ReadonlyArray<{ keys: string[]; label: string }> = [
    { keys: ['J', 'K'], label: 'move' }, { keys: ['E'], label: 'done' }, { keys: ['#'], label: 'delete' },
    { keys: ['⇧I'], label: 'read' }, { keys: ['⇧U'], label: 'unread' }, { keys: ['X'], label: 'select' },
    { keys: ['D'], get label() { return i18n.t('delete message'); } }, { keys: ['W'], label: 'warn' }, { keys: ['T'], get label() { return i18n.t('time out'); } },
    { keys: ['B'], label: 'ban' }, { keys: ['C'], get label() { return i18n.t('open case'); } },
];

// ── Pacing bulk requests under the API's modAction bucket (10 per 10 s, per route) ──────────────

export const BULK_PER_WINDOW = 8;
export const BULK_WINDOW_MS = 10_000;

/**
 * How long to wait before the next request on one route, given when the earlier ones went out. Leaves headroom under the
 * server's limit (8 of 10) so a claim or an Undo in the same window still goes through.
 */
export function paceDelay(sentAt: readonly number[], now: number, perWindow = BULK_PER_WINDOW, windowMs = BULK_WINDOW_MS): number {
    const recent = sentAt.filter(t => now - t < windowMs).sort((a, b) => a - b);
    if (recent.length < perWindow) return 0;
    return Math.max(0, recent[recent.length - perWindow] + windowMs - now);
}

export interface PacedResult<T> { ok: T[]; failed: T[] }

const httpStatus = (e: unknown): number | null => (e as { response?: { status?: number } })?.response?.status ?? null;

/**
 * Run `run(x)` for every item, one at a time, never faster than `paceDelay` allows on one route (`routeOf`). A 429 waits out the
 * window once and retries; anything else (or a second 429) counts as failed and the rest carry on. It keeps going if the inbox
 * closes meanwhile, like an email client finishing a delete. The clock and the wait are injectable (tests); the work is `run`.
 */
export async function runPaced<T>(
    items: readonly T[], routeOf: (x: T) => string, run: (x: T) => Promise<void>,
    opts: { onProgress?: (done: number, total: number) => void; now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<PacedResult<T>> {
    const now = opts.now ?? Date.now;
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
    const sent = new Map<string, number[]>();
    const ok: T[] = []; const failed: T[] = [];
    for (const x of items) {
        const route = routeOf(x);
        const times = sent.get(route) ?? [];
        const wait = paceDelay(times, now());
        if (wait > 0) await sleep(wait);
        let tries = 0;
        for (;;) {
            times.push(now()); sent.set(route, times);
            try { await run(x); ok.push(x); break; }
            catch (e) {
                if (httpStatus(e) === 429 && tries++ === 0) { await sleep(BULK_WINDOW_MS); continue; }
                failed.push(x); break;
            }
        }
        opts.onProgress?.(ok.length + failed.length, items.length);
    }
    return { ok, failed };
}
