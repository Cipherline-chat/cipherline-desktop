import { describe, expect, it } from 'vitest';
import { friendPauseView, joinView, reminderDelayMs } from './joinStates';

const NOW = new Date(2026, 10, 27, 15, 1).getTime();
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('joinView: every refusal the invite flow can meet', () => {
    it('BANNED (temporary): says until when and that the invite works afterwards', () => {
        const v = joinView({ code: 'BANNED', data: { banned_until: iso(NOW + 7 * DAY), appealable: false } }, 'Game night', NOW)!;
        expect(v.tone).toBe('closed');
        expect(v.title).toBe('You can’t join Game night');
        expect(v.body).toMatch(/banned from this server until .+ \(7 days\)\. This invite will work after that\./);
        expect(v.actions).toEqual(['close']);
    });
    it('BANNED (permanent): no date, offers to ask the moderators to look again', () => {
        const v = joinView({ code: 'BANNED', data: { banned_until: null } }, 'Game night', NOW)!;
        expect(v.body).toMatch(/If you think that’s a mistake/);
        expect(v.body).not.toMatch(/until/);
    });
    it('BANNED + appealable: an Appeal action, primary', () => {
        expect(joinView({ code: 'BANNED', data: { appealable: true, case_number: 9 } }, 'g', NOW)).toMatchObject({ actions: ['close', 'appeal'], caseNumber: 9 });
        // Without a case to name there is nothing to appeal: no button rather than a dead one.
        expect(joinView({ code: 'BANNED', data: { appealable: true } }, 'g', NOW)!.actions).toEqual(['close']);
    });
    it('JOIN_ACCOUNT_TOO_NEW: the qualify date, a reminder offered for exactly that moment', () => {
        const q = NOW + 6 * DAY + 18 * 3_600_000;
        const v = joinView({ code: 'JOIN_ACCOUNT_TOO_NEW', data: { qualifies_at: iso(q) } }, 'Game night', NOW)!;
        expect(v.title).toBe('Your account is a little too new for Game night');
        expect(v.body).toMatch(/Yours will qualify on /);
        expect(v.actions).toEqual(['close', 'remind']);
        expect(v.remindAt).toBe(q);
    });
    it('JOIN_ACCOUNT_TOO_NEW without a date: generic, no reminder, never an invented date', () => {
        const v = joinView({ code: 'JOIN_ACCOUNT_TOO_NEW', data: {} }, 'g', NOW)!;
        expect(v.actions).toEqual(['close']);
        expect(v.body).not.toMatch(/qualify on/);
    });
    it('JOIN_RECENTLY_DECLINED: the calm "didn’t accept" (never red), the API’s retry time, a reminder for exactly then', () => {
        const retry = NOW + 21 * 3_600_000;
        const v = joinView({ code: 'JOIN_RECENTLY_DECLINED', data: { retry_at: iso(retry), server_name: 'Game night' } }, 'Game night', NOW)!;
        expect(v.tone).toBe('closed');
        expect(v.icon).toBe('door');
        expect(v.title).toBe('Game night didn’t accept your request this time');
        expect(v.body).toMatch(/^Servers decide who joins, and they don’t share why\. .+ You can ask again with an invite after .+\.$/);
        expect(v.actions).toEqual(['close', 'remind']);
        expect(v.remindAt).toBe(retry);
    });
    it('JOIN_RECENTLY_DECLINED without retry_at: the 24-hour rule, no reminder, never an invented time', () => {
        const v = joinView({ code: 'JOIN_RECENTLY_DECLINED', data: {} }, 'g', NOW)!;
        expect(v.body).toMatch(/24 hours after it was turned down\.$/);
        expect(v.actions).toEqual(['close']);
        expect(v.remindAt).toBeUndefined();
    });
    it('JOIN_EMAIL_UNVERIFIED: Info tone and a retry after verifying', () => {
        const v = joinView({ code: 'JOIN_EMAIL_UNVERIFIED' }, 'Game night', NOW)!;
        expect(v.tone).toBe('info');
        expect(v.actions).toEqual(['close', 'retry']);
    });
    it('JOIN_CHECK_FAILED: closed, no retry (nothing the person can change), never says which check', () => {
        const v = joinView({ code: 'JOIN_CHECK_FAILED', data: { failed: ['account_age', 'email'] } }, 'Game night', NOW)!;
        expect(v.tone).toBe('closed');
        expect(v.actions).toEqual(['close']);
        expect(v.body).toMatch(/keep the details private/);
        expect(JSON.stringify(v)).not.toMatch(/account_age|verified email|email/i);
    });
    it('JOIN_PAUSED: a Wait state with "remind me in an hour"', () => {
        const v = joinView({ code: 'JOIN_PAUSED' }, 'Game night', NOW)!;
        expect(v.tone).toBe('wait');
        expect(v.actions).toEqual(['close', 'remind']);
        expect(v.remindAt).toBe(NOW + 3_600_000);
    });
    it('JOIN_QUEUE_FULL: the waiting room is full, Close only', () => {
        expect(joinView({ code: 'JOIN_QUEUE_FULL' }, 'Game night', NOW)).toMatchObject({ title: 'Game night’s waiting room is full', actions: ['close'] });
    });
    it('invite creation: paused (with an end when sent) and moderators-only', () => {
        const p = joinView({ code: 'INVITES_PAUSED', data: { until: iso(NOW + 29 * 60_000) } }, 'Game night', NOW)!;
        expect(p.title).toBe('Invites are paused for now');
        expect(p.body).toMatch(/at the latest/);
        expect(joinView({ code: 'INVITES_PAUSED' }, 'g', NOW)!.body).not.toMatch(/at the latest/);
        expect(joinView({ code: 'INVITES_MODS_ONLY' }, 'g', NOW)!.title).toBe('Only moderators can invite people here');
    });
    it('an unknown or missing code is null: the caller keeps the API\'s own sentence', () => {
        expect(joinView({ code: 'SOMETHING_NEW' }, 'g', NOW)).toBeNull();
        expect(joinView({ code: null }, 'g', NOW)).toBeNull();
    });
    it('no state uses the Flash/red tone', () => {
        for (const code of ['BANNED', 'JOIN_ACCOUNT_TOO_NEW', 'JOIN_EMAIL_UNVERIFIED', 'JOIN_CHECK_FAILED', 'JOIN_PAUSED', 'JOIN_QUEUE_FULL', 'INVITES_PAUSED', 'INVITES_MODS_ONLY']) {
            expect(['wait', 'info', 'closed']).toContain(joinView({ code }, 'g', NOW)!.tone);
        }
    });
});

describe('reminderDelayMs', () => {
    it('waits until the moment, clamped to between 1 s and 14 days', () => {
        expect(reminderDelayMs(NOW + 3_600_000, NOW)).toBe(3_600_000);
        expect(reminderDelayMs(NOW - 5, NOW)).toBe(1000);
        expect(reminderDelayMs(NOW + 60 * DAY, NOW)).toBe(14 * DAY);
        expect(reminderDelayMs(undefined, NOW)).toBe(3_600_000);
    });
});

describe('friendPauseView', () => {
    it('newcomer wait with a date: the date, the rule, and that THEIR requests still come through', () => {
        const v = friendPauseView({ reason: 'newcomer', available_at: iso(NOW + 2 * DAY), min_days: 3, server_name: 'Game night' }, 'Kenji', NOW);
        expect(v.title).toMatch(/^You can send Kenji a request on /);
        expect(v.body).toBe('New members of Game night wait 3 days before sending friend requests there. Requests Kenji sends you still come through.');
        expect(v.disabledUntil).toBe(NOW + 2 * DAY);
    });
    it('lockdown: paused during its lockdown, try again after the end', () => {
        const v = friendPauseView({ reason: 'lockdown', server_name: 'Game night', available_at: iso(NOW + 29 * 60_000) }, 'Kenji', NOW);
        expect(v.title).toBe('Friend requests between Game night members are paused during its lockdown.');
        expect(v.body).toMatch(/^Try again after /);
    });
    it('today\'s API sends no date: a generic sentence and NO invented date', () => {
        const v = friendPauseView(undefined, 'Kenji', NOW);
        expect(v.disabledUntil).toBeNull();
        expect(v.title).toMatch(/can’t send Kenji a request just yet/);
        expect(v.body).toMatch(/Requests Kenji sends you still come through/);
    });
});
