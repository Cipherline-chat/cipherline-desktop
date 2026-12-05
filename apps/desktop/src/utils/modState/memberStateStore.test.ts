import { describe, expect, it } from 'vitest';
import {
    EMPTY_STATE, clearChatAgain, clearRemoved, dismissTimeline, markSeen, reduceActioned, reduceExpired, reduceWarned, removeNotice, setNotices, setRestriction,
    setRestrictions, unreadCount, visibleTimeline, type MemberState,
} from './memberStateStore';
import type { MemberActioned, MemberWarned, ModNotice } from './memberState';

const S1 = '11111111-2222-3333-4444-555555555555';
const S2 = '66666666-2222-3333-4444-555555555555';
const NOW = 1_800_000_000_000;
const ctx = (serverName = 'Game night', now = NOW) => ({ serverName, now });
const act = (over: Partial<MemberActioned>): MemberActioned => ({ serverId: S1, action: 'timeout', reasonPublic: null, expiresAt: NOW + 3_600_000, caseNumber: 58, automatic: false, appealable: false, ...over });

describe('timeout lifecycle', () => {
    it('start: sets the restriction and adds ONE private notice', () => {
        const s = reduceActioned(EMPTY_STATE, act({ reasonPublic: 'Spam' }), ctx());
        expect(s.restrictions[S1]).toMatchObject({ kind: 'timeout', until: NOW + 3_600_000, reasonPublic: 'Spam' });
        expect(s.timeline).toHaveLength(1);
        expect(s.timeline[0]).toMatchObject({ kind: 'timeout_start', serverId: S1, serverName: 'Game night', reasonPublic: 'Spam' });
    });
    it('a replacement timeout updates the notice in place instead of stacking', () => {
        let s = reduceActioned(EMPTY_STATE, act({}), ctx());
        s = reduceActioned(s, act({ expiresAt: NOW + 7_200_000 }), ctx('Game night', NOW + 5));
        expect(s.timeline.filter(n => n.kind === 'timeout_start')).toHaveLength(1);
        expect(s.restrictions[S1]?.until).toBe(NOW + 7_200_000);
    });
    it('end (untimeout): clears the restriction, removes the start notice, adds "You can chat again"', () => {
        let s = reduceActioned(EMPTY_STATE, act({}), ctx());
        s = reduceActioned(s, act({ action: 'untimeout', expiresAt: null }), ctx('Game night', NOW + 10));
        expect(s.restrictions[S1]).toBeNull();
        expect(s.timeline.map(n => n.kind)).toEqual(['timeout_end']);
    });
    it('an "untimeout" for a pause I never had says nothing (no stray "You can chat again")', () => {
        const s = reduceActioned(EMPTY_STATE, act({ action: 'untimeout', expiresAt: null }), ctx());
        expect(s.timeline).toHaveLength(0);
    });
    it('the clock ending a timeout resolves it locally with the same end notice', () => {
        let s = reduceActioned(EMPTY_STATE, act({}), ctx());
        s = reduceExpired(s, S1, ctx('Game night', NOW + 3_600_100));
        expect(s.restrictions[S1]).toBeNull();
        expect(s.timeline.map(n => n.kind)).toEqual(['timeout_end']);
        expect(reduceExpired(s, S1, ctx())).toBe(reduceExpired(s, S1, ctx())); // idempotent: nothing left to resolve
    });
    it('a timeout event with no end is ignored (never invent one)', () => {
        expect(reduceActioned(EMPTY_STATE, act({ expiresAt: null }), ctx())).toBe(EMPTY_STATE);
    });
    it('servers are independent', () => {
        let s = reduceActioned(EMPTY_STATE, act({}), ctx());
        s = reduceActioned(s, act({ serverId: S2 }), ctx('Dev Lounge'));
        s = reduceActioned(s, act({ action: 'untimeout', expiresAt: null }), ctx());
        expect(s.restrictions[S1]).toBeNull();
        expect(s.restrictions[S2]).not.toBeNull();
    });
});

describe('hold', () => {
    it('a hold has no end and no reason, and its notice says so generically', () => {
        const s = reduceActioned(EMPTY_STATE, act({ action: 'hold', expiresAt: null }), ctx());
        expect(s.restrictions[S1]).toEqual({ kind: 'hold', until: null, reasonPublic: null, caseNumber: null, appealable: false });
        expect(s.timeline[0]).toMatchObject({ kind: 'hold', until: null, reasonPublic: null, caseNumber: null });
    });
    it('release ends it', () => {
        let s = reduceActioned(EMPTY_STATE, act({ action: 'hold', expiresAt: null }), ctx());
        s = reduceActioned(s, act({ action: 'release', expiresAt: null }), ctx());
        expect(s.restrictions[S1]).toBeNull();
        expect(s.timeline.map(n => n.kind)).toEqual(['timeout_end']);
    });
    it('a hold after a timeout ended replaces the old "You can chat again" (mark 28), on that server only', () => {
        let s = reduceActioned(EMPTY_STATE, act({}), ctx());
        s = reduceActioned(s, act({ serverId: S2 }), ctx('Dev Lounge'));
        s = reduceActioned(s, act({ action: 'untimeout', expiresAt: null }), ctx('Game night', NOW + 10));
        s = reduceActioned(s, act({ serverId: S2, action: 'untimeout', expiresAt: null }), ctx('Dev Lounge', NOW + 10));
        s = reduceActioned(s, act({ action: 'hold', expiresAt: null }), ctx('Game night', NOW + 20));
        expect(s.timeline.filter(n => n.serverId === S1).map(n => n.kind)).toEqual(['hold']);
        expect(s.timeline.filter(n => n.serverId === S2).map(n => n.kind)).toEqual(['timeout_end']);
    });
});

describe('say it once (owner\'s UX round 2026-12-02, marks 25 and 28)', () => {
    const ended = () => reduceActioned(reduceActioned(EMPTY_STATE, act({}), ctx()), act({ action: 'untimeout', expiresAt: null }), ctx('Game night', NOW + 10));
    it('clearChatAgain: a paused channel, a lockdown, a hold or a timeout in the message box\'s place clears "You can chat again"', () => {
        for (const kind of ['paused', 'lockdown', 'hold', 'timeout'] as const) {
            const s = clearChatAgain(ended(), S1, kind);
            expect(s.timeline.filter(n => n.kind === 'timeout_end')).toHaveLength(0);
        }
    });
    it('clearChatAgain: a live composer, the rules gate, an update or the removed page keep it; so does another server; no-op returns the same state', () => {
        const s = ended();
        for (const kind of ['live', 'rules', 'update', 'page'] as const) expect(clearChatAgain(s, S1, kind)).toBe(s);
        expect(clearChatAgain(s, S2, 'paused')).toBe(s);
        expect(clearChatAgain(EMPTY_STATE, S1, 'paused')).toBe(EMPTY_STATE);
    });
    it('clearChatAgain leaves the other notices alone (a warning stays)', () => {
        const w: MemberWarned = { serverId: S1, caseNumber: 1, reasonPublic: 'x', expiresAt: null, warnsOpen: 1, next: null };
        const s = clearChatAgain(reduceWarned(ended(), w, ctx()), S1, 'paused');
        expect(s.timeline.map(n => n.kind)).toEqual(['warn']);
    });
    it('visibleTimeline: during a timeout the bar says it, so its card is hidden (kept in the store for the ring)', () => {
        const s = reduceActioned(EMPTY_STATE, act({ reasonPublic: 'Spam' }), ctx());
        expect(visibleTimeline(s.timeline, 'timeout')).toEqual([]);
        expect(s.timeline.map(n => n.kind)).toEqual(['timeout_start']);
        // A hold outranks the timeout in the message box: the timeout card is the only place the timeout is said, so it shows.
        expect(visibleTimeline(s.timeline, 'hold').map(n => n.kind)).toEqual(['timeout_start']);
    });
    it('visibleTimeline: "You can chat again" is hidden at once under a can\'t-chat state, shown on a live composer; unchanged input is returned as is', () => {
        const t = ended().timeline;
        expect(visibleTimeline(t, 'paused')).toEqual([]);
        expect(visibleTimeline(t, 'live')).toBe(t);
        expect(visibleTimeline(t, 'rules')).toBe(t);
    });
});

describe('removal', () => {
    it('a ban records the page data with the end, and drops that server\'s pause and notices', () => {
        let s = reduceActioned(EMPTY_STATE, act({}), ctx());
        s = reduceActioned(s, act({ action: 'ban', reasonPublic: 'Invite links', expiresAt: NOW + 7 * 86_400_000, caseNumber: 61 }), ctx());
        expect(s.removed[S1]).toMatchObject({ action: 'ban', serverName: 'Game night', reasonPublic: 'Invite links', expiresAt: NOW + 7 * 86_400_000, caseNumber: 61 });
        expect(s.restrictions[S1]).toBeNull();
        expect(s.timeline).toHaveLength(0);
    });
    it('a kick never has an end', () => {
        const s = reduceActioned(EMPTY_STATE, act({ action: 'kick', expiresAt: NOW + 5 }), ctx());
        expect(s.removed[S1]).toMatchObject({ action: 'kick', expiresAt: null });
    });
    it('a softban reads as a removal (kick)', () => {
        expect(reduceActioned(EMPTY_STATE, act({ action: 'softban', expiresAt: null }), ctx()).removed[S1]?.action).toBe('kick');
    });
    it('a late member:actioned after server:removed keeps the original time and name', () => {
        let s = reduceActioned(EMPTY_STATE, act({ action: 'ban', expiresAt: null }), ctx('Game night', NOW));
        s = reduceActioned(s, act({ action: 'ban', expiresAt: null, reasonPublic: 'Late detail' }), ctx('(renamed)', NOW + 999));
        expect(s.removed[S1]).toMatchObject({ at: NOW, serverName: 'Game night', reasonPublic: 'Late detail' });
    });
    it('leaving the page clears it; clearing nothing is a no-op', () => {
        const s = reduceActioned(EMPTY_STATE, act({ action: 'kick', expiresAt: null }), ctx());
        expect(clearRemoved(s, S1).removed[S1]).toBeUndefined();
        expect(clearRemoved(EMPTY_STATE, S1)).toBe(EMPTY_STATE);
    });
    it('a live unban / accepted appeal stops the earlier ban row in "From your servers" offering Appeal (page open or not)', () => {
        const ban: ModNotice = { id: 'b', serverId: S1, serverName: 'g', kind: 'ban', reasonPublic: null, expiresAt: null, caseNumber: 7, appealable: true, createdAt: NOW };
        const other: ModNotice = { ...ban, id: 'o', serverId: S2 };
        let s = setNotices(EMPTY_STATE, [ban, other]);
        s = reduceActioned(s, act({ action: 'ban', expiresAt: null, appealable: true }), ctx());
        s = reduceActioned(s, act({ action: 'unban', expiresAt: null }), ctx('g', NOW + 1));
        expect(s.removed[S1]).toBeUndefined();
        expect(s.notices.find(n => n.id === 'b')?.appealable).toBe(false);
        expect(s.notices.find(n => n.id === 'o')?.appealable).toBe(true);
        // no page open: still updated
        const t = reduceActioned(setNotices(EMPTY_STATE, [ban]), act({ action: 'appeal_accepted', expiresAt: null }), ctx());
        expect(t.notices[0].appealable).toBe(false);
    });
    it('an unban says nothing live', () => { expect(reduceActioned(EMPTY_STATE, act({ action: 'unban', expiresAt: null }), ctx())).toBe(EMPTY_STATE); });
});

describe('warnings', () => {
    const w = (over: Partial<MemberWarned> = {}): MemberWarned => ({
        serverId: S1, caseNumber: 57, reasonPublic: 'Invite links', expiresAt: NOW + 30 * 86_400_000, warnsOpen: 2,
        next: { remaining: 1, action: 'timeout', count: 3, withinDays: 30 }, ...over,
    });
    it('adds a private warn notice with the ladder heads-up', () => {
        const s = reduceWarned(EMPTY_STATE, w(), ctx());
        expect(s.timeline).toHaveLength(1);
        expect(s.timeline[0].warn).toEqual({ open: 2, nextRemaining: 1, nextAction: 'timeout', withinDays: 30, expiresAt: NOW + 30 * 86_400_000 });
    });
    it('a hidden ladder: no heads-up fields', () => {
        expect(reduceWarned(EMPTY_STATE, w({ next: null }), ctx()).timeline[0].warn).toMatchObject({ nextRemaining: null, nextAction: null });
    });
    it('"Got it" dismisses the card (the copy stays in Home)', () => {
        const s = reduceWarned(EMPTY_STATE, w(), ctx());
        expect(dismissTimeline(s, s.timeline[0].id).timeline).toHaveLength(0);
        expect(dismissTimeline(s, 'nope')).toBe(s);
    });
    it('keeps a bounded number of notices', () => {
        let s: MemberState = EMPTY_STATE;
        for (let i = 0; i < 40; i++) s = reduceWarned(s, w(), ctx('g', NOW + i));
        expect(s.timeline.length).toBeLessThanOrEqual(20);
    });
});

describe('restrictions from the API', () => {
    const r = { kind: 'timeout' as const, until: NOW + 1000, reasonPublic: null, caseNumber: null, appealable: false };
    it('setRestriction is a no-op when nothing changed (no re-render)', () => {
        const s = setRestriction(EMPTY_STATE, S1, r);
        expect(setRestriction(s, S1, { ...r })).toBe(s);
    });
    it('the server\'s own null clears an event-derived pause', () => {
        expect(setRestriction(setRestriction(EMPTY_STATE, S1, r), S1, null).restrictions[S1]).toBeNull();
    });
    it('bulk load touches only the servers named', () => {
        const s = setRestrictions(setRestriction(EMPTY_STATE, S2, r), [{ serverId: S1, restriction: r }]);
        expect(s.restrictions[S1]).toEqual(r);
        expect(s.restrictions[S2]).toEqual(r);
    });
});

describe('notices ("From your servers")', () => {
    const n = (id: string): ModNotice => ({ id, serverId: S1, serverName: 'g', kind: 'warn', reasonPublic: null, expiresAt: null, caseNumber: null, appealable: false, createdAt: NOW });
    it('load, mark seen (unread dot), acknowledge', () => {
        let s = setNotices(EMPTY_STATE, [n('a'), n('b')]);
        expect(s.noticesLoaded).toBe(true);
        expect(unreadCount(s)).toBe(2);
        s = markSeen(s, ['a']);
        expect(unreadCount(s)).toBe(1);
        expect(markSeen(s, ['a'])).toBe(s);
        s = removeNotice(s, 'a');
        expect(s.notices.map(x => x.id)).toEqual(['b']);
        expect(removeNotice(s, 'zzz')).toBe(s);
    });
});
