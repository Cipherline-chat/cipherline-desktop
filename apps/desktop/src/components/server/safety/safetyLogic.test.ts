import { describe, it, expect } from 'vitest';
import { Permissions } from '@cipherline/shared';
import type { SafetySettings, SafetyView } from '../../../utils/safety';
import {
    DEFAULT_HONEYPOT, DEFAULT_JOIN_CHECKS, MODERATOR_ROLE_BITS, FORBIDDEN_ROLE_BITS, WIZARD_STEPS,
    attentionRows, buildHoneypotPut, buildJoinChecksPut, buildModLogChannelBody, buildModLogPut, buildModeratorRoleBody, moderatorRolePosition, canAdvance, changedCount,
    checklistHiddenKey, checklistItems, checklistProgress, checklistVisible, cleanNamePatterns, getPath, honeypotSentence, hoursPhrase, joinCheckSentences,
    joinChecksActive, ladderNoteLines, levelCards, levelChangeNeedsConfirm, levelHeading, modConfigOf, moduleStatuses, nestPath, pausedCause, stepIndex,
} from './safetyLogic';

const settings = (over: Partial<SafetySettings> = {}): SafetySettings => ({
    join: { min_account_age_hours: 24, require_verified_email: true, pow_difficulty: 0, approval: 'lockdown_only' },
    raid: { mode: 'lockdown', joins_per_minute: 15, lockdown_minutes: 30 },
    antinuke: { mode: 'freeze', budgets: { channel_delete: 3, role_delete: 3, kick: 10, ban: 10, purge: 5, permission_grant: 2 } },
    invites: 'as_set', dm: { friend_request_min_days: 0, pause_in_lockdown: true },
    lockdown: { join_mode: 'queue', quarantine_recent: true, slowmode_seconds: 30 },
    ...over,
});
const view = (over: Partial<SafetyView> = {}): SafetyView => ({
    pending_migration: false, configured: true, level: 'balanced', custom: false, overrides: {}, settings: settings(),
    presets: { off: settings(), relaxed: settings(), balanced: settings(), strict: settings(), lockdown: settings() },
    limits: {}, server_kind: null, rules: [], wizard_completed: true, owner_user_id: 'o', trusted_admins: [],
    lockdown: { active: false, until: null, auto: false, started_by: null, started_at: null, opts: {} },
    raid: { joins_last_minute: 1, threshold: 15, member_count: 40 }, pending_join_requests: 0, ...over,
});

describe('modConfigOf', () => {
    it('defaults every missing piece so screens never branch on undefined', () => {
        const m = modConfigOf(view());
        expect(m.join_checks).toEqual(DEFAULT_JOIN_CHECKS);
        expect(m.honeypot).toEqual(DEFAULT_HONEYPOT);
        expect(m.logs.mod_log_channel_id).toBeNull();
        expect(modConfigOf(null).honeypot.action).toBe('quarantine');
    });
    it('merges what the API sent over the defaults, one level deep', () => {
        const m = modConfigOf(view({ mod: { pending_migration: false, warnings: [], config: { honeypot: { channel_id: 'c1', action: 'ban', duration_s: 60, cleanup_window_s: 0 }, join_checks: { ...DEFAULT_JOIN_CHECKS, created_within_hours: 48 } } } }));
        expect(m.honeypot.channel_id).toBe('c1');
        expect(m.join_checks.created_within_hours).toBe(48);
        expect(m.join_checks.generated_name).toEqual({ enabled: false, checks: [] });
    });
});

describe('checklist (derived from real data, never a local flag)', () => {
    it('a fresh server has everything left except what the defaults already satisfy', () => {
        const fresh = view({ wizard_completed: false, configured: false, rules: [], settings: settings({ join: { min_account_age_hours: 0, require_verified_email: false, pow_difficulty: 0, approval: 'off' } }) });
        const items = checklistItems(fresh);
        expect(items).toHaveLength(6);
        expect(items.filter(i => i.done)).toHaveLength(0);
        expect(checklistProgress(items)).toEqual({ done: 0, total: 6, pct: 0 });
    });
    it('each item flips on its own real signal', () => {
        const done = (v: SafetyView, id: string) => checklistItems(v).find(i => i.id === id)!.done;
        expect(done(view({ rules: [{ title: 'Be kind' }] }), 'rules')).toBe(true);
        expect(done(view({ rules: [] }), 'rules')).toBe(false);
        expect(done(view({ wizard_completed: true }), 'setup')).toBe(true);
        expect(done(view({ configured: false }), 'level')).toBe(false);
        const trap = view({ mod: { pending_migration: false, warnings: [], config: { honeypot: { ...DEFAULT_HONEYPOT, channel_id: 'c9' } } } });
        expect(done(trap, 'trap')).toBe(true);
        const log = view({ mod: { pending_migration: false, warnings: [], config: { logs: { mod_log_channel_id: 'c8', categories: { moderation: true, invites: false, safety: true }, include_automated: true } } } });
        expect(done(log, 'modlog')).toBe(true);
        expect(done(view({ settings: settings({ join: { min_account_age_hours: 0, require_verified_email: false, pow_difficulty: 0, approval: 'off' } }) }), 'join')).toBe(false);
    });
    it('visible until everything is done or it was hidden', () => {
        const items = checklistItems(view({ rules: [] }));
        expect(checklistVisible(items, false)).toBe(true);
        expect(checklistVisible(items, true)).toBe(false);
        expect(checklistVisible(items.map(i => ({ ...i, done: true })), false)).toBe(false);
    });
    it('the hide key is per account and per server, and matches the backup registry prefix', () => {
        expect(checklistHiddenKey('u1', 's1')).toBe('cipherline_safety_checklist_hidden_u1_s1');
    });
    it('the mod-log item deep-links into the wizard step', () => {
        expect(checklistItems(view()).find(i => i.id === 'modlog')!.go).toEqual({ kind: 'wizard', step: 'modlog' });
    });
});

describe('attentionRows', () => {
    const opts = { canOpenInbox: true, fullAccess: true };
    it('nothing to show is an empty list', () => { expect(attentionRows({}, [], opts)).toEqual([]); expect(attentionRows(null, [], opts)).toEqual([]); });
    it('waiting joiners and reports send you to the Mod inbox, in plural-correct words', () => {
        const rows = attentionRows({ pending_join_requests: 3, open_reports: 1 }, [], opts);
        expect(rows.map(r => r.title)).toEqual(['3 people are waiting to join', '1 report to look at']);
        expect(rows.every(r => r.go?.kind === 'inbox' && r.fix === 'Review')).toBe(true);
        expect(attentionRows({ pending_join_requests: 1 }, [], opts)[0].title).toBe('1 person is waiting to join');
    });
    it('without an inbox opener the row stays but has no fix button', () => {
        const [r] = attentionRows({ pending_join_requests: 2 }, [], { canOpenInbox: false, fullAccess: true });
        expect(r.fix).toBeNull(); expect(r.go).toBeNull();
    });
    it('an active lockdown offers End lockdown', () => {
        const [r] = attentionRows({ lockdown_active: true }, [], opts);
        expect(r.go).toEqual({ kind: 'endLockdown' });
    });
    it('paused automations name the automation and explain in plain words, with one fix', () => {
        const [r] = attentionRows({ paused_automations: [{ id: 'a', name: 'Auto-role regulars', paused_reason: 'ROLE_ABOVE_EDITOR' }] }, [], opts);
        expect(r.title).toBe('“Auto-role regulars” is paused');
        expect(r.cause).toMatch(/ranks above the person who set it up/);
        expect(r.go).toEqual({ kind: 'tab', tab: 'automations' });
        expect(pausedCause('SOMETHING_NEW')).toBe('It paused itself. Open it to see why.');
        expect(pausedCause(undefined)).not.toMatch(/undefined/);
    });
    it('mod-log warnings become rows with a fix that opens the wizard step; unknown warnings never leak raw codes', () => {
        const rows = attentionRows({}, ['MOD_LOG_CHANNEL_VISIBLE_TO_ALL', 'SOMETHING_ELSE'], opts);
        expect(rows).toHaveLength(1);
        expect(rows[0].go).toEqual({ kind: 'wizard', step: 'modlog' });
    });
    it('a moderator without Manage Server only sees the rows they can act on from here', () => {
        const rows = attentionRows({ pending_join_requests: 2, lockdown_active: true, paused_automations: [{ name: 'x' }], runner_error_streaks: [{ name: 'y', failures: 4 }], schedules_running_low: [{}] }, ['MOD_LOG_CHANNEL_MISSING'], { canOpenInbox: true, fullAccess: false });
        expect(rows.map(r => r.id)).toEqual(['joins', 'lockdown']);
    });
    it('failures and low schedules are listed for managers', () => {
        const rows = attentionRows({ runner_error_streaks: [{ id: 'z', name: 'Welcome', failures: 5 }], schedules_running_low: [{}, {}] }, [], opts);
        expect(rows[0].cause).toBe('It failed 5 times in the last hour.');
        expect(rows[1].title).toBe('2 repeating messages are running low');
    });
});

describe('level cards', () => {
    it('four cards in order; only Balanced is recommended', () => {
        const c = levelCards();
        expect(c.map(x => x.level)).toEqual(['off', 'relaxed', 'balanced', 'strict']);
        expect(c.filter(x => x.recommended).map(x => x.level)).toEqual(['balanced']);
        expect(c.every(x => x.blurb.length > 10)).toBe(true);
    });
    it('Custom (based on Balanced) once any knob differs', () => {
        expect(levelHeading('balanced', false)).toBe('Balanced');
        expect(levelHeading('balanced', true)).toBe('Custom (based on Balanced)');
    });
    it('Off always confirms; a customised server confirms any change; a plain change does not', () => {
        expect(levelChangeNeedsConfirm('off', false)).toBe(true);
        expect(levelChangeNeedsConfirm('strict', true)).toBe(true);
        expect(levelChangeNeedsConfirm('strict', false)).toBe(false);
    });
    it('counts the knobs that differ from the level', () => {
        const base = settings();
        expect(changedCount(base, base)).toBe(0);
        const changed = settings({ invites: 'mods_only', dm: { friend_request_min_days: 3, pause_in_lockdown: true } });
        expect(changedCount(changed, base)).toBe(2);
        expect(changedCount(base, undefined)).toBe(0);
    });
});

describe('module statuses', () => {
    it('summarise each protection in plain words', () => {
        const m = Object.fromEntries(moduleStatuses(view()).map(x => [x.id, x]));
        expect(m.join.tone).toBe('on');
        expect(m.join.summary).toMatch(/at least 1 day old/);
        expect(m.join.summary).not.toMatch(/email/);
        expect(m.spam.summary).toMatch(/lock the server down for 30 minutes/);
        expect(m.rogue.statusLabel).toBe('Stops them');
        expect(m.dm.summary).toMatch(/lockdown/);
    });
    it('Off states read as Off, and extra join checks are counted', () => {
        const v = view({
            settings: settings({ join: { min_account_age_hours: 0, require_verified_email: false, pow_difficulty: 0, approval: 'off' }, raid: { mode: 'off', joins_per_minute: 15, lockdown_minutes: 30 }, antinuke: { mode: 'alert', budgets: settings().antinuke.budgets }, dm: { friend_request_min_days: 0, pause_in_lockdown: false } }),
        });
        const m = Object.fromEntries(moduleStatuses(v).map(x => [x.id, x]));
        expect(m.join.tone).toBe('off'); expect(m.spam.tone).toBe('off'); expect(m.rogue.statusLabel).toBe('Alert only'); expect(m.dm.tone).toBe('off');
        const v2 = view({ mod: { pending_migration: false, warnings: [], config: { join_checks: { ...DEFAULT_JOIN_CHECKS, created_within_hours: 48, on_hit: 'queue' } } } });
        expect(moduleStatuses(v2).find(x => x.id === 'join')!.summary).toMatch(/Plus 1 extra check: those people are held for a moderator/);
    });
});

describe('join checks sentences and builders', () => {
    it('no checks, no sentences', () => { expect(joinCheckSentences(DEFAULT_JOIN_CHECKS)).toEqual([]); expect(joinChecksActive(DEFAULT_JOIN_CHECKS)).toBe(false); });
    it('one plain sentence per active check', () => {
        const s = joinCheckSentences({
            created_within_hours: 48, created_between: { from: '2026-11-01T00:00:00.000Z', to: '2026-11-05T00:00:00.000Z' },
            name_patterns: ['a*', 'b'], generated_name: { enabled: true, checks: ['trailing_digits', 'hex_run'] }, on_hit: 'queue',
        });
        expect(s[0]).toBe('account made in the last 2 days');
        expect(s[1]).toMatch(/^account made between .* and /);
        expect(s[2]).toBe('name looks auto-generated (Digits at the end, Long hex run)');
        expect(s[3]).toBe('name matches 2 patterns');
    });
    it('hours read as days when they divide evenly', () => { expect(hoursPhrase(24)).toBe('1 day'); expect(hoursPhrase(36)).toBe('36 hours'); expect(hoursPhrase(1)).toBe('1 hour'); });
    it('generated-name checks only count when enabled and non-empty', () => {
        expect(joinChecksActive({ ...DEFAULT_JOIN_CHECKS, generated_name: { enabled: true, checks: [] } })).toBe(false);
        expect(joinChecksActive({ ...DEFAULT_JOIN_CHECKS, generated_name: { enabled: true, checks: ['hex_run'] } })).toBe(true);
    });
    it('name patterns: trimmed, de-duplicated, wildcard-only and over-long ones refused with a reason', () => {
        expect(cleanNamePatterns([' Spam* ', 'spam*', '', 'x']).patterns).toEqual(['Spam*', 'x']);
        expect(cleanNamePatterns(['***', '??']).error).toMatch(/real character/);
        expect(cleanNamePatterns(['a'.repeat(65)]).error).toMatch(/64/);
        expect(cleanNamePatterns(Array.from({ length: 101 }, (_, i) => `n${i}`)).patterns).toHaveLength(100);
    });
    it('the PUT body clamps hours, cleans patterns and sends sub-objects whole', () => {
        const b = buildJoinChecksPut(DEFAULT_JOIN_CHECKS, { created_within_hours: 99999, name_patterns: [' a ', 'a'], generated_name: { enabled: true, checks: ['hex_run', 'hex_run'] } });
        expect(b).toEqual({ mod: { join_checks: { created_within_hours: 2160, name_patterns: ['a'], generated_name: { enabled: true, checks: ['hex_run'] } } } });
        expect(buildJoinChecksPut(DEFAULT_JOIN_CHECKS, { created_within_hours: -5 }).mod.join_checks.created_within_hours).toBe(0);
        expect(buildJoinChecksPut(DEFAULT_JOIN_CHECKS, { on_hit: 'queue' })).toEqual({ mod: { join_checks: { on_hit: 'queue' } } });
    });
});

describe('trap channel builders', () => {
    it('clamps the time-out length to the API range', () => {
        expect(buildHoneypotPut({ duration_s: 5 }).mod.honeypot.duration_s).toBe(60);
        expect(buildHoneypotPut({ duration_s: 99_999_999 }).mod.honeypot.duration_s).toBe(2_419_200);
        expect(buildHoneypotPut({ channel_id: 'c', action: 'ban' })).toEqual({ mod: { honeypot: { channel_id: 'c', action: 'ban' } } });
    });
    it('reads as a sentence', () => {
        expect(honeypotSentence(DEFAULT_HONEYPOT, null)).toBe('No trap channel yet.');
        expect(honeypotSentence({ channel_id: 'c', action: 'ban', duration_s: 60, cleanup_window_s: 3600 }, 'do-not-post')).toBe('When anyone posts in #do-not-post: ban them and delete their messages from the last hour.');
        expect(honeypotSentence({ channel_id: 'c', action: 'kick', duration_s: 60, cleanup_window_s: 0 }, 'x')).toBe('When anyone posts in #x: kick them.');
    });
    it('the mod-log PUT only touches the channel id', () => { expect(buildModLogPut('c1')).toEqual({ mod: { logs: { mod_log_channel_id: 'c1' } } }); expect(buildModLogPut(null).mod.logs.mod_log_channel_id).toBeNull(); });
});

describe('wizard additions', () => {
    it('has the two new steps in order, before the summary', () => {
        expect(WIZARD_STEPS.map(s => s.id)).toEqual(['kind', 'join', 'rules', 'mods', 'modlog', 'done']);
        expect(stepIndex('modlog')).toBe(4);
    });
    it('"I already have one" cannot advance until a role is picked', () => {
        expect(canAdvance('mods', { mods: 'existing', existingRoleId: null, modlog: null })).toBe(false);
        expect(canAdvance('mods', { mods: 'existing', existingRoleId: 'r', modlog: null })).toBe(true);
        expect(canAdvance('mods', { mods: 'none', existingRoleId: null, modlog: null })).toBe(true);
        expect(canAdvance('kind', { mods: null, existingRoleId: null, modlog: null })).toBe(true);
    });
    it('the Moderator role never carries administrator-level permissions', () => {
        expect(MODERATOR_ROLE_BITS & FORBIDDEN_ROLE_BITS).toBe(0n);
        const b = buildModeratorRoleBody();
        const bits = BigInt(b.permissions);
        expect(bits & Permissions.ADMINISTRATOR).toBe(0n);
        expect(bits & Permissions.MANAGE_SERVER).toBe(0n);
        expect(bits & Permissions.KICK_MEMBERS).toBe(Permissions.KICK_MEMBERS);
        expect(b.name).toBe('Moderator');
    });
    it('the Moderator role can be in calls and moderate them (owner 2026-11-28: it had no call permissions at all)', () => {
        const bits = BigInt(buildModeratorRoleBody().permissions);
        for (const p of ['CONNECT', 'START_CALLS', 'SPEAK', 'VIDEO', 'SCREEN_SHARE', 'PRIORITY_SPEAKER', 'MODERATE_CALL_MEDIA', 'MANAGE_CALL_MEMBERS'] as const) {
            expect(bits & Permissions[p]).toBe(Permissions[p]);
        }
        expect(bits & Permissions.BAN_MEMBERS).toBe(0n);
    });
    it('the private #mod-log hides from @everyone and shows to the Moderator role, in one create body', () => {
        const body = buildModLogChannelBody('everyone-id', 'mod-id') as { name: string; kind: string; permission_overrides: Array<{ target_id: string; allow_bits: string; deny_bits: string }> };
        expect(body.name).toBe('mod-log'); expect(body.kind).toBe('text');
        const ev = body.permission_overrides.find(o => o.target_id === 'everyone-id')!;
        expect(BigInt(ev.deny_bits) & Permissions.VIEW_CHANNEL).toBe(Permissions.VIEW_CHANNEL);
        expect(ev.allow_bits).toBe('0');
        const mod = body.permission_overrides.find(o => o.target_id === 'mod-id')!;
        expect(BigInt(mod.allow_bits) & Permissions.VIEW_CHANNEL).toBe(Permissions.VIEW_CHANNEL);
        expect(mod.deny_bits).toBe('0');
    });
    it('with no mod role only @everyone is restricted; with no @everyone id there are no overrides to send', () => {
        expect((buildModLogChannelBody('e', null) as { permission_overrides: unknown[] }).permission_overrides).toHaveLength(1);
        expect(buildModLogChannelBody(null, null)).not.toHaveProperty('permission_overrides');
    });
});

describe('path helpers', () => {
    it('nestPath and getPath round-trip', () => {
        expect(nestPath('antinuke.budgets.kick', 4)).toEqual({ antinuke: { budgets: { kick: 4 } } });
        expect(getPath({ a: { b: { c: 7 } } }, 'a.b.c')).toBe(7);
        expect(getPath({ a: 1 }, 'a.b.c')).toBeUndefined();
    });
});

describe('ladderNoteLines (the owner sees which automation takes over a warning step)', () => {
    it('one plain line per taken-over step, naming the automation and what it does', () => {
        const v = { mod: { pending_migration: false, config: {}, warnings: [], ladder_notes: [{ step: 2, count: 3, automation: 'Kick at 3 warnings', action: 'kick' }] } } as never;
        expect(ladderNoteLines(v)).toEqual(['At 3 warnings the automation “Kick at 3 warnings” removes them, so the built-in step there does not run.']);
    });
    it('nothing when the server sent none (older API) or the data is malformed', () => {
        expect(ladderNoteLines(null)).toEqual([]);
        expect(ladderNoteLines({ mod: { pending_migration: false, config: {}, warnings: [] } } as never)).toEqual([]);
        expect(ladderNoteLines({ mod: { pending_migration: false, config: {}, warnings: [], ladder_notes: [{ step: 1 }, null] } } as never)).toEqual([]);
    });
});

describe('moderatorRolePosition (moderation audit 2026-12-07: a Moderator role tied with "Regular" could not warn anyone)', () => {
    const everyone = { role_id: 'e', position: 0, is_everyone: true };
    it('lifts a new Moderator role above every other role', () => {
        expect(moderatorRolePosition([everyone, { role_id: 'reg', position: 1000 }, { role_id: 'mod', position: 999 }], 'mod')).toBe(2000);
    });
    it('lifts it out of a tie too', () => {
        expect(moderatorRolePosition([everyone, { role_id: 'reg', position: 1000 }, { role_id: 'mod', position: 1000 }], 'mod')).toBe(2000);
    });
    it('leaves it alone when it is already the highest, or the only role', () => {
        expect(moderatorRolePosition([everyone, { role_id: 'reg', position: 999 }, { role_id: 'mod', position: 1000 }], 'mod')).toBeNull();
        expect(moderatorRolePosition([everyone, { role_id: 'mod', position: 1000 }], 'mod')).toBeNull();
    });
});
