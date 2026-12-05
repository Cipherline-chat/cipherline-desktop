import { describe, it, expect } from 'vitest';
import { AUTOMATION_SCHEMA_V2, Permissions, validateAutomation, type AutomationDocV2 } from '@cipherline/shared';
import {
    RUNS_PAGE, actionSummary, channelsOfKind, isVoiceRoom, runTriggerWords, tryBody, tryUnsupported, canManageAutomationsClient, codeWords, createBody, formatRunTime, grantableRoles, isRunning, mapAutomationError, mergeFirstRuns, mergeRuns, namesFrom, nextCursor, outcomeTone,
    pausedWhy, unitWord, runErrorWords, setEnabledBody, setModeBody, simulateWords, statusOf, triggerSummary, type AutomationRowView, type RoleLite, type RunRow,
} from './automationsModel';
import { recipeDoc } from './automationRecipes';
import { TEST_ONLY_NOTE, TEST_ONLY_NOTE_VIEW_ONLY } from './automationBuilderModel';

const ROLE = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '4d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6b';
const role = (over: Partial<RoleLite> = {}): RoleLite => ({ role_id: ROLE, name: 'Member', position: 1, permissions: '0', is_everyone: false, ...over });
const names = namesFrom([role()], [{ channel_id: CH, name: 'general', kind: 'text' }]);
const row = (over: Partial<AutomationRowView> = {}): AutomationRowView => ({
    id: 'a1', name: 'Starter', category: 'roles', trigger_kind: 'member_joined', enabled: true, mode: 'test', paused_reason: null, paused_at: null, version: 3, runs_on: 'server',
    updated_at: '2026-11-27T10:00:00Z', automation: recipeDoc('welcome_role', { role: ROLE }), ...over,
});
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

describe('roles you may pick', () => {
    it('drops @everyone and every role with a powerful permission, best role first', () => {
        const rs = [role({ role_id: 'a', name: 'Admin', permissions: String(Permissions.ADMINISTRATOR) }), role({ role_id: 'b', name: 'Kicker', permissions: String(Permissions.KICK_MEMBERS) }),
            role({ role_id: 'c', name: '@everyone', is_everyone: true }), role({ role_id: 'd', name: 'Low', position: 1 }), role({ role_id: 'e', name: 'High', position: 5 }), role({ role_id: 'f', name: 'Broken', permissions: 'oops' })];
        expect(grantableRoles(rs).map(r => r.name)).toEqual(['High', 'Low']);
    });
    it('only owners, administrators and server managers manage automations', () => {
        expect(canManageAutomationsClient(Permissions.MANAGE_SERVER)).toBe(true);
        expect(canManageAutomationsClient(Permissions.ADMINISTRATOR)).toBe(true);
        expect(canManageAutomationsClient(Permissions.KICK_MEMBERS)).toBe(false);
        expect(canManageAutomationsClient(0n)).toBe(false);
    });
});

describe('status and summaries', () => {
    it('paused beats off beats test beats on', () => {
        expect(statusOf(row({ paused_reason: 'MANUAL' }))).toBe('paused');
        expect(statusOf(row({ enabled: false }))).toBe('off');
        expect(statusOf(row())).toBe('test');
        expect(statusOf(row({ mode: 'on' }))).toBe('on');
        expect(isRunning(row({ mode: 'on' }))).toBe(true);
        expect(isRunning(row({ paused_reason: 'RATE_CAP' }))).toBe(false);
    });
    it('says why an automation paused, in words', () => {
        expect(pausedWhy('AUTHORITY')).toMatch(/can no longer do/);
        expect(pausedWhy(null)).toBeNull();
        expect(pausedWhy('SOMETHING_NEW')).toMatch(/Paused/);
    });
    it('summarises the trigger and the actions in plain language with real names', () => {
        const d = recipeDoc('timed_role', { role: ROLE, days: '7' });
        expect(triggerSummary(d, names)).toBe('When someone joins');
        expect(actionSummary(d, names)).toBe('Give Member for 7 days');
        expect(triggerSummary(recipeDoc('warn_timeout'), names)).toBe('When a member reaches 3 warnings');
        expect(actionSummary(recipeDoc('report_nudge'), names)).toBe('Tell the moderators');
        expect(actionSummary({ ...d, actions: [{ type: 'add_role', role_id: 'gone', delay_s: 600 }] }, names)).toBe('After 10 minutes, give a deleted role');
        expect(triggerSummary({ ...d, trigger: { kind: 'voice_joined', channel_id: CH } }, names)).toBe('When someone joins general');
    });
});

describe('request bodies', () => {
    it('create sends the document alone', () => { expect(createBody(recipeDoc('warn_timeout'))).toEqual({ automation: recipeDoc('warn_timeout') }); });
    it('Turn on keeps the document, flips the mode and sends the version it saw', () => {
        const b = setModeBody(row(), 'on');
        expect(b.expected_version).toBe(3);
        expect(b.automation.mode).toBe('on');
        expect(b.automation.enabled).toBe(true);
        expect(b.automation).toMatchObject({ trigger: { kind: 'member_joined' } });
        expect(validateAutomation(b.automation).ok).toBe(true);
    });
    it('enabling sends the version too', () => { expect(setEnabledBody(row({ enabled: false }), true)).toMatchObject({ expected_version: 3, automation: { enabled: true } }); });
});

describe('simulate in words', () => {
    it('problems come first and mean not ok', () => {
        expect(simulateWords({ problems: [{ message: 'It is above you.' }] })).toEqual({ ok: false, lines: ['It is above you.'] });
    });
    it('joins, counts and schedules each read as a sentence', () => {
        expect(simulateWords({ joins_last_7_days: 1, would_match: 1 }).lines[0]).toBe('In the last 7 days 1 person joined; 1 would have matched.');
        expect(simulateWords({ would_affect: 12, capped: true }).lines[0]).toBe('It would change 12+ members right now.');
        expect(simulateWords({ next_runs: ['2026-12-01T10:00:00Z'], tz: 'America/Chicago' }).lines[0]).toBe(`Next runs: ${formatRunTime('2026-12-01T10:00:00Z')}.`);
        expect(simulateWords({ problems: [] }).lines).toEqual(['Nothing in it stops it from running.']);
    });
});

describe('run times in the viewer zone', () => {
    it('shows 10:00 UTC as 4:00 AM for a viewer in Chicago in winter, and names the zone', () => {
        expect(formatRunTime('2026-12-01T10:00:00Z', undefined, 'America/Chicago')).toBe('Tue, Dec 1, 4:00 AM (America/Chicago)');
    });
    it('ignores the schedule zone: the reader sees their own clock', () => {
        expect(formatRunTime('2026-12-01T10:00:00Z', 'Asia/Tokyo', 'UTC')).toBe('Tue, Dec 1, 10:00 AM (UTC)');
    });
    it('falls back to UTC for a zone it does not know, and echoes text that is not a date', () => {
        expect(formatRunTime('2026-12-01T10:00:00Z', undefined, 'Mars/Base')).toBe('Tue, Dec 1, 10:00 AM (UTC)');
        expect(formatRunTime('nope', 'UTC')).toBe('nope');
    });
    it('problems read as the plain sentence for their code', () => {
        expect(simulateWords({ problems: [{ code: 'ROLE_DANGEROUS', message: 'raw' }] }).lines[0]).toMatch(/powerful permission/);
    });
});

describe('run log', () => {
    const run = (id: string, at: string): RunRow => ({ id, automation_id: 'a', automation_name: 'A', at, trigger_kind: 'member_joined', target_user_id: null, action: 'add_role', outcome: 'done', error_code: null });
    it('a full page has a cursor (the last row time); a short page is the end', () => {
        const page = Array.from({ length: RUNS_PAGE }, (_, i) => run(String(i), `2026-11-27T10:${String(59 - i).padStart(2, '0')}:00Z`));
        expect(nextCursor(page)).toBe(page[page.length - 1].at);
        expect(nextCursor(page.slice(0, 3))).toBeNull();
        expect(nextCursor([])).toBeNull();
    });
    it('older pages append without duplicates; a live refresh puts new rows first and keeps the rest', () => {
        const a = [run('3', 't3'), run('2', 't2')];
        expect(mergeRuns(a, [run('2', 't2'), run('1', 't1')]).map(r => r.id)).toEqual(['3', '2', '1']);
        expect(mergeFirstRuns(a, [run('4', 't4'), run('3', 't3')]).map(r => r.id)).toEqual(['4', '3', '2']);
    });
    it('outcomes and error codes become plain words', () => {
        expect(outcomeTone('done')).toBe('on'); expect(outcomeTone('dry_run')).toBe('test'); expect(outcomeTone('failed')).toBe('attention'); expect(outcomeTone('skipped')).toBe('off');
        expect(runErrorWords('ROLE_DANGEROUS')).toMatch(/powerful/);
        expect(runErrorWords('WHO_KNOWS')).toMatch(/audit log/);
        expect(runErrorWords(null)).toBeNull();
    });
});

describe('one error map', () => {
    it('branches on code first', () => {
        expect(mapAutomationError(apiErr(503, { code: 'MIGRATION_PENDING' })).kind).toBe('pending');
        expect(mapAutomationError(apiErr(409, { code: 'STALE_VERSION' }))).toMatchObject({ kind: 'stale' });
        expect(mapAutomationError(apiErr(409, { code: 'AUTOMATION_CAP' })).kind).toBe('cap');
        expect(mapAutomationError(apiErr(400, { code: 'CONTENT_TRIGGER_NOT_SERVER_SIDE' })).message).toMatch(/Rules & filters/);
    });
    it('shows the API sentence for a refused role and keeps its code', () => {
        const e = apiErr(400, { code: 'INVALID_AUTOMATION', message: 'Invalid automation', errors: [{ path: 'actions[0].role_id', code: 'ROLE_DANGEROUS', message: '"Mods" carries a powerful permission.' }] });
        expect(mapAutomationError(e)).toEqual({ kind: 'invalid', code: 'ROLE_DANGEROUS', message: '"Mods" carries a powerful permission.' });
        const above = apiErr(400, { code: 'INVALID_AUTOMATION', errors: [{ code: 'ROLE_ABOVE_EDITOR', message: '"Boss" is at or above your highest role, so you cannot automate it.' }] });
        expect(mapAutomationError(above).message).toMatch(/Boss/);
        expect(mapAutomationError(apiErr(400, { code: 'INVALID_AUTOMATION', errors: [{ code: 'ROLE_DANGEROUS' }] })).message).toMatch(/powerful permission/);
    });
    it('falls back by status, then to the fallback', () => {
        expect(mapAutomationError(apiErr(403)).kind).toBe('forbidden');
        expect(mapAutomationError(apiErr(403, { message: 'Nope.' })).message).toBe('Nope.');
        expect(mapAutomationError(apiErr(404)).kind).toBe('not_found');
        expect(mapAutomationError(apiErr(429)).kind).toBe('rate');
        expect(mapAutomationError(new Error('x'), 'Fallback.')).toMatchObject({ kind: 'other', message: 'Fallback.' });
    });
});

describe('every code has words', () => {
    const CODES = ['MIGRATION_PENDING', 'CONTENT_TRIGGER_NOT_SERVER_SIDE', 'STALE_VERSION', 'AUTOMATION_CAP', 'SCHEDULE_CAP', 'ROLE_DANGEROUS', 'ROLE_ABOVE_EDITOR', 'ROLE_NOT_FOUND', 'ROLE_IS_EVERYONE',
        'CHANNEL_NOT_FOUND', 'ROLE_CYCLE', 'SELF_LOOP', 'NO_MEMBER', 'ADD_AND_REMOVE_SAME_ROLE', 'VOICE_LINKED_TRIGGER', 'VOICE_LINKED_EXPIRY', 'VOICE_LINKED_DELAY', 'ROLE_TOUCHES_VIEW_CHANNEL', 'CHANNEL_KIND',
        'CHANNEL_COND', 'CATEGORY_MISMATCH', 'SCHEDULE', 'NAME', 'ROLE_ID', 'CHANNEL_ID', 'COUNT', 'DAYS', 'DELAY', 'EXPIRES', 'AT', 'TRIGGER', 'ACTIONS', 'CONDITIONS', 'METRIC', 'RATE_CAP'];
    it.each(CODES)('%s reads as a sentence, never the bare code', code => {
        const w = codeWords(code);
        expect(w).toBeTruthy();
        expect(w).not.toBe(code);
        expect(w!.length).toBeGreaterThan(8);
    });
    it('mapAutomationError uses that sentence when the server sent only the code', () => {
        for (const code of ['VOICE_LINKED_TRIGGER', 'CATEGORY_MISMATCH', 'SCHEDULE', 'ROLE_TOUCHES_VIEW_CHANNEL', 'CHANNEL_COND']) {
            const e = mapAutomationError(apiErr(400, { code: 'INVALID_AUTOMATION', errors: [{ code }] }));
            expect(e).toMatchObject({ kind: 'invalid', code, message: codeWords(code) });
        }
    });
    it('a failed run says the same words as the save would', () => {
        expect(runErrorWords('VOICE_LINKED_DELAY')).toBe(codeWords('VOICE_LINKED_DELAY'));
    });
    it('pause reasons from either spelling read the same', () => {
        expect(pausedWhy('EDITOR_LOST_AUTHORITY')).toMatch(/can no longer do/);
        expect(pausedWhy('EDITOR_GONE')).toMatch(/left/);
    });
});

describe('v2 documents in the list helpers', () => {
    const v2: AutomationDocV2 = {
        schema: AUTOMATION_SCHEMA_V2, name: 'Two', category: 'welcome', enabled: true, mode: 'test',
        triggers: [{ kind: 'member_joined' }, { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' }, { kind: 'rules_accepted' }],
        steps: [{ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }] }, then: [{ type: 'add_role', role_id: ROLE }], else: [{ type: 'alert_mods', delay_s: 60 }] }],
    };
    it('the first trigger and how many more; every action on every path', () => {
        expect(triggerSummary(v2, names)).toBe('When someone joins, or 2 other things');
        expect(triggerSummary({ ...v2, triggers: v2.triggers.slice(0, 2) }, names)).toBe('When someone joins, or 1 other thing');
        expect(actionSummary(v2, names)).toBe('Give Member, then after 1 minute, tell the moderators');
    });
    it('Try is Simulate with a `try` field; an older API refusing that field means "not yet", nothing else does', () => {
        expect(tryBody(v2, { trigger_kind: 'member_joined', user_id: 'u1' })).toEqual({ automation: v2, try: { trigger_kind: 'member_joined', user_id: 'u1' } });
        expect(tryUnsupported(apiErr(400, { message: ['property try should not exist'] }))).toBe(true);
        expect(tryUnsupported(apiErr(400, { message: 'property try should not exist' }))).toBe(true);
        expect(tryUnsupported(apiErr(400, { code: 'TRY_USER_NOT_MEMBER', message: 'x' }))).toBe(false);
        expect(tryUnsupported(apiErr(500, { message: 'property try should not exist' }))).toBe(false);
        expect(tryUnsupported(new Error('offline'))).toBe(false);
    });
    it('the Try refusals and the v2 limits read in plain words', () => {
        expect(codeWords('TRY_TRIGGER_NOT_IN_AUTOMATION')).toMatch(/not in this automation/);
        expect(codeWords('TRY_USER_NOT_MEMBER')).toMatch(/not a member/);
        expect(codeWords('TRY_AT')).toMatch(/date and time/);
        expect(codeWords('TRIGGERS')).toBe('Pick from 1 to 5 things that start it.');
        expect(mapAutomationError(apiErr(400, { code: 'TRY_USER_NOT_MEMBER', message: 'raw' }))).toMatchObject({ kind: 'invalid', code: 'TRY_USER_NOT_MEMBER' });
    });
    it('a 409 newer-format refusal is handled like a stale version (reload, keep the draft)', () => {
        expect(mapAutomationError(apiErr(409, { code: 'AUTOMATION_NEWER_FORMAT', message: 'Update Cipherline' }))).toMatchObject({ kind: 'stale', code: 'AUTOMATION_NEWER_FORMAT' });
    });
    it('which trigger started a run, in words; never a raw kind or "multi"', () => {
        expect(runTriggerWords('member_joined')).toBe('after someone joined');
        expect(runTriggerWords('schedule')).toBe('on its schedule');
        expect(runTriggerWords('multi')).toBeNull();
        expect(runTriggerWords(null)).toBeNull();
        expect(runTriggerWords(undefined)).toBeNull();
    });
});

describe('voice rooms', () => {
    const chans = [{ channel_id: 't', name: 'general', kind: 'text' }, { channel_id: 'v', name: 'Lounge', kind: 'voice' }, { channel_id: 'h', name: 'Hangout', kind: 'huddle' }, { channel_id: 'c', name: 'Cat', kind: 'category' }];
    it('a Calls channel is a voice room, like an older voice channel', () => {
        expect(isVoiceRoom('huddle')).toBe(true);
        expect(isVoiceRoom('voice')).toBe(true);
        expect(isVoiceRoom('text')).toBe(false);
    });
    it('pickers offer voice rooms, text channels, or every channel', () => {
        expect(channelsOfKind(chans, 'voice').map(c => c.name)).toEqual(['Lounge', 'Hangout']);
        expect(channelsOfKind(chans, 'text').map(c => c.name)).toEqual(['general']);
        expect(channelsOfKind(chans).map(c => c.name)).toEqual(['general', 'Lounge', 'Hangout', 'Cat']);
    });
});

const namesOnly = () => ({ role: (id: string) => id, channel: (id: string) => id });
describe('polish: wording a tester found', () => {
    it('a paused-by-hand automation does not claim a moderator did it', () => {
        expect(pausedWhy('MANUAL')).not.toMatch(/moderator/i);
        expect(pausedWhy('MANUAL')).toMatch(/^Paused by hand/);
    });
    it('the view-only page never tells a moderator to turn something back on (round 8)', () => {
        expect(pausedWhy('MANUAL', true)).toBe('Paused by hand.');
        expect(pausedWhy('SOMETHING_NEW', true)).toBe('Paused.');
        for (const r of ['MANUAL', 'AUTHORITY', 'EDITOR_LEFT', 'EDITOR_LOST_AUTHORITY', 'EDITOR_GONE', 'RATE_CAP', 'SOMETHING_NEW']) {
            expect(pausedWhy(r, true)).not.toMatch(/turn it/i);
        }
        expect(pausedWhy('MANUAL')).toMatch(/Turn it back on/); // a manager's page keeps the hint
        expect(TEST_ONLY_NOTE_VIEW_ONLY).not.toMatch(/turn it/i);
        expect(TEST_ONLY_NOTE.startsWith(TEST_ONLY_NOTE_VIEW_ONLY)).toBe(true);
    });
    it('a schedule shows in words, not as a cron', () => {
        const row = triggerSummary({ schema: 'cipherline.automation/v1', name: 'x', category: 'protect', enabled: true, mode: 'on', trigger: { kind: 'schedule', cron: '0 5 * * *', tz: 'UTC' }, conditions: [], actions: [] } as never, namesOnly());
        expect(row).toBe('Every day at 5:00 AM (UTC)');
    });
    it('the unit beside a number agrees with it (1 day, 7 days)', () => {
        expect(unitWord('days', 1)).toBe('day');
        expect(unitWord('days', '1')).toBe('day');
        expect(unitWord('days', 7)).toBe('days');
        expect(unitWord('hours', 1)).toBe('hour');
        expect(unitWord('s', 1)).toBe('s');
    });
});

describe('copy: the builder uses curly quotes everywhere', () => {
    it('the disabled voice switch tooltip quotes the trigger name with curly quotes, not straight ones', () => {
        const words = codeWords('VOICE_LINKED_TRIGGER') ?? '';
        expect(words).toContain('“Someone joins voice”');
        expect(words).not.toContain('"');
    });
});
