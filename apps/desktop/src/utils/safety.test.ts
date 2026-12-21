import { describe, it, expect, vi } from 'vitest';
import {
    PROTECTION_LEVELS, LEVEL_COPY, LOCKDOWN_DURATIONS, SERVER_KINDS, STARTER_RULES, RULES_MAX, RULE_TITLE_MAX,
    levelLabel, ageLabel, accountAgeLabel, ACCOUNT_AGE_OPTIONS, joinSummary, changedFromPreset, buildLockdownBody, buildSetupBody, cleanRules,
    acceptWithGates, parseLockdown, parseSafetyAlert, parseJoinDecision, alertText, lockdownEnds,
    type SafetySettings,
} from './safety';

const S = (over: Partial<SafetySettings['join']> = {}): SafetySettings => ({
    join: { min_account_age_hours: 24, require_verified_email: true, pow_difficulty: 0, approval: 'lockdown_only', ...over },
    raid: { mode: 'lockdown', joins_per_minute: 15, lockdown_minutes: 30 },
    antinuke: { mode: 'freeze', budgets: { channel_delete: 3, role_delete: 3, kick: 10, ban: 10, purge: 5, permission_grant: 2 } },
    invites: 'as_set', dm: { friend_request_min_days: 0, pause_in_lockdown: true },
    lockdown: { join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 },
});
const U = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';

describe('copy', () => {
    it('every level has plain-language copy (no jargon an owner cannot read)', () => {
        for (const l of PROTECTION_LEVELS) {
            const c = LEVEL_COPY[l];
            expect(c.label).toBe(l[0].toUpperCase() + l.slice(1));
            expect(c.tagline.length).toBeGreaterThan(10);
            expect(c.bullets.length).toBeGreaterThan(0);
            for (const text of [c.tagline, ...c.bullets]) expect(text).not.toMatch(/\bpow\b|proof[- ]of[- ]work|jsonb|redis|antinuke|sliding window|verified email/i);
        }
    });
    it('the picker has exactly the four resting levels; Lockdown is its own action', () => {
        expect([...PROTECTION_LEVELS]).toEqual(['off', 'relaxed', 'balanced', 'strict']);
        expect(Object.keys(LEVEL_COPY)).toEqual(['off', 'relaxed', 'balanced', 'strict']);
    });
    it('the wizard kinds suggest Relaxed / Balanced / Strict (plan 2.2 step 1)', () => {
        expect(SERVER_KINDS.map(k => [k.id, k.level])).toEqual([['friends', 'relaxed'], ['community', 'balanced'], ['public', 'strict']]);
        expect(STARTER_RULES.length).toBeGreaterThanOrEqual(6);
    });
    it('levelLabel shows "Custom (based on X)" once anything was changed', () => {
        expect(levelLabel('balanced', false)).toBe('Balanced');
        expect(levelLabel('balanced', true)).toBe('Custom (based on Balanced)');
    });
    it('ageLabel / joinSummary', () => {
        expect([0, 1, 12, 24, 72, 168, 336, 36].map(ageLabel)).toEqual(['No minimum', '1 hour', '12 hours', '1 day', '3 days', '1 week', '2 weeks', '36 hours']);
        expect(joinSummary(S())).toBe('accounts must be at least 1 day old');
        // The retired email flag never shows up, even when an old API still sends it as true.
        expect(joinSummary(S({ require_verified_email: true }))).not.toMatch(/email/);
        expect(joinSummary(S({ min_account_age_hours: 0, require_verified_email: false }))).toBe('anyone with a link can join');
        expect(joinSummary(S({ approval: 'always' }))).toBe('every new member waits for approval');
        expect(joinSummary(S({ pow_difficulty: 14, approval: 'failing_gate' }))).toContain('a quick puzzle is required');
    });
    it('changedFromPreset compares one dotted path', () => {
        expect(changedFromPreset(S(), S(), 'join.approval')).toBe(false);
        expect(changedFromPreset(S({ approval: 'always' }), S(), 'join.approval')).toBe(true);
        expect(changedFromPreset(S(), S(), 'antinuke.budgets.kick')).toBe(false);
    });
});

describe('request builders', () => {
    it('lockdown body: duration ids map to minutes, "Until I end it" is null, slowmode off is 0', () => {
        expect(LOCKDOWN_DURATIONS.map(d => d.minutes)).toEqual([30, 60, 360, null]);
        expect(buildLockdownBody({ durationId: '30', joinMode: 'queue', quarantine: true, slowmode: true, slowmodeSeconds: 30 }))
            .toEqual({ duration_minutes: 30, join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 });
        expect(buildLockdownBody({ durationId: 'open', joinMode: 'pause', quarantine: false, slowmode: false, slowmodeSeconds: 30 }))
            .toEqual({ duration_minutes: null, join_mode: 'pause', quarantine_recent: false, slowmode_seconds: 0 });
        expect(buildLockdownBody({ durationId: 'nonsense', joinMode: 'queue', quarantine: true, slowmode: true, slowmodeSeconds: 30 }).duration_minutes).toBe(60);
    });
    it('account age always reads as an age with a unit: "At least 3 days old", never a bare "3 days"', () => {
        expect([0, 1, 24, 72, 168].map(accountAgeLabel)).toEqual(['Any age', 'At least 1 hour old', 'At least 1 day old', 'At least 3 days old', 'At least 1 week old']);
        for (const o of ACCOUNT_AGE_OPTIONS) expect(o.label).toMatch(/^(Any age|At least .+ old)$/);
    });
    it('setup body omits every unanswered question (so the level default applies) and never sends the retired email flag', () => {
        expect(buildSetupBody({ kind: null, level: null, requireApproval: null, minAgeHours: null, rules: [] })).toEqual({});
        expect(buildSetupBody({ kind: 'public', level: 'strict', requireApproval: true, minAgeHours: 168, rules: [{ title: '  Be kind ' }, { title: ' ' }] }))
            .toEqual({ server_kind: 'public', level: 'strict', require_approval: true, min_account_age_hours: 168, rules: [{ title: 'Be kind' }] });
    });
    it('cleanRules trims, caps lengths and count, drops blanks', () => {
        const many = Array.from({ length: 40 }, (_, i) => ({ title: `r${i}` }));
        expect(cleanRules(many)).toHaveLength(RULES_MAX);
        expect(cleanRules([{ title: 'x'.repeat(500), detail: 'y'.repeat(500) }])[0].title).toHaveLength(RULE_TITLE_MAX);
        expect(cleanRules([{ title: 'a', detail: '   ' }])).toEqual([{ title: 'a' }]);
    });
});

const axiosErr = (status: number, data: Record<string, unknown>) => Object.assign(new Error('x'), { response: { status, data } });

describe('acceptWithGates', () => {
    it('a plain join resolves immediately and posts an empty body once', async () => {
        const post = vi.fn(async () => ({ data: { server_id: U } }));
        expect(await acceptWithGates(post)).toEqual({ kind: 'joined', data: { server_id: U } });
        expect(post).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith({});
    });

    it('a queued join is an OUTCOME (waiting screen), not an error', async () => {
        const post = vi.fn(async () => { throw axiosErr(403, { code: 'JOIN_PENDING_APPROVAL', request_id: 'req-1', server_id: U, server_name: 'Cool Club', message: 'sent' }); });
        expect(await acceptWithGates(post)).toEqual({ kind: 'pending', requestId: 'req-1', serverId: U, serverName: 'Cool Club' });
    });

    it('a puzzle is solved and the join retried ONCE with the solution', async () => {
        const post = vi.fn()
            .mockRejectedValueOnce(axiosErr(403, { code: 'JOIN_POW_REQUIRED', challenge_token: 'tok', difficulty: 14, message: 'puzzle' }))
            .mockResolvedValueOnce({ data: { server_id: U } });
        const solve = vi.fn(async () => '12345');
        expect(await acceptWithGates(post, solve)).toEqual({ kind: 'joined', data: { server_id: U } });
        expect(solve).toHaveBeenCalledWith('tok', 14);
        expect(post).toHaveBeenNthCalledWith(2, { challenge_token: 'tok', pow_solution: '12345' });
    });

    it('never loops: a second puzzle demand after a solution is an error', async () => {
        const demand = axiosErr(403, { code: 'JOIN_POW_REQUIRED', challenge_token: 'tok', difficulty: 14, message: 'puzzle' });
        const post = vi.fn().mockRejectedValue(demand);
        const out = await acceptWithGates(post, async () => '1');
        expect(out).toMatchObject({ kind: 'error', code: 'JOIN_POW_REQUIRED' });
        expect(post).toHaveBeenCalledTimes(2);
    });

    it('no solver (website / phone shell) or a solver that fails is a clear error, never a hang', async () => {
        const demand = () => vi.fn().mockRejectedValue(axiosErr(403, { code: 'JOIN_POW_REQUIRED', challenge_token: 't', difficulty: 14 }));
        expect(await acceptWithGates(demand())).toMatchObject({ kind: 'error', code: 'JOIN_POW_REQUIRED' });
        expect(await acceptWithGates(demand(), async () => null)).toMatchObject({ kind: 'error', message: expect.stringMatching(/solve/i) });
        expect(await acceptWithGates(demand(), async () => { throw new Error('boom'); })).toMatchObject({ kind: 'error' });
    });

    it('every other refusal shows the server\'s plain sentence as-is', async () => {
        const post = vi.fn(async () => { throw axiosErr(403, { code: 'JOIN_ACCOUNT_TOO_NEW', message: 'This server requires older accounts. Yours will qualify on 2026-12-04.' }); });
        expect(await acceptWithGates(post)).toMatchObject({ kind: 'error', code: 'JOIN_ACCOUNT_TOO_NEW', message: 'This server requires older accounts. Yours will qualify on 2026-12-04.' });
        const plain = vi.fn(async () => { throw new Error('network'); });
        expect(await acceptWithGates(plain)).toMatchObject({ kind: 'error', message: 'Failed to join' });
    });
});

describe('gateway event parsers never trust the wire', () => {
    it('lockdown', () => {
        expect(parseLockdown({ server_id: U, active: true, until: '2026-11-28T12:00:00.000Z' })).toEqual({ server_id: U, active: true, until: '2026-11-28T12:00:00.000Z', staff_only: false, slowmode_seconds: 0 });
        expect(parseLockdown({ server_id: U, active: false, until: null })).toEqual({ server_id: U, active: false, until: null, staff_only: false, slowmode_seconds: 0 });
        // The join side's extras (2026-12-01): what lets the message box say "Only staff can chat" before a send is refused.
        expect(parseLockdown({ server_id: U, active: true, until: null, scope: { joins: true, chat: false }, staff_only: true, slowmode_seconds: 30.7 }))
            .toEqual({ server_id: U, active: true, until: null, scope: { joins: true, chat: false }, staff_only: true, slowmode_seconds: 30 });
        // An END never carries them, whatever the payload says.
        expect(parseLockdown({ server_id: U, active: false, until: null, staff_only: true, slowmode_seconds: 30 })).toMatchObject({ staff_only: false, slowmode_seconds: 0 });
        expect(parseLockdown({ server_id: U, active: true, until: 'garbage' })?.until).toBeNull();
        for (const bad of [null, 'x', {}, { server_id: 'nope', active: true }, { server_id: U, active: 'yes' }]) expect(parseLockdown(bad)).toBeNull();
    });
    it('safety alert / join decision', () => {
        expect(parseSafetyAlert({ server_id: U, kind: 'raid_detected', auto: true })).toEqual({ server_id: U, kind: 'raid_detected', auto: true });
        expect(parseSafetyAlert({ server_id: U })).toBeNull();
        expect(parseJoinDecision({ server_id: U, request_id: 'r', decision: 'approved' })).toEqual({ server_id: U, request_id: 'r', decision: 'approved' });
        expect(parseJoinDecision({ server_id: U, request_id: 'r', decision: 'maybe' })).toBeNull();
    });
    it('alert text names the server when known', () => {
        expect(alertText({ server_id: U, kind: 'raid_detected' }, 'Cool Club')).toBe('Lots of people are joining Cool Club at once.');
        expect(alertText({ server_id: U, kind: 'lockdown_started', auto: true })).toBe('Raid protection started a lockdown.');
        expect(alertText({ server_id: U, kind: 'join_request' })).toMatch(/waiting for approval/);
        expect(alertText({ server_id: U, kind: 'unknown' })).toBe('Safety alert.');
    });
    it('lockdownEnds', () => {
        const now = Date.parse('2026-11-28T12:00:00Z');
        expect(lockdownEnds(null, now)).toBe('until a moderator ends it');
        expect(lockdownEnds('2026-11-28T11:00:00Z', now)).toBe('ending now');
        expect(lockdownEnds('2026-11-28T12:24:30Z', now)).toBe('for about 25 more minutes');
        expect(lockdownEnds('2026-11-28T12:01:00Z', now)).toBe('for about 1 more minute');
        expect(lockdownEnds('2026-11-28T18:00:00Z', now)).toBe('for about 6 more hours');
    });
});
