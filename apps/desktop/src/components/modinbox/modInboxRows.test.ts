import { describe, expect, it } from 'vitest';
import { Permissions } from '@cipherline/shared';
import {
    automodItem, buildOpenItems, joinItem, reportItem, safetyItem, keyToAction, appealItem,
    type InboxItem, type ModAlertRow, type Names, type ReportRow, type SessionAlert, type Viewer,
} from './modInboxModel';
import {
    BULK_PER_WINDOW, BULK_WINDOW_MS, EMPTY_READ, READ_MAP_CAP, activityAt, bulkPlan, bulkTrashHint, bulkTrashToast, canTrash, canUndoTrash, claimLabel,
    isUnread, listKeyAction, markRead, markUnread, paceDelay, parseReadMap, pruneChecked, pruneRead, restoreRead, rowActions,
    runPaced, selectionAfterRemoveMany, snapshotRead, toggleChecked, trashHint, trashToast, unreadCount, type ReadMap,
} from './modInboxRows';

import type { JoinRequestRow } from '../../utils/safety';
import type { AppealRow } from '../../utils/modAppeals/appealApi';

const U1 = '00000000-0000-4000-8000-0000000000a1';
const C1 = '00000000-0000-4000-8000-0000000000c1';
const ME = '00000000-0000-4000-8000-0000000000e1';
const T = (iso: string) => Date.parse(iso);
const names: Names = { channel: (id) => (id === C1 ? 'general' : null), member: (id) => (id === U1 ? 'Wren' : null) };

const report = (o: Partial<ReportRow> = {}): ReportRow => ({
    id: 'r1', channel_id: C1, channel_name: 'general', message_id: 'm1', target_user_id: U1, target_username: 'Wren', category: 'spam', status: 'open',
    claimed_by: null, claimed_by_username: null, created_at: '2026-12-03T10:00:00Z', resolved_at: null, other_reports: 0, ...o,
});
const alertRow = (o: Partial<ModAlertRow> = {}): ModAlertRow => ({ id: 'a1', channel_id: C1, message_id: 'm2', flags: 1, status: 'open', first_at: '2026-12-03T09:00:00Z', last_at: '2026-12-03T09:30:00Z', ...o });
const join = (id: string, created: string): JoinRequestRow => ({
    id, user_id: `u-${id}`, username: `user_${id}`, discriminator: 1, reason: 'approval_required', gate_results: {}, status: 'pending',
    created_at: created, decided_at: null, account_created_at: '2026-11-20T00:00:00Z', email_verified: true,
});
const sess = (o: Partial<SessionAlert> = {}): SessionAlert => ({
    id: 's1', serverId: 'srv', kind: 'raid_detected', at: T('2026-12-03T09:45:00Z'), userId: null, channelId: null, action: null, check: null,
    applied: null, blocked: null, joins: 12, code: null, ...o,
});
const appeal = (o: Partial<AppealRow> = {}): AppealRow => ({
    id: 'ap1', caseNumber: 7, caseAction: 'ban', targetUserId: U1, targetName: 'Wren', status: 'pending', createdAt: T('2026-12-03T08:00:00Z'), decidedAt: null, ...o,
} as AppealRow);
const open = (o: Partial<Parameters<typeof buildOpenItems>[0]> = {}) => buildOpenItems({ reports: [], alerts: [], joins: [], session: [], doneReports: [], ...o }, names);
const byKey = (items: InboxItem[], key: string) => items.find(i => i.key === key)!;

const mod: Viewer = { perms: Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.MANAGE_MESSAGES, isOwner: false };

describe('read / unread (rule 1)', () => {
    it('an item is unread until it is read, then read', () => {
        const r = reportItem(report(), names);
        expect(isUnread(r, EMPTY_READ)).toBe(true);
        const m = markRead(EMPTY_READ, [r], T('2026-12-03T10:05:00Z'));
        expect(isUnread(r, m)).toBe(false);
        expect(m[r.key]).toBe(T('2026-12-03T10:05:00Z'));
    });

    it('newer activity makes it unread again: a filter alert flagged by another device (last_at moves)', () => {
        const before = automodItem(alertRow({ last_at: '2026-12-03T09:30:00Z' }), names);
        const m = markRead(EMPTY_READ, [before], T('2026-12-03T09:40:00Z'));
        expect(isUnread(before, m)).toBe(false);
        expect(isUnread(automodItem(alertRow({ flags: 2, last_at: '2026-12-03T09:50:00Z' }), names), m)).toBe(true);
    });

    it('newer activity makes it unread again: a second report about the same message brings the FIRST report back (x1 -> x2)', () => {
        const first = report({ id: 'r1', created_at: '2026-12-03T10:00:00Z' });
        const once = open({ reports: [first] });
        const m = markRead(EMPTY_READ, once, T('2026-12-03T10:01:00Z'));
        expect(isUnread(byKey(once, 'report:r1'), m)).toBe(false);
        const second = report({ id: 'r2', created_at: '2026-12-03T10:10:00Z', other_reports: 1 });
        const twice = open({ reports: [{ ...first, other_reports: 1 }, second] });
        expect(byKey(twice, 'report:r1').tag.label).toBe('Report x2');
        expect(activityAt(byKey(twice, 'report:r1'))).toBe(T('2026-12-03T10:10:00Z'));
        expect(isUnread(byKey(twice, 'report:r1'), m)).toBe(true);
        expect(isUnread(byKey(twice, 'report:r2'), m)).toBe(true);
        // ...but its place in the list (newest first by its own report) does not move
        expect(byKey(twice, 'report:r1').at).toBe(T('2026-12-03T10:00:00Z'));
    });

    it('a report about ANOTHER message, or another member, is not the same thread', () => {
        const items = open({ reports: [report({ id: 'r1' }), report({ id: 'r2', message_id: 'm9', created_at: '2026-12-03T11:00:00Z' }), report({ id: 'r3', message_id: 'm1', target_user_id: 'other', created_at: '2026-12-03T12:00:00Z' })] });
        expect(activityAt(byKey(items, 'report:r1'))).toBe(T('2026-12-03T10:00:00Z'));
        expect(byKey(items, 'report:r1').activityAt).toBeUndefined();
    });

    it('member reports (no message) group by member, like the API counts them', () => {
        const items = open({ reports: [report({ id: 'r1', message_id: null }), report({ id: 'r2', message_id: null, created_at: '2026-12-03T10:30:00Z' })] });
        expect(activityAt(byKey(items, 'report:r1'))).toBe(T('2026-12-03T10:30:00Z'));
    });

    it('newer activity makes it unread again: one more person waiting to join', () => {
        const j1 = joinItem([join('1', '2026-12-03T10:00:00Z')])!;
        const m = markRead(EMPTY_READ, [j1], T('2026-12-03T10:02:00Z'));
        expect(isUnread(j1, m)).toBe(false);
        expect(isUnread(joinItem([join('1', '2026-12-03T10:00:00Z'), join('2', '2026-12-03T10:20:00Z')])!, m)).toBe(true);
        // somebody being let in (the newest stays the same) is not news
        expect(isUnread(joinItem([join('1', '2026-12-03T10:00:00Z')])!, m)).toBe(false);
    });

    it('a slow device clock never leaves a just-read item unread (the stamp is at least the activity time)', () => {
        const a = automodItem(alertRow({ last_at: '2026-12-03T09:30:00Z' }), names);
        const m = markRead(EMPTY_READ, [a], T('2026-12-03T09:00:00Z')); // device clock 30 minutes behind the server
        expect(m[a.key]).toBe(T('2026-12-03T09:30:00Z'));
        expect(isUnread(a, m)).toBe(false);
    });

    it('Done items are never unread and are never stamped', () => {
        const d = reportItem(report({ status: 'dismissed', resolved_at: '2026-12-03T10:30:00Z' }), names);
        expect(isUnread(d, EMPTY_READ)).toBe(false);
        expect(markRead(EMPTY_READ, [d], 1)).toBe(EMPTY_READ);
    });

    it('marking what is already read, or unread what is already unread, returns the same map (no write)', () => {
        const r = reportItem(report(), names);
        const m = markRead(EMPTY_READ, [r], T('2026-12-03T10:05:00Z'));
        expect(markRead(m, [r], T('2026-12-03T11:00:00Z'))).toBe(m);
        expect(markUnread(EMPTY_READ, [r.key])).toBe(EMPTY_READ);
        const u = markUnread(m, [r.key]);
        expect(u).not.toBe(m);
        expect(isUnread(r, u)).toBe(true);
        expect(m[r.key]).toBeDefined(); // inputs are never mutated
    });

    it('unreadCount counts open unread rows', () => {
        const items = open({ reports: [report()], alerts: [alertRow()], session: [sess()] });
        expect(unreadCount(items, EMPTY_READ)).toBe(3);
        expect(unreadCount(items, markRead(EMPTY_READ, items.slice(0, 2), T('2026-12-03T12:00:00Z')))).toBe(1);
    });

    it('prune drops marks for items no longer listed, and keeps the same map when nothing goes', () => {
        const m: ReadMap = { 'report:r1': 5, 'automod:gone': 6 };
        expect(pruneRead(m, new Set(['report:r1']))).toEqual({ 'report:r1': 5 });
        const k = { 'report:r1': 5 };
        expect(pruneRead(k, new Set(['report:r1', 'x']))).toBe(k);
    });

    it('restoreRead puts back exactly what a delete took (read stays read, unread stays unread)', () => {
        const m: ReadMap = { 'report:r1': 5, 'report:r2': 6 };
        const snap = snapshotRead(m, ['report:r1', 'report:r9']);
        expect(snap).toEqual({ 'report:r1': 5, 'report:r9': undefined });
        const after = pruneRead(m, new Set(['report:r2']));
        expect(restoreRead({ ...after, 'report:r9': 7 }, snap)).toEqual({ 'report:r1': 5, 'report:r2': 6 });
        expect(restoreRead(m, { 'report:r1': 5 })).toBe(m);
    });

    it('parseReadMap: anything but { key: positive finite number } is dropped, never thrown; a huge blob is capped', () => {
        expect(parseReadMap(null)).toBe(EMPTY_READ);
        expect(parseReadMap('not json')).toBe(EMPTY_READ);
        expect(parseReadMap('[1,2]')).toBe(EMPTY_READ);
        expect(parseReadMap('"x"')).toBe(EMPTY_READ);
        expect(parseReadMap(JSON.stringify({ a: 1, b: 'x', c: -3, d: null, e: 0, [`k${'x'.repeat(300)}`]: 4 }))).toEqual({ a: 1 });
        const big: Record<string, number> = {};
        for (let i = 0; i < READ_MAP_CAP + 50; i++) big[`report:${i}`] = i + 1;
        expect(Object.keys(parseReadMap(JSON.stringify(big)))).toHaveLength(READ_MAP_CAP);
    });
});

describe('Delete = Done (rule 2) and the row controls (rules 3, 4, 7)', () => {
    const r = reportItem(report(), names);
    const a = automodItem(alertRow(), names);
    const s = safetyItem(sess(), names);
    const j = joinItem([join('1', '2026-12-03T10:00:00Z')])!;
    const ap = appealItem(appeal(), names);
    const d = reportItem(report({ status: 'resolved', resolved_at: '2026-12-03T10:40:00Z' }), names);

    it('reports, filter alerts and safety alerts can be deleted; join requests and appeals need a decision; Done rows are already done', () => {
        expect([r, a, s, j, ap, d].map(i => canTrash(i, mod))).toEqual([true, true, true, false, false, false]);
    });

    it('only reports get an Undo (the API can reopen them); alerts do not', () => {
        expect([r, a, s].map(canUndoTrash)).toEqual([true, false, false]);
    });

    it('the wording tells the truth per kind', () => {
        expect(trashHint(r)).toBe('Moves it to Done');
        expect(trashHint(a)).toBe('Closes it for every moderator');
        expect([r, a, s].map(trashToast)).toEqual(['Moved to Done', 'Filter alert closed', 'Safety alert closed']);
        expect(bulkTrashToast(1)).toBe('1 marked done');
        expect(bulkTrashToast(4)).toBe('4 marked done');
    });

    it('row controls: read toggle first, claim where the viewer may, Delete last; join and appeal rows have no trash', () => {
        expect(rowActions(r, mod, true, ME).map(x => x.id)).toEqual(['read', 'claim', 'trash']);
        expect(rowActions(r, mod, false, ME).map(x => x.id)).toEqual(['unread', 'claim', 'trash']);
        expect(rowActions(a, mod, true, ME).map(x => x.id)).toEqual(['read', 'trash']);
        expect(rowActions(s, mod, false, ME).map(x => x.id)).toEqual(['unread', 'trash']);
        expect(rowActions(j, mod, true, ME).map(x => x.id)).toEqual(['read']);
        expect(rowActions(ap, mod, true, ME).map(x => x.id)).toEqual(['read']);
        expect(rowActions(d, mod, false, ME).map(x => x.id)).toEqual(['reopen']);
        expect(rowActions(reportItem(report({ status: 'dismissed' }), names), mod, false, ME).map(x => x.id)).toEqual(['reopen']);
        expect(rowActions(r, mod, true, ME).find(x => x.id === 'trash')).toMatchObject({ label: 'Delete', hint: 'Moves it to Done', danger: true });
    });

    it('the row trash is never the D key: D stays "delete message for everyone"; #, Delete and Backspace are the row Delete', () => {
        expect(keyToAction({ key: 'd' })).toBe('delete');
        expect(listKeyAction({ key: 'd' })).toBeNull();
        expect(listKeyAction({ key: '#', shiftKey: true })).toBe('trash');
        expect(listKeyAction({ key: '#' })).toBe('trash');
        expect(listKeyAction({ key: 'Delete' })).toBe('trash');
        expect(listKeyAction({ key: 'Backspace' })).toBe('trash');
        expect(listKeyAction({ key: 'I', shiftKey: true })).toBe('read');
        expect(listKeyAction({ key: 'U', shiftKey: true })).toBe('unread');
        expect(listKeyAction({ key: 'x' })).toBe('check');
        // not ours: modifiers, held keys, plain i / u, shifted Delete
        expect(listKeyAction({ key: 'u' })).toBeNull();
        expect(listKeyAction({ key: 'i' })).toBeNull();
        expect(listKeyAction({ key: 'Delete', ctrlKey: true })).toBeNull();
        expect(listKeyAction({ key: 'Delete', shiftKey: true })).toBeNull();
        expect(listKeyAction({ key: '#', repeat: true })).toBeNull();
        expect(listKeyAction({ key: 'x', metaKey: true })).toBeNull();
        // the old map is untouched: E is still done, J/K still move
        expect(keyToAction({ key: 'e' })).toBe('dismiss');
        expect(keyToAction({ key: 'j' })).toBe('next');
        expect(keyToAction({ key: 'U', shiftKey: true })).toBeNull();
    });

    it('claim reads like the detail pane: I\'m on it / Take over from X / Release', () => {
        expect(claimLabel(r, ME)).toEqual({ label: "I'm on it", mine: false });
        expect(claimLabel(reportItem(report({ claimed_by: 'k', claimed_by_username: 'Kenji' }), names), ME).label).toBe('Take over from Kenji');
        const mine = reportItem(report({ claimed_by: ME, claimed_by_username: 'Me' }), names);
        expect(claimLabel(mine, ME)).toEqual({ label: 'Release', mine: true });
        expect(rowActions(mine, mod, false, ME).find(x => x.id === 'claim')).toMatchObject({ label: 'Release', pressed: true });
    });
});

describe('multi-select and bulk (rule 5)', () => {
    const items = open({
        reports: [report({ id: 'r1', created_at: '2026-12-03T10:00:00Z' }), report({ id: 'r2', message_id: 'm7', created_at: '2026-12-03T09:00:00Z' })],
        alerts: [alertRow()], joins: [join('1', '2026-12-03T08:00:00Z')], session: [sess()], appeals: [appeal()],
    });
    const keys = items.map(i => i.key);

    it('bulk Delete closes only what Delete may close; join requests and appeals stay and are counted', () => {
        const p = bulkPlan(items, new Set(keys), mod, EMPTY_READ);
        expect(p.items).toHaveLength(6);
        expect(p.trash.map(i => i.kind).sort()).toEqual(['automod', 'report', 'report', 'safety']);
        expect(p.kept).toBe(2);
        expect(p.undoable).toBe(2);
        expect(bulkTrashHint(p)).toBe('Delete 4. 2 need a decision and stay');
        const onlyJoin = bulkPlan(items, new Set(['join:all']), mod, EMPTY_READ);
        expect(onlyJoin.trash).toHaveLength(0);
        expect(bulkTrashHint(onlyJoin)).toMatch(/need a decision/);
        expect(bulkTrashHint(bulkPlan(items, new Set(['report:r1', 'join:all']), mod, EMPTY_READ))).toBe('Delete 1. 1 needs a decision and stays');
    });

    it('bulk read / unread say what they would change', () => {
        const all = new Set(keys);
        expect(bulkPlan(items, all, mod, EMPTY_READ)).toMatchObject({ anyUnread: true, anyRead: false });
        const read = markRead(EMPTY_READ, items, T('2026-12-03T12:00:00Z'));
        expect(bulkPlan(items, all, mod, read)).toMatchObject({ anyUnread: false, anyRead: true });
        expect(bulkPlan(items, new Set(), mod, read).items).toHaveLength(0);
    });

    it('a click toggles one row; Shift+click sets the whole range to the clicked row\'s new state', () => {
        let c = toggleChecked(new Set(), keys, keys[1], null, false);
        expect([...c]).toEqual([keys[1]]);
        c = toggleChecked(c, keys, keys[4], keys[1], true);
        expect([...c].sort()).toEqual(keys.slice(1, 5).sort());
        c = toggleChecked(c, keys, keys[2], keys[4], true); // keys[2] is on, so the range 2..4 goes off
        expect([...c].sort()).toEqual([keys[1]].sort());
        expect([...toggleChecked(c, keys, keys[1], null, true)]).toEqual([]); // no anchor: just this row
    });

    it('checks on rows that left the list are dropped; the same set comes back when nothing left', () => {
        const c = new Set([keys[0], 'report:gone']);
        expect([...pruneChecked(c, keys)]).toEqual([keys[0]]);
        const k = new Set([keys[0]]);
        expect(pruneChecked(k, keys)).toBe(k);
    });

    it('after several rows go, the selection lands on the next one still there (else the one before)', () => {
        const k = ['a', 'b', 'c', 'd', 'e'];
        expect(selectionAfterRemoveMany(k, new Set(['b', 'c']), 'b')).toBe('d');
        expect(selectionAfterRemoveMany(k, new Set(['d', 'e']), 'e')).toBe('c');
        expect(selectionAfterRemoveMany(k, new Set(['b']), 'd')).toBe('d'); // an unaffected selection stays
        expect(selectionAfterRemoveMany(k, new Set(['b']), null)).toBe('a');
        expect(selectionAfterRemoveMany(k, new Set(k), 'a')).toBeNull();
    });
});

describe('pacing a bulk Delete under the API limit (modAction: 10 per 10 s per route)', () => {
    it('paceDelay waits only once the window already holds the allowance', () => {
        expect(paceDelay([], 1000)).toBe(0);
        const sent = Array.from({ length: BULK_PER_WINDOW }, (_, i) => 1000 + i * 100);
        expect(paceDelay(sent.slice(0, -1), 2000)).toBe(0);
        expect(paceDelay(sent, 2000)).toBe(1000 + BULK_WINDOW_MS - 2000);
        expect(paceDelay(sent, 1000 + BULK_WINDOW_MS)).toBe(0);
    });

    it('runPaced keeps each route under the allowance, retries a 429 once, and reports what failed', async () => {
        let clock = 0;
        const sleeps: number[] = [];
        const sentAt: Record<string, number[]> = {};
        const items = [...Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, route: 'report' })), { id: 'a0', route: 'automod' }, { id: 'bad', route: 'automod' }, { id: 'slow', route: 'safety' }];
        let slowTries = 0;
        const res = await runPaced(items, x => x.route, async x => {
            (sentAt[x.route] ??= []).push(clock);
            clock += 10;
            if (x.id === 'bad') throw Object.assign(new Error('nope'), { response: { status: 403 } });
            if (x.id === 'slow' && slowTries++ === 0) throw Object.assign(new Error('slow down'), { response: { status: 429 } });
        }, { now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; } });
        expect(res.ok.map(x => x.id)).toEqual([...Array.from({ length: 12 }, (_, i) => `r${i}`), 'a0', 'slow']);
        expect(res.failed.map(x => x.id)).toEqual(['bad']);
        // never more than BULK_PER_WINDOW report requests inside any 10 s window
        const rep = sentAt.report;
        for (let i = BULK_PER_WINDOW; i < rep.length; i++) expect(rep[i] - rep[i - BULK_PER_WINDOW]).toBeGreaterThanOrEqual(BULK_WINDOW_MS);
        expect(sleeps).toContain(BULK_WINDOW_MS); // the one 429 retry
    });
});
