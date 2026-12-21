import { describe, expect, it } from 'vitest';
import {
    endsRestriction, parseMemberActioned, parseMemberWarned, parseModNotice, parseModNotices, parseRestriction, removesMe,
    restrictionActive, restrictionFromActioned, noticeAppealStillApplies, banAppealStillApplies, type ModNotice,
} from './memberState';

const SID = '11111111-2222-3333-4444-555555555555';
const NID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const ISO = '2026-11-27T16:40:00.000Z';

describe('parseRestriction', () => {
    it('a timeout keeps its end, reason and case', () => {
        expect(parseRestriction({ kind: 'timeout', until: ISO, reason_public: 'Spam', case_number: 58, appealable: false }))
            .toEqual({ kind: 'timeout', until: Date.parse(ISO), reasonPublic: 'Spam', caseNumber: 58, appealable: false });
    });
    it('a hold never carries an end, a reason or a case, whatever the wire says (the trap must not leak)', () => {
        expect(parseRestriction({ kind: 'hold', until: ISO, reason_public: 'Posted in the trap channel', case_number: 3, appealable: true }))
            .toEqual({ kind: 'hold', until: null, reasonPublic: null, caseNumber: null, appealable: true });
    });
    it('a quarantine keeps its end but never a reason', () => {
        const r = parseRestriction({ kind: 'quarantine', until: ISO, reason_public: 'x', case_number: null });
        expect(r?.until).toBe(Date.parse(ISO));
        expect(r?.reasonPublic).toBeNull();
    });
    it.each([null, undefined, 5, 'x', [], {}, { kind: 'banned' }, { kind: 7 }])('rejects %j', (v) => { expect(parseRestriction(v)).toBeNull(); });
    it('a garbled end becomes "no end", not NaN', () => {
        expect(parseRestriction({ kind: 'timeout', until: 'soon' })?.until).toBeNull();
    });
    it('truncates an enormous reason and ignores an empty one', () => {
        expect(parseRestriction({ kind: 'timeout', until: ISO, reason_public: 'x'.repeat(2000) })?.reasonPublic).toHaveLength(500);
        expect(parseRestriction({ kind: 'timeout', until: ISO, reason_public: '   ' })?.reasonPublic).toBeNull();
    });
});

describe('parseMemberActioned', () => {
    it('reads a timeout', () => {
        expect(parseMemberActioned({ server_id: SID, action: 'timeout', reason_public: 'Spam', expires_at: ISO, case_number: 58, automatic: false }))
            .toEqual({ serverId: SID, action: 'timeout', reasonPublic: 'Spam', expiresAt: Date.parse(ISO), caseNumber: 58, automatic: false, appealable: false });
    });
    it('reads `appealable` and the appeal outcomes; a hold is never appealable', () => {
        expect(parseMemberActioned({ server_id: SID, action: 'ban', case_number: 3, appealable: true })).toMatchObject({ action: 'ban', appealable: true });
        expect(parseMemberActioned({ server_id: SID, action: 'appeal_accepted', case_number: 3 })).toMatchObject({ action: 'appeal_accepted', appealable: false });
        expect(parseMemberActioned({ server_id: SID, action: 'appeal_rejected' })).toMatchObject({ action: 'appeal_rejected' });
        expect(parseMemberActioned({ server_id: SID, action: 'hold', appealable: true })).toMatchObject({ appealable: false });
    });
    it('a hold has no reason, end or case on the client either', () => {
        expect(parseMemberActioned({ server_id: SID, action: 'hold', reason_public: 'r', expires_at: ISO, case_number: 4 }))
            .toMatchObject({ action: 'hold', reasonPublic: null, expiresAt: null, caseNumber: null });
    });
    it('an UNKNOWN action is ignored (a newer server must not confuse an older client)', () => {
        expect(parseMemberActioned({ server_id: SID, action: 'teleport' })).toBeNull();
    });
    it.each([null, 'x', { action: 'kick' }, { server_id: 'nope', action: 'kick' }, { server_id: SID }])('rejects %j', (v) => { expect(parseMemberActioned(v)).toBeNull(); });
    it('classifies end and removal', () => {
        const mk = (action: string) => parseMemberActioned({ server_id: SID, action })!;
        expect(endsRestriction(mk('untimeout'))).toBe(true);
        expect(endsRestriction(mk('release'))).toBe(true);
        expect(endsRestriction(mk('timeout'))).toBe(false);
        for (const a of ['kick', 'softban', 'ban']) expect(removesMe(mk(a))).toBe(true);
        expect(removesMe(mk('unban'))).toBe(false);
    });
    it('turns timeout / hold into a restriction and nothing else', () => {
        const mk = (action: string) => parseMemberActioned({ server_id: SID, action, expires_at: ISO })!;
        expect(restrictionFromActioned(mk('timeout'))?.kind).toBe('timeout');
        expect(restrictionFromActioned(mk('hold'))).toMatchObject({ kind: 'hold', until: null });
        expect(restrictionFromActioned(mk('kick'))).toBeNull();
    });
});

describe('parseMemberWarned', () => {
    it('reads the ladder heads-up', () => {
        expect(parseMemberWarned({ server_id: SID, case_number: 57, reason_public: 'Invite links', expires_at: ISO, warns_open: 2,
            next_step: { remaining: 1, action: 'timeout', count: 3, within_days: 30 } }))
            .toEqual({ serverId: SID, caseNumber: 57, reasonPublic: 'Invite links', expiresAt: Date.parse(ISO), warnsOpen: 2,
                next: { remaining: 1, action: 'timeout', count: 3, withinDays: 30 } });
    });
    it('a server that hides its ladder sends next_step null: no heads-up', () => {
        expect(parseMemberWarned({ server_id: SID, warns_open: 1, next_step: null })?.next).toBeNull();
    });
    it('rejects a payload without a server id', () => { expect(parseMemberWarned({ warns_open: 1 })).toBeNull(); expect(parseMemberWarned(null)).toBeNull(); });
});

describe('parseModNotice(s)', () => {
    const row = { id: NID, server_id: SID, server_name: 'Game night', kind: 'ban', reason_public: 'Spam', expires_at: ISO, case_number: 61, appealable: false, created_at: '2026-11-27T10:00:00.000Z' };
    it('reads a row', () => {
        expect(parseModNotice(row)).toEqual({ id: NID, serverId: SID, serverName: 'Game night', kind: 'ban', reasonPublic: 'Spam', expiresAt: Date.parse(ISO), caseNumber: 61, appealable: false, createdAt: Date.parse('2026-11-27T10:00:00.000Z') });
    });
    it('a hold row carries no reason, end or case', () => {
        expect(parseModNotice({ ...row, kind: 'hold' })).toMatchObject({ kind: 'hold', reasonPublic: null, expiresAt: null, caseNumber: null });
    });
    it('rejects an unknown kind, a bad id and a missing time', () => {
        expect(parseModNotice({ ...row, kind: 'shout' })).toBeNull();
        expect(parseModNotice({ ...row, id: 'x' })).toBeNull();
        expect(parseModNotice({ ...row, created_at: 'never' })).toBeNull();
    });
    it('a missing server name falls back to a neutral phrase', () => { expect(parseModNotice({ ...row, server_name: '' })?.serverName).toBe('a server'); });
    it('a list is newest first, malformed rows dropped, and an odd body is empty', () => {
        const older = { ...row, id: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee', created_at: '2026-11-26T10:00:00.000Z' };
        const out = parseModNotices({ notices: [older, { junk: true }, row] });
        expect(out.map(n => n.createdAt)).toEqual([Date.parse(row.created_at), Date.parse(older.created_at)]);
        expect(parseModNotices(null)).toEqual([]);
        expect(parseModNotices({ pending_migration: true, notices: [] })).toEqual([]);
    });
});

describe('restrictionActive', () => {
    const now = 1000;
    const t = (until: number | null) => ({ kind: 'timeout' as const, until, reasonPublic: null, caseNumber: null, appealable: false });
    it('a timeout is active until its end; no end = not active', () => {
        expect(restrictionActive(t(now + 1), now)).toBe(true);
        expect(restrictionActive(t(now), now)).toBe(false);
        expect(restrictionActive(t(null), now)).toBe(false);
    });
    it('a hold has no clock', () => {
        expect(restrictionActive({ kind: 'hold', until: null, reasonPublic: null, caseNumber: null, appealable: false }, now)).toBe(true);
    });
    it('null is not active', () => { expect(restrictionActive(null, now)).toBe(false); });
});

describe('noticeAppealStillApplies: no dead-end "Appeal…" after the ban is over', () => {
    const T = 1_800_000_000_000;
    const row = (o: Partial<ModNotice>): ModNotice => ({ id: 'n', serverId: SID, serverName: 'g', kind: 'ban', reasonPublic: null, expiresAt: null, caseNumber: 7, appealable: true, createdAt: T, ...o });
    it('an active appealable ban offers it', () => { expect(noticeAppealStillApplies(row({}), [row({})], T + 1000)).toBe(true); });
    it('a later unban notice (daily sweep or a moderator) for the same server hides it', () => {
        const unban = row({ id: 'u', kind: 'unban', appealable: false, createdAt: T + 5 });
        expect(noticeAppealStillApplies(row({}), [row({}), unban], T + 10)).toBe(false);
    });
    it('an accepted appeal hides it too, but an unban in ANOTHER server does not', () => {
        expect(noticeAppealStillApplies(row({}), [row({}), row({ id: 'a', kind: 'appeal_ok', createdAt: T + 1 })], T + 10)).toBe(false);
        expect(noticeAppealStillApplies(row({}), [row({}), row({ id: 'u', kind: 'unban', serverId: 'other', createdAt: T + 5 })], T + 10)).toBe(true);
    });
    it('an accepted appeal for THIS case hides "Appeal…" on a timeout row; one for another case does not', () => {
        const to = row({ kind: 'timeout', caseNumber: 4, expiresAt: T + 3_600_000 });
        expect(noticeAppealStillApplies(to, [to, row({ id: 'a', kind: 'appeal_ok', caseNumber: 4, createdAt: T + 1 })], T + 10)).toBe(false);
        expect(noticeAppealStillApplies(to, [to, row({ id: 'a', kind: 'appeal_ok', caseNumber: 9, createdAt: T + 1 })], T + 10)).toBe(true);
    });
    it('an earlier unban (before a re-ban) does not hide the new ban', () => {
        expect(noticeAppealStillApplies(row({ createdAt: T }), [row({ createdAt: T }), row({ id: 'u', kind: 'unban', createdAt: T - 50 })], T + 10)).toBe(true);
    });
    it('a ban / timeout whose end has passed hides it; non-appealable rows never show it', () => {
        expect(noticeAppealStillApplies(row({ expiresAt: T + 5 }), [], T + 10)).toBe(false);
        expect(noticeAppealStillApplies(row({ kind: 'timeout', expiresAt: T + 5 }), [], T + 10)).toBe(false);
        expect(noticeAppealStillApplies(row({ appealable: false }), [], T)).toBe(false);
        expect(noticeAppealStillApplies(row({ kind: 'warn' }), [], T)).toBe(false);
    });
    it('banAppealStillApplies: a temporary ban past its end offers nothing', () => {
        expect(banAppealStillApplies(true, null, T)).toBe(true);
        expect(banAppealStillApplies(true, T + 5, T)).toBe(true);
        expect(banAppealStillApplies(true, T + 5, T + 5)).toBe(false);
        expect(banAppealStillApplies(false, null, T)).toBe(false);
    });
});
