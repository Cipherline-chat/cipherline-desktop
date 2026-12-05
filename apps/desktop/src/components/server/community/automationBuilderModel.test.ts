import { describe, it, expect } from 'vitest';
import { AUTOMATION_LIMITS, Permissions, validateAutomation, type AutomationDoc } from '@cipherline/shared';
import {
    CATEGORY_OPTIONS, actionOptions, actionPhrase, categoryFor, checkDoc, conditionOptions, conditionPhrase, cronFromParts, cronPhrase, duplicateDoc, durationLabel, isDirty, localNextRuns, newAction, newCondition,
    newDoc, newTrigger, partsFromCron, problemSentence, problemsFromError, roleProblems, sentence, setField, splitDuration, switchTrigger, testPeriodOver, triggerOptions, triggerPhrase,
} from './automationBuilderModel';
import { codeWords, namesFrom, type RoleLite } from './automationsModel';

const ROLE = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const ROLE2 = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '4d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6b';
const role = (over: Partial<RoleLite> = {}): RoleLite => ({ role_id: ROLE, name: 'Member', position: 1, permissions: '0', is_everyone: false, ...over });
const names = namesFrom([role(), role({ role_id: ROLE2, name: 'Mods', permissions: String(Permissions.KICK_MEMBERS) })], [{ channel_id: CH, name: 'general', kind: 'text' }]);
const valid = (over: Partial<AutomationDoc> = {}): AutomationDoc => ({ ...newDoc(), name: 'Welcome', actions: [{ type: 'add_role', role_id: ROLE }], ...over });

describe('a new custom automation', () => {
    it('starts as Test only, enabled, "Someone joins" then "Give a role"', () => {
        const d = newDoc();
        expect(d).toMatchObject({ mode: 'test', enabled: true, trigger: { kind: 'member_joined' }, conditions: [] });
        expect(d.actions).toEqual([{ type: 'add_role', role_id: '' }]);
    });
    it('is not valid until it has a name and a role, then it is', () => {
        const c = checkDoc(newDoc(), names);
        expect(c.canSave).toBe(false);
        expect(c.problems.map(p => p.code).sort()).toEqual(['NAME', 'ROLE_ID']);
        expect(checkDoc(valid(), names).canSave).toBe(true);
    });
    it('says Test only in a note and stays quiet about real people', () => {
        const c = checkDoc(valid(), names);
        expect(c.testNote).toMatch(/Test only/);
        expect(c.carefulNote).toBe('');
    });
    it('warns when an automation that acts on real people is turned on, never in Test only', () => {
        const d = valid({ mode: 'on', actions: [{ type: 'timeout', seconds: 3600 }] });
        expect(checkDoc(d, names).carefulNote).toMatch(/real people/);
        expect(checkDoc({ ...d, mode: 'test' }, names).carefulNote).toBe('');
    });
});

describe('what each trigger allows', () => {
    it('lists every server trigger once and no content trigger', () => {
        const ids = triggerOptions().map(o => o.id);
        expect(ids).toEqual(['member_joined', 'member_verified', 'rules_accepted', 'role_added', 'role_removed', 'warn_count_reached', 'voice_joined', 'call_started', 'schedule', 'report_filed', 'activity_threshold']);
        for (const bad of ['keyword', 'regex', 'link', 'message_matches']) expect(ids).not.toContain(bad);
    });
    it('every trigger option makes a document the shared validator accepts (with its own answers)', () => {
        for (const o of triggerOptions()) {
            const t = { ...newTrigger(o.id, 'UTC'), ...(o.id === 'role_added' || o.id === 'role_removed' ? { role_id: ROLE2 } : {}) };
            const actions: AutomationDoc['actions'] = o.id === 'schedule' || o.id === 'report_filed' ? [{ type: 'alert_mods' }] : [{ type: 'add_role', role_id: ROLE }];
            const v = validateAutomation({ ...valid(), category: categoryFor(o.id), trigger: t, actions });
            expect(v.ok, `${o.id}: ${v.ok ? '' : v.errors.map(e => e.message).join(';')}`).toBe(true);
        }
    });
    it('member steps are blocked when the trigger has no member, with the reason', () => {
        const c = conditionOptions('schedule');
        expect(c.filter(o => o.id !== 'channel_is').every(o => !o.available && o.blockedReason === codeWords('NO_MEMBER'))).toBe(true);
        const a = actionOptions('report_filed');
        for (const id of ['add_role', 'remove_role', 'timeout', 'kick', 'ban']) expect(a.find(o => o.id === id)!.available, id).toBe(false);
        for (const id of ['alert_mods', 'lock_channel', 'unlock_channel', 'slowmode', 'post_scheduled_message', 'send_notice']) expect(a.find(o => o.id === id)!.available, id).toBe(true);
    });
    it('the channel condition only fits voice and call triggers', () => {
        expect(conditionOptions('voice_joined').find(o => o.id === 'channel_is')!.available).toBe(true);
        expect(conditionOptions('call_started').find(o => o.id === 'channel_is')!.available).toBe(true);
        expect(conditionOptions('member_joined').find(o => o.id === 'channel_is')).toMatchObject({ available: false, blockedReason: codeWords('CHANNEL_COND') });
    });
    it('the voice-linked toggle is blocked unless the trigger is voice_joined', () => {
        const toggle = (k: string) => actionOptions(k).find(o => o.id === 'add_role')!.fields.find(f => f.key === 'while_in_voice')!;
        expect(toggle('member_joined').blocked).toBe(codeWords('VOICE_LINKED_TRIGGER'));
        expect(toggle('voice_joined').blocked).toBeUndefined();
    });
    it('a notice to a role is required only when there is no single member to tell', () => {
        const f = (k: string) => actionOptions(k).find(o => o.id === 'send_notice')!.fields.find(x => x.key === 'to_role_id')!;
        expect(f('schedule').required).toBe(true);
        expect(f('member_joined').required).toBe(false);
    });
    it('timeouts, kicks and bans are marked as acting on real people', () => {
        expect(actionOptions('member_joined').filter(o => o.careful).map(o => o.id)).toEqual(['timeout', 'kick', 'ban']);
    });
    it('every action option builds a document the validator accepts once its required fields are filled', () => {
        const fill: Record<string, Record<string, unknown>> = {
            add_role: { role_id: ROLE }, remove_role: { role_id: ROLE2 }, send_notice: { template_id: 'wording1' }, post_scheduled_message: { scheduled_message_id: CH }, lock_channel: { channel_id: CH }, unlock_channel: { channel_id: CH }, slowmode: { channel_id: CH },
        };
        for (const o of actionOptions('member_joined')) {
            const a = { ...newAction(o.id), ...(fill[o.id] ?? {}) } as AutomationDoc['actions'][number];
            const v = validateAutomation(valid({ actions: [a] }));
            expect(v.ok, `${o.id}: ${v.ok ? '' : v.errors.map(e => e.message).join(';')}`).toBe(true);
        }
    });
    it('every condition option builds a valid condition once filled', () => {
        const fill: Record<string, Record<string, unknown>> = { has_role: { role_id: ROLE }, lacks_role: { role_id: ROLE }, channel_is: { channel_ids: [CH] } };
        for (const o of conditionOptions('voice_joined')) {
            const c = { ...newCondition(o.id), ...(fill[o.id] ?? {}) } as AutomationDoc['conditions'][number];
            const v = validateAutomation({ ...valid(), trigger: { kind: 'voice_joined' }, conditions: [c] });
            expect(v.ok, `${o.id}: ${v.ok ? '' : v.errors.map(e => e.message).join(';')}`).toBe(true);
        }
    });
});

describe('limits', () => {
    it('allows 5 conditions and 5 actions and refuses a sixth of either', () => {
        const c = Array.from({ length: 5 }, () => ({ type: 'lacks_role' as const, role_id: ROLE2 }));
        const a = Array.from({ length: 5 }, () => ({ type: 'alert_mods' as const }));
        expect(checkDoc(valid({ conditions: c, actions: [{ type: 'alert_mods' }, ...a.slice(1)] }), names).canSave).toBe(true);
        expect(checkDoc(valid({ conditions: [...c, c[0]] }), names).problems.map(p => p.code)).toContain('CONDITIONS');
        expect(checkDoc(valid({ actions: [...a, a[0]] }), names).problems.map(p => p.code)).toContain('ACTIONS');
        expect(checkDoc(valid({ actions: [] }), names).problems.map(p => p.code)).toContain('ACTIONS');
    });
    it('names are 1 to 60 characters', () => {
        expect(checkDoc(valid({ name: 'x'.repeat(AUTOMATION_LIMITS.nameChars) }), names).canSave).toBe(true);
        expect(checkDoc(valid({ name: 'x'.repeat(AUTOMATION_LIMITS.nameChars + 1) }), names).problems.map(p => p.code)).toContain('NAME');
        expect(checkDoc(valid({ name: '   ' }), names).problems.map(p => p.code)).toContain('NAME');
    });
    it.each([[0, false], [1, true], [86400 * 28, true], [86400 * 28 + 1, false]])('a delay of %s seconds is %s', (delay, ok) => {
        const c = checkDoc(valid({ actions: [{ type: 'add_role', role_id: ROLE, delay_s: delay }] }), names);
        expect(c.canSave).toBe(ok);
        if (!ok) expect(c.problems[0].sentence).toBe(codeWords('DELAY'));
    });
    it.each([[59, false], [60, true], [28 * 86400, true], [28 * 86400 + 1, false]])('a time-out of %s seconds is %s, with its own sentence', (seconds, ok) => {
        const c = checkDoc(valid({ actions: [{ type: 'timeout', seconds }] }), names);
        expect(c.canSave).toBe(ok);
        if (!ok) expect(c.problems[0].sentence).toBe('A time-out lasts from 1 minute to 28 days.');
    });
    it.each([[0, true], [21600, true], [21601, false]])('slowmode of %s seconds is %s', (seconds, ok) => {
        const c = checkDoc(valid({ actions: [{ type: 'slowmode', channel_id: CH, seconds }] }), names);
        expect(c.canSave).toBe(ok);
        if (!ok) expect(c.problems[0].sentence).toBe('Slowmode can be off, or from 1 second to 6 hours.');
    });
    it.each([[0, false], [1, true], [365, true], [366, false]])('a temporary role of %s days is %s', (days, ok) => {
        const c = checkDoc(valid({ actions: [{ type: 'add_role', role_id: ROLE, expires_in_days: days }] }), names);
        expect(c.canSave).toBe(ok);
        if (!ok) expect(c.problems[0].sentence).toBe(codeWords('EXPIRES'));
    });
    it.each([[0, true], [36500, true], [36501, false]])('an account age of %s days is %s', (days, ok) => {
        const c = checkDoc(valid({ conditions: [{ type: 'account_age_min_days', days }] }), names);
        expect(c.canSave).toBe(ok);
        if (!ok) expect(c.problems[0].sentence).toBe(codeWords('DAYS'));
    });
    it.each([[0, false], [1, true], [50, true], [51, false]])('%s warnings is %s', (count, ok) => {
        expect(checkDoc(valid({ trigger: { kind: 'warn_count_reached', count } }), names).canSave).toBe(ok);
    });
});

describe('impossible combinations read as sentences (the code, then its area and step)', () => {
    const codeOf = (d: AutomationDoc) => checkDoc(d, names).problems.map(p => `${p.area}:${p.index}:${p.code}`);
    it('a voice-linked role without the voice trigger, with an expiry, or with a wait', () => {
        const vl = (extra: object) => valid({ trigger: { kind: 'voice_joined' }, category: 'roles', actions: [{ type: 'add_role', role_id: ROLE, while_in_voice: true, ...extra }] });
        expect(checkDoc(vl({}), names).canSave).toBe(true);
        expect(codeOf(valid({ actions: [{ type: 'add_role', role_id: ROLE, while_in_voice: true }] }))).toContain('then:0:VOICE_LINKED_TRIGGER');
        expect(codeOf(vl({ expires_in_days: 2 }))).toContain('then:0:VOICE_LINKED_EXPIRY');
        expect(codeOf(vl({ delay_s: 60 }))).toContain('then:0:VOICE_LINKED_DELAY');
        expect(checkDoc(vl({ delay_s: 60 }), names).problems[0].sentence).toBe(codeWords('VOICE_LINKED_DELAY'));
    });
    it('a member action with no member, a role both given and taken, a role that triggers itself', () => {
        expect(codeOf(valid({ trigger: { kind: 'report_filed' }, category: 'notify' }))).toContain('then:0:NO_MEMBER');
        expect(codeOf(valid({ actions: [{ type: 'add_role', role_id: ROLE }, { type: 'remove_role', role_id: ROLE }] }))).toContain('then:null:ADD_AND_REMOVE_SAME_ROLE');
        expect(codeOf(valid({ trigger: { kind: 'role_added', role_id: ROLE }, category: 'roles' }))).toContain('then:null:SELF_LOOP');
    });
    it('a channel condition on a trigger that is not about voice', () => { expect(codeOf(valid({ conditions: [{ type: 'channel_is', channel_ids: [CH] }] }))).toContain('if:0:CHANNEL_COND'); });
    it('a schedule or activity trigger under a group that does not fit', () => {
        expect(codeOf(valid({ trigger: { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' }, category: 'activity', actions: [{ type: 'alert_mods' }] }))).toContain('other:null:CATEGORY_MISMATCH');
        expect(codeOf(valid({ trigger: { kind: 'activity_threshold', metric: 'messages', at: 10 }, category: 'protect' }))).toContain('other:null:CATEGORY_MISMATCH');
    });
    it('a content trigger is refused with the "devices only" sentence', () => {
        const d = { ...valid(), trigger: { kind: 'keyword' } } as unknown as AutomationDoc;
        const p = checkDoc(d, names).problems.find(x => x.code === 'CONTENT_TRIGGER_NOT_SERVER_SIDE')!;
        expect(p.area).toBe('when');
        expect(p.sentence).toBe(codeWords('CONTENT_TRIGGER_NOT_SERVER_SIDE'));
    });
});

describe('powerful roles are never offered', () => {
    const roles: RoleLite[] = [role(), role({ role_id: ROLE2, name: 'Mods', permissions: String(Permissions.KICK_MEMBERS) }), role({ role_id: CH, name: '@everyone', is_everyone: true })];
    it('flags a powerful role and @everyone in a "give a role" step, and nothing else', () => {
        expect(roleProblems(valid({ actions: [{ type: 'add_role', role_id: ROLE2 }] }), roles).map(p => p.code)).toEqual(['ROLE_DANGEROUS']);
        expect(roleProblems(valid({ actions: [{ type: 'add_role', role_id: CH }] }), roles).map(p => p.code)).toEqual(['ROLE_IS_EVERYONE']);
        expect(roleProblems(valid(), roles)).toEqual([]);
        expect(roleProblems(valid({ actions: [{ type: 'remove_role', role_id: ROLE2 }] }), roles)).toEqual([]);
        expect(roleProblems(valid({ actions: [{ type: 'add_role', role_id: ROLE2 }] }), [])).toEqual([]);
    });
    it('checkDoc blocks saving it, on the right step, in words', () => {
        const c = checkDoc(valid({ actions: [{ type: 'alert_mods' }, { type: 'add_role', role_id: ROLE2 }] }), names, roles);
        expect(c.canSave).toBe(false);
        expect(c.problems[0]).toMatchObject({ area: 'then', index: 1, code: 'ROLE_DANGEROUS', sentence: codeWords('ROLE_DANGEROUS') });
    });
});

describe('switching the trigger', () => {
    it('resets the trigger fields and moves the group along when it followed the old trigger', () => {
        const d = switchTrigger({ ...valid(), category: 'welcome' }, 'warn_count_reached');
        expect(d.trigger).toEqual({ kind: 'warn_count_reached', count: 3 });
        expect(d.category).toBe('protect');
    });
    it('keeps a group the person chose themself unless the server would refuse it', () => {
        expect(switchTrigger({ ...valid(), category: 'notify' }, 'report_filed').category).toBe('notify');
        expect(switchTrigger({ ...valid(), category: 'welcome', trigger: { kind: 'member_verified' } }, 'schedule', 'Europe/Paris')).toMatchObject({ category: 'schedule', trigger: { kind: 'schedule', cron: '0 9 * * *', tz: 'Europe/Paris' } });
        expect(switchTrigger({ ...valid(), category: 'protect', trigger: { kind: 'warn_count_reached', count: 2 } }, 'activity_threshold').category).toBe('activity');
    });
    it('steps that no longer fit stay, so the check can mark them', () => {
        const d = switchTrigger(valid(), 'report_filed');
        expect(d.actions).toHaveLength(1);
        expect(checkDoc(d, names).problems.map(p => p.code)).toContain('NO_MEMBER');
    });
    it('groups: every option is a real category the shared validator knows', () => { for (const c of CATEGORY_OPTIONS) expect(validateAutomation({ ...valid(), category: c.value }).ok, c.value).toBe(true); });
});

describe('editing fields', () => {
    it('clears a field for an empty value and keeps zero', () => {
        expect(setField({ type: 'x', role_id: 'a' }, 'role_id', '')).toEqual({ type: 'x' });
        expect(setField({ type: 'x' }, 'seconds', 0)).toEqual({ type: 'x', seconds: 0 });
        expect(setField({ type: 'x', while_in_voice: true }, 'while_in_voice', false)).toEqual({ type: 'x' });
        expect(setField({ type: 'x', n: 1 }, 'n', undefined)).toEqual({ type: 'x' });
    });
    it('keeps an empty channel list so the validator can say a channel is needed', () => {
        expect(setField({ type: 'channel_is' }, 'channel_ids', [])).toEqual({ type: 'channel_is', channel_ids: [] });
        expect(checkDoc({ ...valid({ trigger: { kind: 'voice_joined' } }), conditions: [setField({ type: 'channel_is' as const }, 'channel_ids', [])] as never }, names).problems.map(p => p.code)).toContain('CHANNEL_ID');
    });
    it('does not change the step it was given', () => { const s = { type: 'x', a: 1 }; setField(s, 'a', 2); expect(s).toEqual({ type: 'x', a: 1 }); });
});

describe('durations', () => {
    it.each([[0, 0, 'minutes'], [60, 1, 'minutes'], [3600, 1, 'hours'], [7200, 2, 'hours'], [86400, 1, 'days'], [90, 90, 'seconds'], [1209600, 14, 'days']])('%s seconds splits as %s %s', (s, n, unit) => {
        expect(splitDuration(s)).toEqual({ n, unit });
    });
    it('reads in words', () => {
        expect(durationLabel(3600)).toBe('1 hour');
        expect(durationLabel(5400)).toBe('1 hour 30 minutes');
        expect(durationLabel(86400 * 7)).toBe('7 days');
        expect(durationLabel(45)).toBe('45 seconds');
        expect(durationLabel(0)).toBe('0 seconds');
    });
});

describe('schedules', () => {
    it('reads the common crons aloud and names the zone', () => {
        expect(cronPhrase('0 21 * * *', 'America/Chicago')).toBe('every day at 9:00 PM (America/Chicago)');
        expect(cronPhrase('30 18 * * 1', 'UTC')).toBe('every Monday at 6:30 PM (UTC)');
        expect(cronPhrase('15 * * * *', 'UTC')).toBe('every hour at :15 (UTC)');
        expect(cronPhrase('0 0 * * *', 'UTC')).toBe('every day at 12:00 AM (UTC)');
        expect(cronPhrase('*/20 9-17 * * 1-5', 'UTC')).toBe('on the schedule "*/20 9-17 * * 1-5" (UTC)');
    });
    it('round-trips the plain repeats and sends anything else to Custom', () => {
        for (const c of ['0 9 * * *', '5 23 * * 3', '45 * * * *']) expect(cronFromParts(partsFromCron(c))).toBe(c);
        expect(partsFromCron('0 9 * * 7')).toMatchObject({ mode: 'weekly', dow: 0 });
        for (const c of ['*/5 * * * *', '0 9 1 * *', '0 9 * * 1-5', 'nope', '61 9 * * *', '0 25 * * *']) expect(partsFromCron(c).mode, c).toBe('custom');
        expect(cronFromParts({ mode: 'custom', hour: 1, minute: 1, dow: 1 }, '1 2 3 4 5')).toBe('1 2 3 4 5');
    });
    it('works out the next runs in the chosen zone (9:00 daily in Chicago is 15:00 UTC in winter)', () => {
        const runs = localNextRuns('0 9 * * *', 'America/Chicago', 3, new Date('2026-12-01T00:00:00Z'));
        expect(runs).toEqual(['2026-12-01T15:00:00.000Z', '2026-12-02T15:00:00.000Z', '2026-12-03T15:00:00.000Z']);
    });
    it('a daylight-saving change keeps the local time (9:00 stays 9:00 either side)', () => {
        expect(localNextRuns('0 9 * * *', 'America/Chicago', 2, new Date('2027-03-13T00:00:00Z'))).toEqual(['2027-03-13T15:00:00.000Z', '2027-03-14T14:00:00.000Z']);
    });
    it('gives nothing for a zone or schedule it does not know', () => {
        expect(localNextRuns('0 9 * * *', 'Mars/Base')).toEqual([]);
        expect(localNextRuns('nope', 'UTC')).toEqual([]);
    });
    it('refuses a schedule that runs more than once an hour, in words', () => {
        const c = checkDoc(valid({ trigger: { kind: 'schedule', cron: '*/5 * * * *', tz: 'UTC' }, category: 'schedule', actions: [{ type: 'alert_mods' }] }), names);
        expect(c.problems[0]).toMatchObject({ area: 'when', code: 'SCHEDULE', sentence: codeWords('SCHEDULE') });
    });
});

describe('the sentence', () => {
    it('reads like a person said it', () => {
        expect(sentence(valid(), names)).toBe('When someone joins, give them Member.');
        expect(sentence(valid({ trigger: { kind: 'schedule', cron: '0 22 * * *', tz: 'UTC' }, actions: [{ type: 'lock_channel', channel_id: CH, duration_s: 28800 }] }), names)).toBe('Every day at 10:00 PM (UTC), pause general for 8 hours.');
        expect(sentence(valid({ conditions: [{ type: 'lacks_role', role_id: ROLE2 }, { type: 'account_age_min_days', days: 3 }], actions: [{ type: 'send_notice', kind: 'custom', delay_s: 86400 }, { type: 'add_role', role_id: ROLE, expires_in_days: 7 }] }), names))
            .toBe('When someone joins, if they do not have Mods and their account is at least 3 days old, wait 1 day, then send them a notice, then give them Member for 7 days.');
    });
    it('says a role while in voice, a missing role, a deleted role and an empty draft', () => {
        expect(actionPhrase({ type: 'add_role', role_id: ROLE, while_in_voice: true }, names)).toBe('give them Member while they are in voice');
        expect(actionPhrase({ type: 'add_role', role_id: '' }, names)).toBe('give them a role');
        expect(actionPhrase({ type: 'add_role', role_id: 'gone' }, names)).toBe('give them a deleted role');
        expect(sentence(valid({ actions: [] }), names)).toBe('When someone joins, do nothing yet.');
    });
    it('covers every trigger, condition and action kind with a sentence', () => {
        for (const o of triggerOptions()) expect(triggerPhrase(newTrigger(o.id), names)).toBeTruthy();
        expect(triggerPhrase({ kind: 'voice_joined', channel_id: CH }, names)).toBe('someone joins voice in general');
        expect(triggerPhrase({ kind: 'activity_threshold', metric: 'voice_hours', at: 1 }, names)).toBe('someone reaches 1 hour in voice');
        expect(conditionPhrase({ type: 'channel_is', channel_ids: [CH] }, names)).toBe('it happens in general');
        for (const o of actionOptions('member_joined')) expect(actionPhrase(newAction(o.id), names)).not.toBe('do something');
        expect(actionPhrase({ type: 'ban', duration_s: 86400 * 7 }, names)).toBe('ban them for 7 days');
        expect(actionPhrase({ type: 'slowmode', channel_id: CH, seconds: 0 }, names)).toBe('turn slowmode off in general');
    });
});

describe('API problems', () => {
    it('turns a refused save into sentences placed on the right step', () => {
        const e = { response: { status: 400, data: { code: 'INVALID_AUTOMATION', errors: [{ path: 'actions[1].role_id', code: 'ROLE_NOT_FOUND', message: 'raw' }, { path: 'name', code: 'NAME', message: 'raw' }] } } };
        const ps = problemsFromError(e, valid());
        expect(ps).toEqual([
            { path: 'actions[1].role_id', code: 'ROLE_NOT_FOUND', area: 'then', index: 1, sentence: codeWords('ROLE_NOT_FOUND') },
            { path: 'name', code: 'NAME', area: 'name', index: null, sentence: 'Keep the name to 60 characters or fewer.' },
        ]);
    });
    it('is empty for an error without a list, and falls back to the server sentence for a code we do not know', () => {
        expect(problemsFromError(new Error('x'))).toEqual([]);
        expect(problemsFromError({ response: { data: {} } })).toEqual([]);
        expect(problemSentence('BRAND_NEW', 'The server said this.')).toBe('The server said this.');
    });
});

describe('small helpers', () => {
    it('Test only is over after a day', () => {
        const now = Date.parse('2026-11-27T12:00:00Z');
        expect(testPeriodOver('2026-11-26T12:00:01Z', now)).toBe(false);
        expect(testPeriodOver('2026-11-26T12:00:00Z', now)).toBe(true);
        expect(testPeriodOver('garbage', now)).toBe(false);
    });
    it('a duplicate is a copy that starts as Test only and keeps the name inside 60 characters', () => {
        const d = duplicateDoc(valid({ name: 'x'.repeat(60), mode: 'on' }));
        expect(d.mode).toBe('test');
        expect(d.name.length).toBe(60);
        expect(d.name.endsWith(' copy')).toBe(true);
        expect(duplicateDoc(valid({ name: 'Welcome' })).name).toBe('Welcome copy');
        expect(validateAutomation(d).ok).toBe(true);
    });
    it('dirty means different from what was loaded', () => {
        expect(isDirty(valid(), valid())).toBe(false);
        expect(isDirty(valid(), valid({ name: 'Other' }))).toBe(true);
    });
});

describe('polish: wording a tester found', () => {
    const sched = { kind: 'schedule' as const, cron: '0 5 * * *', tz: 'UTC' };
    it('an empty name says "Give it a name."; a too-long one says the limit', () => {
        const empty = checkDoc(valid({ name: '   ' }), names).problems.find(p => p.code === 'NAME');
        expect(empty?.sentence).toBe('Give it a name.');
        const long = checkDoc(valid({ name: 'x'.repeat(AUTOMATION_LIMITS.nameChars + 1) }), names).problems.find(p => p.code === 'NAME');
        expect(long?.sentence).toBe(`Keep the name to ${AUTOMATION_LIMITS.nameChars} characters or fewer.`);
    });
    it('after switching to a schedule the sentence never says "them" with nobody for it to mean', () => {
        const s = sentence(valid({ trigger: sched }), names);
        expect(s).not.toMatch(/\bthem\b/);
        expect(s).toContain('give Member');
        expect(s).toContain('needs a member');
        expect(sentence(valid(), names)).toContain('give them Member');
    });
    it('a notice with no role on a schedule says "Pick a role to tell."; with a role it is fine', () => {
        const bad = checkDoc(valid({ trigger: sched, actions: [{ type: 'send_notice' } as never] }), names).problems.find(p => p.code === 'NO_MEMBER');
        expect(bad?.sentence).toBe('Pick a role to tell.');
        expect(actionPhrase({ type: 'send_notice' } as never, names, true)).toBe('send a notice (pick a role to tell)');
        expect(actionPhrase({ type: 'send_notice', to_role_id: ROLE } as never, names, true)).toBe('send a notice to everyone with Member');
    });
    it('a schedule reads in words; when the reader is in another zone it also gives their clock', () => {
        expect(cronPhrase('0 5 * * *', 'UTC')).toBe('every day at 5:00 AM (UTC)');
        const now = new Date('2026-12-01T00:00:00Z');
        expect(cronPhrase('0 5 * * *', 'UTC', { viewer: 'America/Chicago', now })).toBe('every day at 5:00 AM (UTC), 11:00 PM your time');
        expect(cronPhrase('0 5 * * *', 'UTC', { viewer: 'UTC', now })).toBe('every day at 5:00 AM (UTC)');
    });
});
