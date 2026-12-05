import { describe, expect, it } from 'vitest';
import { Permissions } from '@cipherline/shared';
import {
    actionsFor, automodItem, automodStateCopy, automodStateOf, buildDoneItems, buildOpenItems, canDecideJoins, canLockdown, canUseInbox, countItems, filterItems, initials, isTypingTarget, joinItem,
    keyToAction, moveSelection, reportItem, safetyItem, selectionAfterRemove, sessionAlertFrom, shortAge, sortItems,
    type ModAlertRow, type Names, type ReportRow, type SessionAlert, type Viewer,
} from './modInboxModel';
import type { JoinRequestRow } from '../../utils/safety';

const U1 = '00000000-0000-4000-8000-0000000000a1';
const C1 = '00000000-0000-4000-8000-0000000000c1';
const NOW = Date.parse('2026-11-27T12:00:00Z');
const names: Names = { channel: (id) => (id === C1 ? 'general' : null), member: (id) => (id === U1 ? 'Wren' : null) };

const report = (o: Partial<ReportRow> = {}): ReportRow => ({
    id: 'r1', channel_id: C1, channel_name: 'general', message_id: 'm1', target_user_id: U1, target_username: 'Wren', category: 'spam', status: 'open',
    claimed_by: null, claimed_by_username: null, created_at: '2026-11-27T11:52:00Z', resolved_at: null, other_reports: 0, ...o,
});
const alertRow = (o: Partial<ModAlertRow> = {}): ModAlertRow => ({ id: 'a1', channel_id: C1, message_id: 'm2', flags: 1, status: 'open', first_at: '2026-11-27T11:00:00Z', last_at: '2026-11-27T11:30:00Z', ...o });
const join = (id: string, o: Partial<JoinRequestRow> = {}): JoinRequestRow => ({
    id, user_id: `u-${id}`, username: `user_${id}`, discriminator: 1, reason: 'approval_required', gate_results: {}, status: 'pending',
    created_at: '2026-11-27T11:48:00Z', decided_at: null, account_created_at: '2026-11-20T00:00:00Z', email_verified: true, ...o,
});
const sess = (o: Partial<SessionAlert> = {}): SessionAlert => ({
    id: 's1', serverId: 'srv', kind: 'honeypot_trip', at: NOW - 60_000, userId: U1, channelId: C1, action: 'ban', check: null, applied: true, blocked: null, joins: null, code: null, ...o,
});

const mod: Viewer = { perms: Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.MANAGE_MESSAGES | Permissions.MUTE_MEMBERS, isOwner: false };
const nobody: Viewer = { perms: 0n, isOwner: false };

describe('item building', () => {
    it('a report becomes a row naming the member, category and channel; extra reports show as "Report xN"', () => {
        const i = reportItem(report({ other_reports: 2 }), names);
        expect(i).toMatchObject({ key: 'report:r1', kind: 'report', title: 'Wren', count: 3, memberId: U1, channelId: C1, messageId: 'm1', done: false });
        expect(i.sub).toBe('Spam or unsolicited messages · #general');
        expect(i.tag.label).toBe('Report x3');
        expect(reportItem(report(), names).tag.label).toBe('Report');
    });
    it('a claimed open report shows who is on it; a closed one does not', () => {
        expect(reportItem(report({ claimed_by: 'k', claimed_by_username: 'Kenji' }), names).claimedBy).toBe('Kenji');
        const closed = reportItem(report({ status: 'resolved', resolved_at: '2026-11-27T11:55:00Z', claimed_by_username: 'Kenji' }), names);
        expect(closed.claimedBy).toBeNull();
        expect(closed.done).toBe(true);
    });
    it('a report with no target still renders', () => {
        expect(reportItem(report({ target_user_id: null, target_username: null }), names).title).toBe('A member');
    });
    it('a filter alert says how many devices flagged it and carries ids only', () => {
        const i = automodItem(alertRow({ flags: 3 }), names);
        expect(i.sub).toBe('#general · flagged on 3 devices');
        expect(i.memberId).toBeNull();
        expect(i.messageId).toBe('m2');
    });
    it('a filter alert shows what automod is doing with it (and an unknown or missing state shows nothing)', () => {
        expect(automodItem(alertRow({ automod: 'confirmed' }), names).sub).toBe('#general · Confirmed by automod');
        expect(automodItem(alertRow({ flags: 2, automod: 'waiting' }), names).sub).toBe('#general · flagged on 2 devices · Waiting for automod');
        expect(automodItem(alertRow({ automod: 'needs_person' }), names).sub).toBe('#general · Needs a person');
        expect(automodItem(alertRow({ automod: 'bogus' as never }), names).sub).toBe('#general');
        expect(automodStateOf({})).toBeNull();
        for (const s of ['confirmed', 'checking', 'waiting', 'needs_person'] as const) expect(automodStateCopy(s).line.length).toBeGreaterThan(20);
    });
    it('all pending join requests collapse into ONE item; nobody waiting means no item', () => {
        expect(joinItem([])).toBeNull();
        expect(joinItem([join('1', { status: 'approved' })])).toBeNull();
        const j = joinItem([join('1'), join('2'), join('3'), join('4')])!;
        expect(j.title).toBe('4 people waiting to join');
        expect(j.sub).toBe('user_1, user_2, user_3, +1');
        expect(joinItem([join('1')])!.title).toBe('1 person waiting to join');
    });
    it('session safety alerts get a plain-language row for each kind', () => {
        expect(safetyItem(sess(), names).title).toBe('Wren posted in the trap channel');
        expect(safetyItem(sess(), names).sub).toBe('#general · ban applied');
        expect(safetyItem(sess({ kind: 'join_check', check: 'account_age', userId: null }), names).sub).toBe('Flagged for a new account');
        expect(safetyItem(sess({ kind: 'raid_detected', joins: 18, userId: null }), names).sub).toBe('18 joins in the last minute');
        expect(safetyItem(sess({ kind: 'antinuke', action: 'channel_delete', blocked: true, userId: null }), names).sub).toBe('channel delete · blocked');
        expect(safetyItem(sess({ kind: 'automation_alert', code: 'spam_wave' }), names).sub).toContain('spam wave');
    });
});

describe('ordering, filtering, counts', () => {
    const inputs = {
        reports: [report({ id: 'old', created_at: '2026-11-27T09:00:00Z' }), report({ id: 'new', created_at: '2026-11-27T11:59:00Z' }), report({ id: 'gone', status: 'dismissed' })],
        alerts: [alertRow(), alertRow({ id: 'closed', status: 'closed' })],
        joins: [join('1'), join('2')],
        session: [sess()],
        doneReports: [report({ id: 'd1', status: 'resolved', resolved_at: '2026-11-27T10:00:00Z' }), report({ id: 'd2', status: 'dismissed', resolved_at: '2026-11-27T11:00:00Z' }), report({ id: 'still-open' })],
    };
    const open = buildOpenItems(inputs, names);
    const done = buildDoneItems(inputs, names);

    it('open items exclude closed reports and closed alerts, newest first', () => {
        expect(open.map(i => i.key)).toEqual(['report:new', 'safety:s1', 'join:all', 'automod:a1', 'report:old']);
        expect(open.some(i => i.key === 'report:gone')).toBe(false);
    });
    it('done items are only resolved or dismissed reports, newest first', () => {
        expect(done.map(i => i.key)).toEqual(['report:d2', 'report:d1']);
    });
    it('filters pick one kind; Done shows the done list; Everything shows all open', () => {
        expect(filterItems(open, done, 'all')).toHaveLength(5);
        expect(filterItems(open, done, 'report').map(i => i.key)).toEqual(['report:new', 'report:old']);
        expect(filterItems(open, done, 'join')).toHaveLength(1);
        expect(filterItems(open, done, 'safety')).toHaveLength(1);
        expect(filterItems(open, done, 'automod')).toHaveLength(1);
        expect(filterItems(open, done, 'done')).toEqual(done);
    });
    it('counts add up (join is one item) and Done carries its own count', () => {
        expect(countItems(open, done.length)).toEqual({ all: 5, report: 2, automod: 1, join: 1, safety: 1, appeal: 0, done: 2 });
    });
    it('sorting is stable on ties (by key) and does not mutate', () => {
        const a = reportItem(report({ id: 'b' }), names); const b = reportItem(report({ id: 'a' }), names);
        const input = [a, b];
        expect(sortItems(input).map(i => i.key)).toEqual(['report:a', 'report:b']);
        expect(input[0]).toBe(a);
    });
});

describe('who may do what (hidden, never disabled)', () => {
    it('the inbox needs kick, ban or manage messages; the owner and administrators always pass', () => {
        expect(canUseInbox(nobody)).toBe(false);
        expect(canUseInbox({ perms: Permissions.MANAGE_MESSAGES, isOwner: false })).toBe(true);
        expect(canUseInbox({ perms: Permissions.KICK_MEMBERS, isOwner: false })).toBe(true);
        expect(canUseInbox({ perms: Permissions.MUTE_MEMBERS, isOwner: false })).toBe(false);
        expect(canUseInbox({ perms: 0n, isOwner: true })).toBe(true);
        expect(canUseInbox({ perms: Permissions.ADMINISTRATOR, isOwner: false })).toBe(true);
    });
    it('join decisions need kick; lockdown needs manage server, kick or ban', () => {
        expect(canDecideJoins({ perms: Permissions.BAN_MEMBERS, isOwner: false })).toBe(false);
        expect(canDecideJoins({ perms: Permissions.KICK_MEMBERS, isOwner: false })).toBe(true);
        expect(canLockdown({ perms: Permissions.BAN_MEMBERS, isOwner: false })).toBe(true);
        expect(canLockdown({ perms: Permissions.MANAGE_MESSAGES, isOwner: false })).toBe(false);
    });
    it('a report offers claim, dismiss, delete and every member action the viewer holds, plus case', () => {
        expect(actionsFor(reportItem(report(), names), mod)).toEqual(['claim', 'dismiss', 'delete', 'warn', 'timeout', 'kick', 'ban', 'case']);
    });
    it('hides what the viewer cannot do', () => {
        const onlyMessages: Viewer = { perms: Permissions.MANAGE_MESSAGES, isOwner: false };
        expect(actionsFor(reportItem(report(), names), onlyMessages)).toEqual(['claim', 'dismiss', 'delete', 'case']);
        const banOnly: Viewer = { perms: Permissions.BAN_MEMBERS, isOwner: false };
        expect(actionsFor(reportItem(report(), names), banOnly)).toEqual(['claim', 'dismiss', 'ban', 'case']);
    });
    it('no message means no Delete; no member means no member actions; a closed report has no claim or dismiss', () => {
        expect(actionsFor(reportItem(report({ message_id: null }), names), mod)).not.toContain('delete');
        expect(actionsFor(automodItem(alertRow(), names), mod)).toEqual(['dismiss', 'delete']); // a filter alert can be closed (POST mod-alerts/:id/dismiss)
        const closed = reportItem(report({ status: 'dismissed' }), names);
        expect(actionsFor(closed, mod)).not.toContain('claim');
        expect(actionsFor(closed, mod)).not.toContain('dismiss');
    });
    it('session alerts can be cleared locally; join requests have no bar actions', () => {
        expect(actionsFor(safetyItem(sess(), names), mod)).toContain('dismiss');
        expect(actionsFor(joinItem([join('1')])!, mod)).toEqual([]);
    });
});

describe('keyboard map (SPEC 2.8)', () => {
    const k = (key: string, extra: object = {}) => keyToAction({ key, ...extra });
    it('J/K and arrows move; E, D, W, T, B, C are the actions, in either case', () => {
        expect(k('j')).toBe('next'); expect(k('K')).toBe('prev'); expect(k('ArrowDown')).toBe('next'); expect(k('ArrowUp')).toBe('prev');
        expect(k('e')).toBe('dismiss'); expect(k('d')).toBe('delete'); expect(k('W')).toBe('warn'); expect(k('t')).toBe('timeout'); expect(k('b')).toBe('ban'); expect(k('c')).toBe('case');
    });
    it('any modifier, a held key, or an unmapped key is not ours (Ctrl+Shift+M and Ctrl+C keep working)', () => {
        for (const e of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }]) expect(k('c', e)).toBeNull();
        expect(k('x')).toBeNull(); expect(k('Enter')).toBeNull(); expect(k('Escape')).toBeNull();
    });
    it('typing targets swallow the keys', () => {
        expect(isTypingTarget({ tagName: 'INPUT' })).toBe(true);
        expect(isTypingTarget({ tagName: 'TEXTAREA' })).toBe(true);
        expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
        expect(isTypingTarget({ tagName: 'DIV', getAttribute: () => 'textbox' })).toBe(true);
        expect(isTypingTarget({ tagName: 'BUTTON' })).toBe(false);
        expect(isTypingTarget(null)).toBe(false);
    });
    it('moveSelection clamps, starts at the first, and handles an empty list', () => {
        const keys = ['a', 'b', 'c'];
        expect(moveSelection(keys, 'a', 1)).toBe('b');
        expect(moveSelection(keys, 'c', 1)).toBe('c');
        expect(moveSelection(keys, 'a', -1)).toBe('a');
        expect(moveSelection(keys, null, 1)).toBe('a');
        expect(moveSelection(keys, null, -1)).toBe('c');
        expect(moveSelection(keys, 'gone', 1)).toBe('a');
        expect(moveSelection([], 'a', 1)).toBeNull();
    });
    it('after removing the selected item the next one (else the previous) is chosen', () => {
        expect(selectionAfterRemove(['a', 'b', 'c'], 'b')).toBe('c');
        expect(selectionAfterRemove(['a', 'b', 'c'], 'c')).toBe('b');
        expect(selectionAfterRemove(['a'], 'a')).toBeNull();
        expect(selectionAfterRemove(['a', 'b'], 'zzz')).toBe('a');
    });
});

describe('small helpers', () => {
    it('shortAge', () => {
        expect(shortAge(NOW - 10_000, NOW)).toBe('now'); expect(shortAge(NOW - 8 * 60_000, NOW)).toBe('8m');
        expect(shortAge(NOW - 3 * 3_600_000, NOW)).toBe('3h'); expect(shortAge(NOW - 72 * 3_600_000, NOW)).toBe('3d');
        expect(shortAge(NOW + 5000, NOW)).toBe('now');
    });
    it('initials', () => { expect(initials('Wren')).toBe('WR'); expect(initials('rae_alt')).toBe('RA'); expect(initials(null)).toBe('?'); expect(initials('   ')).toBe('?'); });
});

describe('session alerts from gateway pokes', () => {
    const srv = '00000000-0000-4000-8000-0000000000b1';
    it('keeps the kinds the API stores (build 3A added lockdown_started, flood, reaction_spam); ignores the rest', () => {
        for (const kind of ['honeypot_trip', 'join_check', 'raid_detected', 'antinuke', 'automation_alert', 'lockdown_started', 'flood', 'reaction_spam']) expect(sessionAlertFrom({ server_id: srv, kind }, NOW)?.kind).toBe(kind);
        for (const kind of ['join_request', 'automod_flag', 'settings_changed', 'weird']) expect(sessionAlertFrom({ server_id: srv, kind }, NOW)).toBeNull();
    });
    it('a burst for the same person in the same minute is one row; a different minute is a new row', () => {
        const a = sessionAlertFrom({ server_id: srv, kind: 'honeypot_trip', user_id: U1 }, NOW)!;
        const b = sessionAlertFrom({ server_id: srv, kind: 'honeypot_trip', user_id: U1 }, NOW + 5000)!;
        const c = sessionAlertFrom({ server_id: srv, kind: 'honeypot_trip', user_id: U1 }, NOW + 120_000)!;
        expect(a.id).toBe(b.id); expect(a.id).not.toBe(c.id);
    });
    it('an automation notice is keyed by its item id and its target user', () => {
        const a = sessionAlertFrom({ server_id: srv, kind: 'automation_alert', item_id: 'x1', target_user_id: U1, code: 'c' }, NOW)!;
        expect(a).toMatchObject({ id: 'automation_alert:x1', userId: U1, code: 'c' });
    });
});


describe('appeals in the inbox', () => {
    const row = (over: Record<string, unknown> = {}) => ({
        id: 'a1', caseNumber: 12, status: 'pending', createdAt: 5_000, decidedAt: null, targetUserId: 'u9', targetName: 'robin', caseAction: 'ban', caseReason: null, caseStatus: 'open',
        epoch: 1, envelope: { eph_pub_b64: 'e', nonce_b64: 'n', ciphertext_b64: 'c' }, reply: null, ...over,
    }) as never;
    const names = { channel: () => null, member: () => null };
    const none = { reports: [], alerts: [], joins: [], session: [], doneReports: [] };
    it('a pending appeal is an open item that names the member and the case, never the text', () => {
        const open = buildOpenItems({ ...none, appeals: [row()] }, names);
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({ key: 'appeal:a1', kind: 'appeal', title: 'robin appealed', sub: 'a ban · Case #12', memberId: 'u9', done: false });
        expect(open[0].tag.tone).toBe('appeal');
        expect(JSON.stringify(open[0])).not.toContain('ciphertext_b64\":\"c\",\"text');
    });
    it('a decided appeal is Done, ordered by when it was decided', () => {
        const done = buildDoneItems({ ...none, appeals: [row({ status: 'accepted', decidedAt: 9_000 }), row({ id: 'a2', status: 'rejected', decidedAt: 7_000, createdAt: 1 })] }, names);
        expect(done.map(i => i.key)).toEqual(['appeal:a1', 'appeal:a2']);
        expect(done.every(i => i.done)).toBe(true);
    });
    it('the Appeals filter and count only see pending appeals; other filters ignore them', () => {
        const open = buildOpenItems({ ...none, appeals: [row(), row({ id: 'a3', status: 'accepted', decidedAt: 2 })] }, names);
        expect(countItems(open, 0).appeal).toBe(1);
        expect(filterItems(open, [], 'appeal')).toHaveLength(1);
        expect(filterItems(open, [], 'report')).toHaveLength(0);
    });
    it('an appeal offers no member actions in the toolbar: it is answered in its own pane', () => {
        const item = buildOpenItems({ ...none, appeals: [row()] }, names)[0];
        expect(actionsFor(item, { perms: ~0n, isOwner: true })).toEqual([]);
    });
});
