import { describe, expect, it } from 'vitest';
import { conditionWords, runSentence, runSourceName, type RunDetail, type RunNames, type RunRowWithDetail } from './runLogText';

const ROLE = '33333333-3333-4333-8333-333333333333';
const CHAN = '44444444-4444-4444-8444-444444444444';
const SAM = '00000000-0000-4000-8000-0000000000b1';

const names: RunNames = {
    role: id => (id === ROLE ? 'Verified' : null),
    channel: id => (id === CHAN ? 'general' : null),
    member: id => (id === SAM ? 'Sam' : null),
};
const row = (over: Partial<RunRowWithDetail>): RunRowWithDetail => ({
    id: 'r', automation_id: 'a', automation_name: 'Welcome', at: '2026-12-03T10:00:00Z', trigger_kind: 'member_joined', target_user_id: SAM, action: 'add_role', outcome: 'done', error_code: null, detail: null, ...over,
});

describe('a done row reads as what happened', () => {
    it('names the member and the role', () => {
        expect(runSentence(row({ detail: { role_id: ROLE } }), names)).toEqual({ text: 'Gave Sam the Verified role.', why: null });
        expect(runSentence(row({ action: 'remove_role', detail: { role_id: ROLE } }), names).text).toBe('Took the Verified role from Sam.');
    });
    it('names the channel', () => {
        expect(runSentence(row({ action: 'welcome_row', detail: { channel_id: CHAN } }), names).text).toBe('Posted in #general.');
        expect(runSentence(row({ action: 'lock_channel', detail: { channel_id: CHAN } }), names).text).toBe('Locked #general.');
        expect(runSentence(row({ action: 'slowmode', detail: { channel_id: CHAN, seconds: 30 } }), names).text).toBe('Set slowmode in #general to 30 seconds.');
    });
    it('never says "Tried to" for something that was done', () => {
        for (const action of ['add_role', 'remove_role', 'kick', 'ban', 'timeout', 'alert_mods', 'send_notice', 'welcome_row', 'lock_channel']) {
            expect(runSentence(row({ action, detail: { role_id: ROLE, channel_id: CHAN } }), names).text).not.toMatch(/tried/i);
        }
    });
    it('a name that is not known yet still reads sensibly', () => {
        expect(runSentence(row({ target_user_id: null, detail: { role_id: 'unknown' } }), names).text).toBe('Gave the member a role that no longer exists.');
    });
});

describe('a failed or skipped row says what was tried and why', () => {
    it('failed: what was tried, with the reason', () => {
        const r = runSentence(row({ outcome: 'failed', error_code: 'ROLE_NOT_FOUND', detail: { role_id: ROLE } }), names);
        expect(r.text).toBe('Could not give Sam the Verified role.');
        expect(r.why).toBe('The role no longer exists.');
    });
    it('failed with an unknown code still gives a plain reason', () => {
        expect(runSentence(row({ outcome: 'failed', error_code: 'HTTP_500', detail: { role_id: ROLE } }), names).why).toMatch(/did not finish/);
    });
    it('saved posts switched off: the welcome still went out live, and the row says so', () => {
        const r = runSentence(row({ action: 'welcome_row', outcome: 'skipped', error_code: 'POSTING_OFF', detail: { channel_id: CHAN } }), names);
        expect(r.text).toBe('Posted in #general for members online.');
        expect(r.why).toBe('This server does not keep messages like this, so members who were offline will not see it.');
    });
    it('skipped because they already had the role', () => {
        expect(runSentence(row({ outcome: 'skipped', error_code: 'ALREADY_HAS', detail: { role_id: ROLE } }), names).why).toBe('They already had it.');
    });
    it('a test run says "Would"', () => {
        expect(runSentence(row({ outcome: 'dry_run', detail: { role_id: ROLE } }), names).text).toBe('Would give Sam the Verified role.');
    });
});

describe('a row for a run a condition stopped', () => {
    const stopped = (detail: RunDetail) => runSentence(row({ action: 'condition', outcome: 'skipped', error_code: 'CONDITION', target_user_id: SAM, detail }), names).text;
    it('says which condition, in words', () => {
        expect(stopped({ cond: 'has_role', role_id: ROLE })).toBe('Did not run: the member does not have the Verified role.');
        expect(stopped({ cond: 'has_role', cond_not: true, role_id: ROLE })).toBe('Did not run: the member has the Verified role.');
        expect(stopped({ cond: 'account_age_min_days', days: 7 })).toBe('Did not run: the account is less than 7 days old.');
        expect(stopped({ cond: 'time_between', from: '22:00', to: '06:00', tz: 'UTC' })).toBe('Did not run: it was not between 22:00 and 06:00 (UTC).');
        expect(stopped({ cond: 'day_of_week', dow: '1,3', tz: 'UTC' })).toBe('Did not run: it was not on Mon, Wed.');
        expect(stopped({ cond: 'activity_at_least', metric: 'messages', at: 200 })).toBe('Did not run: the member does not have 200 messages yet.');
        expect(stopped({ cond: 'trigger_is', kinds: 'member_joined,rules_accepted' })).toBe('Did not run: this was not a member joining or a member accepting the rules.');
        expect(stopped({ cond: 'channel_is', channel_id: CHAN, count: 3 })).toBe('Did not run: it did not happen in #general or 2 others.');
    });
    it('a deleted role or channel is said so, not shown as an id', () => {
        expect(stopped({ cond: 'has_role', role_id: 'gone' })).toContain('a role that no longer exists');
        expect(conditionWords({ cond: 'channel_is', channel_id: 'gone', count: 1 }, names)).toBe('it did not happen in a deleted channel');
    });
    it('a row from before the detail column existed still reads', () => {
        expect(stopped({})).toBe('Did not run: a condition was not met.');
    });
    it('never prints a raw id', () => {
        expect(stopped({ cond: 'has_role', role_id: ROLE })).not.toContain(ROLE);
    });
});

describe('the re-test round: rows that used to read wrong', () => {
    it('a check-in skipped because things changed says so, and names what changed', () => {
        const r = runSentence(row({ action: 'send_notice', outcome: 'skipped', error_code: 'CONDITION_NO_LONGER_HOLDS', detail: { cond: 'lacks_role', role_id: ROLE } }), names);
        expect(r.text).toBe('Skipped: send Sam a notice.');
        expect(r.why).toBe('It was not needed any more: the member has the Verified role.');
        expect(r.why).not.toMatch(/did not finish/);
    });
    it('the same skip without a stored condition still reads as on purpose', () => {
        const r = runSentence(row({ action: 'send_notice', outcome: 'skipped', error_code: 'CONDITION_NO_LONGER_HOLDS', detail: null }), names);
        expect(r.why).toBe('It was not needed any more: by the time it was due, things had changed.');
    });
    it('a skip with a code this app has never seen gives no "did not finish" line', () => {
        expect(runSentence(row({ outcome: 'skipped', error_code: 'SOMETHING_NEW' }), names).why).toBeNull();
    });
    it('locking a channel that was already locked is a skip with a reason, not a failure', () => {
        const r = runSentence(row({ action: 'lock_channel', outcome: 'skipped', error_code: 'ALREADY_LOCKED', detail: { channel_id: CHAN } }), names);
        expect(r.text).toBe('Skipped: lock #general.');
        expect(r.why).toBe('The channel was already locked.');
    });
    it('rows no automation made are named after the feature, old rows included', () => {
        expect(runSourceName({ automation_id: null, automation_name: 'Welcome & roles', trigger_kind: 'member_joined', action: 'add_role' })).toBe('Welcome & roles');
        expect(runSourceName({ automation_id: null, automation_name: null, trigger_kind: 'member_joined', action: 'welcome_row' })).toBe('Welcome & roles');
        expect(runSourceName({ automation_id: null, automation_name: null, trigger_kind: 'voice_joined', action: 'remove_role' })).toBe('Role while in voice');
        expect(runSourceName({ automation_id: null, automation_name: null, trigger_kind: 'role_added', action: 'remove_role' })).toBe('Role for a set time');
    });
    it('a deleted automation keeps its old name', () => {
        expect(runSourceName({ automation_id: null, automation_name: 'Night lock', trigger_kind: 'schedule', action: 'lock_channel' })).toBe('Night lock (deleted)');
        expect(runSourceName({ automation_id: null, automation_name: null, trigger_kind: 'schedule', action: 'lock_channel' })).toBe('A deleted automation');
        expect(runSourceName({ automation_id: 'a', automation_name: 'Night lock', trigger_kind: 'schedule', action: 'lock_channel' })).toBe('Night lock');
    });
});
