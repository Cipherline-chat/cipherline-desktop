import { describe, it, expect } from 'vitest';
import { AUTOMATION_SCHEMA_V2, Permissions, storedForm, toV2, validateAutomationV2, type AutomationDocV2, type AutomationStep } from '@cipherline/shared';
import {
    actionOptionsAt, checkDoc, clockLabel, conditionOptionsAt, conditionPhrase, duplicateDoc, estimateSections, guidanceFor, isConditionPath, isDirty, isLiveCode,
    kindPhrase, newDoc, newLeaf, nodePhrase, optionLabel, pathArea, planWords, problemSentence, problemsFromError, problemsFromIssues, roleProblems, rowSummary,
    senseLabels, sentence, setField, stepPathOf, stepsPhrase, triggerKindChoices, triggerOptionsFor, windowNote,
} from './automationBuilderModel';
import { codeWords, namesFrom, type RoleLite } from './automationsModel';
import { builderDoc, liveInfo, wrapInIf } from './automationTree';

const ROLE = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const ROLE2 = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '4d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6b';
const role = (over: Partial<RoleLite> = {}): RoleLite => ({ role_id: ROLE, name: 'Member', position: 1, permissions: '0', is_everyone: false, ...over });
const names = namesFrom([role(), role({ role_id: ROLE2, name: 'Mods', permissions: String(Permissions.KICK_MEMBERS) })], [{ channel_id: CH, name: 'general', kind: 'text' }]);
const sched = { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' } as const;
const v2 = (over: Partial<AutomationDocV2> = {}): AutomationDocV2 => ({
    schema: AUTOMATION_SCHEMA_V2, name: 'T', category: 'welcome', enabled: true, mode: 'test', triggers: [{ kind: 'member_joined' }], steps: [{ type: 'add_role', role_id: ROLE }], ...over,
});
const add = (r = ROLE): AutomationStep => ({ type: 'add_role', role_id: r });
const alert: AutomationStep = { type: 'alert_mods' };
const mixed = (steps: AutomationStep[], when?: AutomationDocV2['when']) => v2({ triggers: [{ kind: 'member_joined' }, sched], steps, ...(when ? { when } : {}) });

describe('options at a point of a v2 automation', () => {
    it('a member step under mixed triggers is usable but marked, under no member trigger it is blocked with the reason', () => {
        const some = actionOptionsAt(liveInfo(new Set(['member_joined', 'schedule'])));
        const give = some.find(o => o.id === 'add_role')!;
        expect(give).toMatchObject({ available: true, partial: true });
        expect(optionLabel(give, true)).toBe('Give a role (not for every trigger)');
        const none = actionOptionsAt(liveInfo(new Set(['schedule']))).find(o => o.id === 'add_role')!;
        expect(none).toMatchObject({ available: false, blockedReason: codeWords('NO_MEMBER') });
        expect(optionLabel(none)).toBe('Give a role (not with this trigger)');
        expect(optionLabel(none, true)).toBe('Give a role (not with these triggers)');
        expect(optionLabel(actionOptionsAt(liveInfo(new Set(['member_joined']))).find(o => o.id === 'add_role')!)).toBe('Give a role');
    });
    it('a voice-linked role needs every trigger to be "joins voice", and says how when only some are', () => {
        const toggle = (k: string[]) => actionOptionsAt(liveInfo(new Set(k as never[]))).find(o => o.id === 'add_role')!.fields.find(f => f.key === 'while_in_voice')!;
        expect(toggle(['voice_joined']).blocked).toBeUndefined();
        expect(toggle(['voice_joined', 'member_joined']).blocked).toMatch(/If it was someone joins voice/);
        expect(toggle(['member_joined']).blocked).toBe(codeWords('VOICE_LINKED_TRIGGER'));
    });
    it('offers the new conditions, and "which trigger" only with two or more different triggers', () => {
        const choices = [{ value: 'member_joined', label: 'Someone joins' }, { value: 'schedule', label: 'The schedule' }];
        const ids = conditionOptionsAt(liveInfo(new Set(['member_joined', 'schedule'])), choices).map(o => o.id);
        expect(ids).toEqual(expect.arrayContaining(['time_between', 'day_of_week', 'activity_at_least', 'trigger_is']));
        const one = conditionOptionsAt(liveInfo(new Set(['member_joined'])), choices.slice(0, 1)).find(o => o.id === 'trigger_is')!;
        expect(one).toMatchObject({ available: false, blockedReason: 'This needs two or more different triggers in the When list.' });
        const time = conditionOptionsAt(liveInfo(new Set(['schedule'])), []).find(o => o.id === 'time_between')!;
        expect(time.available).toBe(true);
        expect(time.note?.({ from: '22:00', to: '06:00' })).toBe('Overnight: from 10:00 PM until 6:00 AM the next day.');
        expect(conditionOptionsAt(liveInfo(new Set(['schedule'])), []).find(o => o.id === 'activity_at_least')!.available).toBe(false);
    });
    it('trigger choices: one schedule, no second "someone joins"', () => {
        const d = v2({ triggers: [{ kind: 'member_joined' }, sched] });
        const opts = triggerOptionsFor(d, -1);
        expect(optionLabel(opts.find(o => o.id === 'schedule')!)).toBe('On a schedule (only one schedule)');
        expect(optionLabel(opts.find(o => o.id === 'member_joined')!)).toBe('Someone joins (already in the list)');
        expect(opts.find(o => o.id === 'role_added')!.available).toBe(true);
        expect(triggerOptionsFor(d, 1).find(o => o.id === 'schedule')!.available).toBe(true);
    });
});

describe('new conditions and their wording', () => {
    it('start with sensible values in the viewer\'s zone, and the validator accepts them', () => {
        expect(newLeaf('time_between', { tz: 'America/Chicago' })).toEqual({ type: 'time_between', from: '09:00', to: '17:00', tz: 'America/Chicago' });
        expect(newLeaf('day_of_week')).toEqual({ type: 'day_of_week', days: [1, 2, 3, 4, 5], tz: 'UTC' });
        expect(newLeaf('activity_at_least')).toEqual({ type: 'activity_at_least', metric: 'messages', at: 100 });
        expect(newLeaf('trigger_is', { kinds: ['schedule', 'member_joined'] })).toEqual({ type: 'trigger_is', kinds: ['schedule'] });
        expect(newLeaf('has_role')).toEqual({ type: 'has_role', role_id: '' });
        for (const t of ['time_between', 'day_of_week', 'activity_at_least']) {
            expect(validateAutomationV2(v2({ when: { all: [newLeaf(t, { tz: 'UTC' })] } })).ok, t).toBe(true);
        }
    });
    it('every condition reads two ways, and never as a bare NOT', () => {
        for (const t of ['has_role', 'lacks_role', 'account_age_min_days', 'member_age_min_days', 'member_age_max_days', 'channel_is', 'time_between', 'day_of_week', 'activity_at_least', 'trigger_is']) {
            const s = senseLabels(t)!;
            expect(s.yes, t).toBeTruthy();
            expect(s.no).not.toMatch(/\bNOT\b/);
        }
        expect(senseLabels('has_role')).toEqual({ yes: 'They have it', no: 'They don\'t' });
        expect(senseLabels('nope')).toBeNull();
    });
    it('explains a window that wraps past midnight', () => {
        expect(windowNote('09:00', '17:00')).toBe('From 9:00 AM until 5:00 PM.');
        expect(windowNote('22:00', '06:00')).toBe('Overnight: from 10:00 PM until 6:00 AM the next day.');
        expect(windowNote('09:00', '09:00')).toBeNull();
        expect(windowNote('', '06:00')).toBeNull();
        expect(clockLabel('00:05')).toBe('12:05 AM');
        expect(clockLabel('nope')).toBe('nope');
    });
    it('keeps an emptied list of days or triggers, so the check can ask for one', () => {
        expect(setField({ type: 'day_of_week', days: [1] }, 'days', [])).toEqual({ type: 'day_of_week', days: [] });
        expect(setField({ type: 'trigger_is', kinds: ['schedule'] }, 'kinds', [])).toEqual({ type: 'trigger_is', kinds: [] });
    });
    it('reads negated and v2 conditions in words; v1 conditions read exactly as before', () => {
        expect(conditionPhrase({ type: 'has_role', role_id: ROLE }, names)).toBe('they have Member');
        expect(conditionPhrase({ type: 'has_role', role_id: ROLE }, names, { negated: true })).toBe('they do not have Member');
        expect(conditionPhrase({ type: 'lacks_role', role_id: ROLE }, names, { negated: true })).toBe('they have Member');
        expect(conditionPhrase({ type: 'account_age_min_days', days: 7 }, names, { negated: true })).toBe('their account is newer than 7 days');
        expect(conditionPhrase({ type: 'member_age_max_days', days: 3 }, names, { negated: true })).toBe('they joined more than 3 days ago');
        expect(conditionPhrase({ type: 'channel_is', channel_ids: [CH] }, names, { negated: true })).toBe('it does not happen in general');
        expect(conditionPhrase({ type: 'time_between', from: '22:00', to: '06:00', tz: 'UTC' }, names)).toBe('it is between 10:00 PM and 6:00 AM overnight (UTC)');
        expect(conditionPhrase({ type: 'time_between', from: '09:00', to: '17:00', tz: 'UTC' }, names, { negated: true })).toBe('it is not between 9:00 AM and 5:00 PM (UTC)');
        expect(conditionPhrase({ type: 'day_of_week', days: [5, 1, 2, 3, 4], tz: 'UTC' }, names)).toBe('it is a weekday (UTC)');
        expect(conditionPhrase({ type: 'day_of_week', days: [0, 6], tz: 'UTC' }, names)).toBe('it is a weekend day (UTC)');
        expect(conditionPhrase({ type: 'day_of_week', days: [1, 3], tz: 'UTC' }, names, { negated: true })).toBe('it is not a Monday or Wednesday (UTC)');
        expect(conditionPhrase({ type: 'activity_at_least', metric: 'voice_hours', at: 2 }, names, { negated: true })).toBe('they have fewer than 2 hours in voice');
        expect(conditionPhrase({ type: 'trigger_is', kinds: ['member_joined', 'schedule'] }, names)).toBe('it was “someone joins” or “the schedule”');
    });
});

describe('the sentence of a v2 automation', () => {
    it('a simple v2 document reads exactly like its v1 form', () => {
        const v1 = { ...newDoc(), name: 'W', conditions: [{ type: 'lacks_role' as const, role_id: ROLE2 }], actions: [add() as never, { type: 'alert_mods' as const }] };
        expect(sentence(toV2(v1), names)).toBe(sentence(v1, names));
        expect(sentence(builderDoc(newDoc()), names)).toBe('When someone joins, give them a role.');
    });
    it('names every trigger, groups with brackets, "doesn\'t", and If / Otherwise', () => {
        const d = mixed([{ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }] }, then: [add()], else: [alert] }],
            { all: [{ not: { type: 'has_role', role_id: ROLE2 } }, { any: [{ type: 'day_of_week', days: [0, 6], tz: 'UTC' }, { type: 'time_between', from: '22:00', to: '06:00', tz: 'UTC' }] }] });
        expect(sentence(d, names)).toBe('When someone joins or every day at 9:00 AM (UTC), if they do not have Mods and (it is a weekend day (UTC) or it is between 10:00 PM and 6:00 AM overnight (UTC)), if it was “someone joins”, give them Member (otherwise alert the moderators).');
    });
    it('reads an empty If and a nested If', () => {
        const kind = (k: string) => k;
        expect(nodePhrase({ all: [] }, names, kind)).toBe('a condition you still need to pick');
        const nested: AutomationStep[] = [{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [{ type: 'if', if: { any: [{ type: 'lacks_role', role_id: ROLE2 }] }, then: [alert] }] }];
        expect(stepsPhrase(nested, names, kind)).toBe('if they have Member, if they do not have Mods, alert the moderators');
        expect(stepsPhrase([], names, kind)).toBe('do nothing yet');
        // An If that more words follow is bracketed, so they never read as part of it.
        expect(stepsPhrase([{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [alert] }, add()], names, kind))
            .toBe('(if they have Member, alert the moderators), then give them Member');
        expect(stepsPhrase([{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [{ type: 'if', if: { all: [{ type: 'lacks_role', role_id: ROLE2 }] }, then: [alert] }], else: [add()] }], names, kind))
            .toBe('if they have Member, (if they do not have Mods, alert the moderators) (otherwise give them Member)');
    });
    it('a trigger kind in words: its own trigger when it is the only one of its kind', () => {
        const d = v2({ triggers: [{ kind: 'role_added', role_id: ROLE }, { kind: 'role_removed', role_id: ROLE }, { kind: 'role_removed', role_id: ROLE2 }, sched] });
        expect(kindPhrase(d, 'role_added', names)).toBe('someone gets Member');
        expect(kindPhrase(d, 'role_removed', names)).toBe('someone loses a role');
        expect(kindPhrase(d, 'schedule', names)).toBe('the schedule');
        expect(triggerKindChoices(d, names)).toEqual([
            { value: 'role_added', label: 'Someone gets Member' }, { value: 'role_removed', label: 'Someone loses a role' }, { value: 'schedule', label: 'The schedule' },
        ]);
    });
});

describe('the live check of a v2 automation', () => {
    it('places v2 paths in their area and says the v2 limits', () => {
        expect(pathArea('triggers[1].cron')).toEqual({ area: 'when', index: 1 });
        expect(pathArea('when.all[2]')).toEqual({ area: 'if', index: 2 });
        expect(pathArea('steps[3].then[0]')).toEqual({ area: 'then', index: 3 });
        expect(problemSentence('CONDITIONS', 'x', undefined, true)).toMatch(/up to 10 conditions in all, counting the ones inside Ifs/);
        expect(problemSentence('ACTIONS', 'An automation can have at most 10 actions in all.', undefined, true)).toMatch(/up to 10 things in all, counting every path/);
        expect(problemSentence('ACTIONS', 'An automation needs at least one action.', undefined, true)).toBe('Add at least one thing for it to do.');
        expect(problemSentence('CONDITIONS', 'x')).toBe(codeWords('CONDITIONS'));
    });
    it('knows which step and which condition a path belongs to', () => {
        expect(stepPathOf('steps[1].then[0].role_id')).toBe('steps[1].then[0]');
        expect(stepPathOf('steps[1].if.all[0]')).toBeNull();
        expect(isConditionPath('when.all[0]')).toBe(true);
        expect(isConditionPath('steps[0].if.any[1].not')).toBe(true);
        expect(isConditionPath('steps[0].then[0]')).toBe(false);
    });
    it('says the amount codes by the step they are on, inside an If too', () => {
        const d = v2({ steps: [{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [{ type: 'timeout', seconds: 5 }] }] });
        const p = problemsFromIssues([{ path: 'steps[0].then[0].seconds', code: 'SECONDS', message: 'raw' }], d);
        expect(p[0]).toMatchObject({ area: 'then', index: 0, sentence: 'A time-out lasts from 1 minute to 28 days.' });
    });
    it('finds a powerful role inside an If, by its own path', () => {
        const d = v2({ steps: [alert, { type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [add(ROLE2)] }] });
        expect(roleProblems(d, [role(), role({ role_id: ROLE2, name: 'Mods', permissions: String(Permissions.KICK_MEMBERS) })]))
            .toEqual([expect.objectContaining({ path: 'steps[1].then[0].role_id', code: 'ROLE_DANGEROUS' })]);
    });
    it('a member action under mixed triggers says which trigger has nobody, and offers "Put this inside If it was …"', () => {
        const d = mixed([add()]);
        const c = checkDoc(d, names);
        const p = c.problems.find(x => x.code === 'NO_MEMBER')!;
        expect(p.sentence).toBe('“the schedule” is not about one member, so this has nobody to act on then.');
        expect(p.fix).toEqual({ kind: 'wrap_if', label: 'Put this inside “If it was someone joins”', kinds: ['member_joined'], at: 'steps[0]' });
        const fixed = wrapInIf(d, p.fix!.at, p.fix!.kinds).doc;
        expect(checkDoc(fixed, names).problems).toEqual([]);
    });
    it('when the If cannot be added, the sentence says what to do instead', () => {
        const ifs = Array.from({ length: 5 }, () => ({ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['schedule'] }] }, then: [alert] }) as AutomationStep);
        const p = checkDoc(mixed([...ifs, add()]), names).problems.find(x => x.code === 'NO_MEMBER')!;
        expect(p.fix).toBeUndefined();
        expect(p.sentence).toMatch(/Put it inside “If it was someone joins”\.$/);
    });
    it('a member condition inside an If gets "check which trigger first"; under "Only if" it is told to move into an If', () => {
        const inIf = mixed([{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [alert] }]);
        const p = checkDoc(inIf, names).problems.find(x => x.code === 'NO_MEMBER')!;
        expect(p.fix).toMatchObject({ kind: 'check_first', label: 'Check “it was someone joins” first', at: 'steps[0].if.all[0]' });
        const gate = checkDoc(mixed([alert], { all: [{ not: { type: 'has_role', role_id: ROLE } }] }), names).problems.find(x => x.code === 'NO_MEMBER')!;
        expect(gate.fix).toBeUndefined();
        expect(gate.sentence).toMatch(/“Only if” applies to every trigger, so put this in an If under Then instead: “If it was someone joins”\./);
    });
    it('only guides when some triggers work: with none it is the plain sentence', () => {
        const d = v2({ triggers: [{ kind: 'report_filed' }], steps: [add()] });
        const p = checkDoc(d, names).problems.find(x => x.code === 'NO_MEMBER')!;
        expect(p.sentence).toBe(codeWords('NO_MEMBER'));
        expect(guidanceFor(d, { ...p, code: 'ROLE_ID' }, names)).toEqual({ ...p, code: 'ROLE_ID' });
    });
    it('shows choice problems at once and waits for Save with the "fill it in" ones', () => {
        for (const c of ['NO_MEMBER', 'ONE_SCHEDULE', 'UNREACHABLE', 'TRIGGER_IS_NOT_A_TRIGGER', 'ROLE_DANGEROUS', 'TIME_EMPTY']) expect(isLiveCode(c), c).toBe(true);
        for (const c of ['NAME', 'ROLE_ID', 'STEPS', 'GROUP_EMPTY', 'DAYS_OF_WEEK', 'TRIGGER_IS']) expect(isLiveCode(c), c).toBe(false);
    });
    it('an If with no trigger ticked yet asks for a trigger, not the can-never-happen error; a real contradiction still shows it', () => {
        const unpicked = v2({ steps: [{ type: 'if', if: { type: 'trigger_is', kinds: [] }, then: [add()] }] });
        const codes = (d: AutomationDocV2) => checkDoc(d, names).problems.map(p => p.code);
        expect(codes(unpicked)).toEqual(['TRIGGER_IS']);
        expect(checkDoc(unpicked, names).canSave).toBe(false);
        expect(codes(unpicked)).not.toContain('UNREACHABLE');
        const contradiction = v2({ steps: [{ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }, { not: { type: 'trigger_is', kinds: ['member_joined'] } }] }, then: [add()] }] } as never);
        expect(codes(contradiction)).toContain('UNREACHABLE');
    });
    it('a refused save of a simple automation (sent as v1) lands on the builder\'s v2 step', () => {
        const d = builderDoc(newDoc());
        const e = { response: { status: 400, data: { errors: [{ path: 'actions[0].role_id', code: 'ROLE_NOT_FOUND', message: 'raw' }, { path: 'conditions[1]', code: 'NO_MEMBER', message: 'raw' }] } } };
        expect(problemsFromError(e, d).map(p => p.path)).toEqual(['steps[0].role_id', 'when.all[1]']);
        expect(problemsFromError(e, newDoc()).map(p => p.path)).toEqual(['actions[0].role_id', 'conditions[1]']);
    });
    it('checkDoc on a v2 draft: the sentence, the notes and acting on real people inside an If', () => {
        const d = v2({ mode: 'on', steps: [{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [{ type: 'kick' }] }] });
        const c = checkDoc(d, names);
        expect(c.canSave).toBe(true);
        expect(c.carefulNote).toMatch(/real people/);
        expect(c.summary).toBe('When someone joins, if they have Member, remove them from the server (they can rejoin with an invite).');
    });
    it('dirty and duplicate work on either version', () => {
        expect(isDirty(v2(), v2())).toBe(false);
        expect(isDirty(v2(), v2({ name: 'x' }))).toBe(true);
        expect(duplicateDoc(v2({ mode: 'on', enabled: false }))).toMatchObject({ schema: AUTOMATION_SCHEMA_V2, name: 'T copy', mode: 'test', enabled: true });
    });
});

describe('the list, Simulate and Try in words', () => {
    it('one line per automation: several triggers named, branches said as paths; v1 unchanged', () => {
        expect(rowSummary({ ...newDoc(), actions: [add() as never] }, names)).toBe('When someone joins. Give Member.');
        expect(rowSummary(mixed([{ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }] }, then: [add()] }, alert]), names))
            .toBe('When someone joins or every day at 9:00 AM (UTC). Sometimes give Member, then tell the moderators.');
        expect(rowSummary(v2({ steps: [add(), { type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE2 }] }, then: [alert], else: [{ type: 'kick' }] }] }), names))
            .toBe('When someone joins. Give Member, then one of 2 paths.');
        expect(rowSummary(mixed([alert]), names)).toBe('When someone joins or every day at 9:00 AM (UTC). Tell the moderators.');
        expect(rowSummary(mixed([alert]), names)).not.toMatch(/multi/);
    });
    it('Simulate per trigger with several triggers; one trigger or an older API reads as before', () => {
        const d = mixed([alert]);
        const r = { dry_run: true, problems: [], estimates: [
            { trigger: 'member_joined', joins_last_7_days: 4, would_match: 4 },
            { trigger: 'schedule', next_runs: ['2026-12-04T09:00:00Z'], tz: 'UTC' },
        ] };
        const s = estimateSections(d, r, names)!;
        expect(s.map(x => x.title)).toEqual(['Someone joins', 'Every day at 9:00 AM (UTC)']);
        expect(s[0].lines[0]).toMatch(/4 people joined; 4 would have matched/);
        expect(s[1]).toMatchObject({ runs: ['2026-12-04T09:00:00Z'], tz: 'UTC', lines: ['No estimate for this one.'] });
        expect(estimateSections(v2(), { estimates: [{ trigger: 'member_joined' }] }, names)).toBeNull();
        expect(estimateSections(d, { dry_run: true }, names)).toBeNull();
    });
    it('Try: the gate, which way each If went and the actions with their waits, by the builder\'s names', () => {
        const d = mixed([{ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }] }, then: [{ type: 'add_role', role_id: ROLE, delay_s: 600 }], else: [alert] }, { type: 'kick' }],
            { all: [{ type: 'day_of_week', days: [1], tz: 'UTC' }] });
        const w = planWords(d, { trigger_kind: 'member_joined', gate: true, branches: [{ path: 'steps[0]', took: 'then' }], actions: [{ index: 0, path: 'steps[0].then[0]', type: 'add_role', delay_s: 600 }, { index: 2, path: 'steps[1]', type: 'kick' }] }, names, () => 'If 1');
        expect(w.headline).toBe('2 actions would run.');
        expect(w.lines.map(l => l.text)).toEqual([
            '“Only if” passed.',
            'If 1 (it was “someone joins”): yes, so it takes Then.',
            'Wait 10 minutes, then give them Member',
            'Remove them from the server (they can rejoin with an invite)',
        ]);
        const no = planWords(d, { gate: false, branches: [], actions: [] }, names, () => 'If 1');
        expect(no.headline).toBe('Nothing would run.');
        expect(no.lines[0].text).toMatch(/did not pass/);
        const skip = planWords(v2({ steps: [{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [alert] }] }), { gate: true, branches: [{ path: 'steps[0]', took: 'neither' }], actions: [] }, names, () => 'If 1');
        expect(skip.lines.map(l => l.text)).toEqual(['If 1 (they have Member): no, so it skips it.', 'No action would run.']);
        // An action the document no longer has at that path is still said, by its type.
        expect(planWords(v2(), { gate: true, actions: [{ index: 0, path: 'steps[5]', type: 'ban', delay_s: 60 }] }, names, () => '').lines[0].text).toBe('Wait 1 minute, then ban');
    });
    it('Try: a failed Only-if and a failed If name only the part that failed', () => {
        const d = mixed([{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }, { type: 'channel_is', channel_ids: [CH] }] }, then: [alert] }],
            { all: [{ type: 'trigger_is', kinds: ['member_joined'] }, { type: 'has_role', role_id: ROLE }] });
        const gate = planWords(d, { gate: false, stopped_by: { cond: 'has_role', role_id: ROLE }, branches: [], actions: [] }, names, () => 'If 1');
        expect(gate.lines[0].text).toBe('“Only if” did not pass (the member does not have the Member role), so nothing runs.');
        expect(gate.lines[0].text).not.toMatch(/someone joins/i);
        const skip = planWords(d, { gate: true, branches: [{ path: 'steps[0]', took: 'neither', stopped_by: { cond: 'has_role', role_id: ROLE } }], actions: [] }, names, () => 'If 1');
        expect(skip.lines[1].text).toBe('If 1 (the member does not have the Member role): no, so it skips it.');
        // An older API sends no part: the whole rule is read out as before.
        expect(planWords(d, { gate: false, branches: [], actions: [] }, names, () => 'If 1').lines[0].text).toMatch(/someone joins/i);
    });
    it('what is sent for a simple automation built here is the v1 form', () => {
        expect(storedForm(builderDoc({ ...newDoc(), name: 'X' }))).toMatchObject({ schema: 'cipherline.automation/v1', trigger: { kind: 'member_joined' } });
    });
});
