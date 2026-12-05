import { describe, it, expect } from 'vitest';
import { AUTOMATION_SCHEMA, AUTOMATION_SCHEMA_V2, validateAutomationV2, type AutomationAction, type AutomationDoc, type AutomationDocV2, type AutomationStep } from '@cipherline/shared';
import {
    LIMIT_WORDS, addCondition, addGroup, addOtherwise, addStep, addTrigger, anchorsOf, asGroupNode, branchDepthOf, builderDoc, canAddAction, canAddCondition, canAddIf,
    canAddTrigger, canWrapInIf, categoryForKind, checkTriggerFirst, countsOf, distinctKinds, followCategory, getAt, groupAllowsSubgroup, groupHeight, groupKids,
    groupModeOf, ifPaths, insertAt, isGroupNode, isNegatedLeaf, joinPath, leafPathOf, liveInfo, liveMap, moveStep, newIfStep, nodeKindOf, parsePath,
    placeProblems, removeAt, removeCondition, removeOtherwise, removeStep, removeTrigger, replaceTrigger, setAt, setGroupMode, setNegated, splitLast,
    triggerKindBlocked, updateAt, v1PathToV2, wrapInIf,
} from './automationTree';

const ROLE = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const ROLE2 = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const v2 = (over: Partial<AutomationDocV2> = {}): AutomationDocV2 => ({
    schema: AUTOMATION_SCHEMA_V2, name: 'T', category: 'welcome', enabled: true, mode: 'test', triggers: [{ kind: 'member_joined' }], steps: [{ type: 'add_role', role_id: ROLE }], ...over,
});
const sched = { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' } as const;
const add = (role = ROLE): AutomationAction => ({ type: 'add_role', role_id: role });
const alert: AutomationStep = { type: 'alert_mods' };

describe('paths', () => {
    it('parses and joins the validator\'s own paths', () => {
        expect(parsePath('steps[1].then[0].role_id')).toEqual(['steps', 1, 'then', 0, 'role_id']);
        expect(joinPath(['when', 'all', 2, 'not'])).toBe('when.all[2].not');
        expect(splitLast('steps[1].then[3]')).toEqual({ list: 'steps[1].then', index: 3 });
        expect(splitLast('when')).toBeNull();
    });
    it('reads, writes, removes and inserts without touching the original', () => {
        const d = v2({ steps: [add(), alert] });
        expect(getAt(d, 'steps[1].type')).toBe('alert_mods');
        expect(getAt(d, 'steps[9].type')).toBeUndefined();
        const set = setAt(d, 'steps[0].role_id', ROLE2);
        expect(getAt(set, 'steps[0].role_id')).toBe(ROLE2);
        expect(getAt(d, 'steps[0].role_id')).toBe(ROLE);
        expect(updateAt(d, 'name', v => `${v}!`).name).toBe('T!');
        expect(removeAt(d, 'steps[0]').steps).toEqual([alert]);
        expect(removeAt({ a: 1, b: 2 }, 'b')).toEqual({ a: 1 });
        expect(insertAt(d, 'steps', 1, { type: 'kick' }).steps.map(s => s.type)).toEqual(['add_role', 'kick', 'alert_mods']);
        expect(d.steps).toHaveLength(2);
    });
});

describe('condition nodes', () => {
    it('reads groups, negations and leaves the way the validator does', () => {
        expect(nodeKindOf({ all: [] })).toBe('all');
        expect(nodeKindOf({ any: [] })).toBe('any');
        expect(nodeKindOf({ not: { type: 'has_role', role_id: ROLE } })).toBe('not');
        expect(nodeKindOf({ type: 'has_role', role_id: ROLE })).toBe('leaf');
        expect(nodeKindOf({ all: [], any: [] })).toBe('bad');
        expect(isGroupNode({ any: [{ type: 'has_role', role_id: ROLE }] })).toBe(true);
        expect(isNegatedLeaf({ not: { type: 'has_role', role_id: ROLE } })).toBe(true);
        expect(isNegatedLeaf({ not: { all: [] } })).toBe(false);
        expect(groupModeOf({ any: [] })).toBe('any');
        expect(groupModeOf(undefined)).toBe('all');
        expect(groupKids({ all: [1, 2] })).toEqual([1, 2]);
        expect(groupHeight({ all: [{ any: [{ not: { type: 'x' } }] }] })).toBe(3);
    });
    it('draws a single condition as a group of one, unless that breaks the depth limit', () => {
        const leaf = { type: 'has_role', role_id: ROLE } as const;
        expect(asGroupNode(leaf)).toEqual({ all: [leaf] });
        expect(asGroupNode({ not: leaf })).toEqual({ all: [{ not: leaf }] });
        const deep = { not: { any: [{ not: leaf }] } };
        expect(asGroupNode(deep as never)).toBe(deep);
    });
    it('opens a v1 document as v2 with its conditions in one All group, and a bare v2 leaf as a group', () => {
        const v1: AutomationDoc = { schema: AUTOMATION_SCHEMA, name: 'A', category: 'welcome', enabled: true, mode: 'on', trigger: { kind: 'member_joined' }, conditions: [{ type: 'has_role', role_id: ROLE }], actions: [add()] };
        const b = builderDoc(v1);
        expect(b).toMatchObject({ schema: AUTOMATION_SCHEMA_V2, triggers: [{ kind: 'member_joined' }], when: { all: [{ type: 'has_role', role_id: ROLE }] }, steps: [add()] });
        const bare = builderDoc(v2({ when: { type: 'has_role', role_id: ROLE }, steps: [{ type: 'if', if: { not: { type: 'lacks_role', role_id: ROLE } }, then: [add()] }] }));
        expect(bare.when).toEqual({ all: [{ type: 'has_role', role_id: ROLE }] });
        expect((bare.steps[0] as { if: unknown }).if).toEqual({ all: [{ not: { type: 'lacks_role', role_id: ROLE } }] });
        // A private copy: editing it never edits what was loaded.
        b.name = 'changed';
        expect(v1.name).toBe('A');
    });
});

describe('triggers', () => {
    it('allows five, one schedule, and no second copy of a trigger with nothing to set', () => {
        const five = v2({ triggers: [{ kind: 'member_joined' }, { kind: 'member_verified' }, { kind: 'rules_accepted' }, sched, { kind: 'call_started' }] });
        expect(canAddTrigger(five)).toEqual({ ok: false, reason: LIMIT_WORDS.triggers });
        expect(canAddTrigger(v2())).toEqual({ ok: true });
        const withSched = v2({ triggers: [{ kind: 'member_joined' }, sched] });
        expect(triggerKindBlocked(withSched, 'schedule', -1)).toBe(LIMIT_WORDS.oneSchedule);
        expect(triggerKindBlocked(withSched, 'schedule', 1)).toBeNull();
        expect(triggerKindBlocked(withSched, 'member_joined', -1)).toBe(LIMIT_WORDS.already);
        expect(triggerKindBlocked(withSched, 'role_added', -1)).toBeNull();
    });
    it('the group follows the first trigger when it was following it, and moves when the server would refuse it', () => {
        expect(addTrigger(v2(), sched).category).toBe('welcome');
        expect(replaceTrigger(v2(), 0, sched).category).toBe('schedule');
        expect(addTrigger(v2({ category: 'welcome' }), { kind: 'activity_threshold', metric: 'messages', at: 5 }).category).toBe('roles');
        expect(followCategory(v2(), v2({ category: 'protect' })).category).toBe('protect');
        expect(categoryForKind('report_filed')).toBe('notify');
    });
    it('the last trigger cannot be removed', () => {
        const one = v2();
        expect(removeTrigger(one, 0)).toBe(one);
        expect(removeTrigger(v2({ triggers: [{ kind: 'member_joined' }, sched] }), 0).triggers).toEqual([sched]);
    });
    it('lists each trigger kind once', () => {
        expect(distinctKinds(v2({ triggers: [{ kind: 'role_added', role_id: ROLE }, { kind: 'role_added', role_id: ROLE2 }, sched] }))).toEqual(['role_added', 'schedule']);
    });
});

describe('limits', () => {
    const tenActions = v2({ steps: Array.from({ length: 10 }, () => alert) });
    it('counts conditions, Ifs and actions over every path', () => {
        const d = v2({ when: { all: [{ type: 'has_role', role_id: ROLE }] }, steps: [{ type: 'if', if: { any: [{ type: 'has_role', role_id: ROLE2 }, { not: { type: 'lacks_role', role_id: ROLE } }] }, then: [add()], else: [alert, alert] }] });
        expect(countsOf(d)).toEqual({ triggers: 1, leaves: 3, ifs: 1, actions: 3 });
    });
    it('an action list stops at 10 steps, and the whole automation at 10 actions', () => {
        expect(canAddAction(tenActions, 'steps')).toEqual({ ok: false, reason: LIMIT_WORDS.actions });
        const nine = v2({ steps: [{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: Array.from({ length: 9 }, () => alert) }] });
        expect(canAddAction(nine, 'steps')).toEqual({ ok: true });
        expect(canAddAction(nine, 'steps[0].then')).toEqual({ ok: true });
    });
    it('an If can sit inside one other If, there are at most five, and one needs room for a condition', () => {
        expect(branchDepthOf('steps')).toBe(0);
        expect(branchDepthOf('steps[0].then[1].else')).toBe(2);
        expect(canAddIf(v2(), 'steps[0].then')).toEqual({ ok: true });
        expect(canAddIf(v2(), 'steps[0].then[0].else')).toEqual({ ok: false, reason: LIMIT_WORDS.branchDepth });
        const ifStep = { type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [alert] } as AutomationStep;
        expect(canAddIf(v2({ steps: [ifStep, ifStep, ifStep, ifStep, ifStep] }), 'steps')).toEqual({ ok: false, reason: LIMIT_WORDS.ifs });
        const tenConds = v2({ when: { all: Array.from({ length: 10 }, () => ({ type: 'has_role', role_id: ROLE })) } });
        expect(canAddIf(tenConds, 'steps')).toEqual({ ok: false, reason: LIMIT_WORDS.ifNeedsCondition });
        expect(canAddCondition(tenConds)).toEqual({ ok: false, reason: LIMIT_WORDS.conditions });
        expect(canWrapInIf(tenConds, 'steps[0]')).toBe(false);
        expect(canWrapInIf(v2(), 'steps[0]')).toBe(true);
    });
    it('sub-groups go only at the top of a condition', () => {
        expect(groupAllowsSubgroup('when')).toBe(true);
        expect(groupAllowsSubgroup('steps[0].then[1].if')).toBe(true);
        expect(groupAllowsSubgroup('when.all[0]')).toBe(false);
    });
});

describe('which triggers can reach a point', () => {
    const mixed = v2({
        triggers: [{ kind: 'member_joined' }, sched],
        steps: [alert, { type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }, { type: 'has_role', role_id: ROLE }] }, then: [add()], else: [alert] }],
    });
    it('follows the validator: "which trigger" narrows the rest of an All group and the Then; the Otherwise gets what is left', () => {
        const m = liveMap(mixed);
        expect([...m.get('steps')!]).toEqual(['member_joined', 'schedule']);
        expect([...m.get('steps[1].if.all[1]')!]).toEqual(['member_joined']);
        expect([...m.get('steps[1].then')!]).toEqual(['member_joined']);
        expect([...m.get('steps[1].else')!].sort()).toEqual(['member_joined', 'schedule']);
        expect(validateAutomationV2(mixed).ok).toBe(true);
    });
    it('a missing Otherwise still says what would reach it', () => {
        const d = v2({ triggers: [{ kind: 'member_joined' }, sched], steps: [{ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['schedule'] }] }, then: [alert] }] });
        expect([...liveMap(d).get('steps[0].else')!]).toEqual(['member_joined']);
    });
    it('says what a set of triggers allows', () => {
        expect(liveInfo(new Set(['member_joined', 'schedule']))).toMatchObject({ allMember: false, someMember: true, allVoiceCall: false, someVoiceCall: false });
        expect(liveInfo(new Set(['voice_joined']))).toMatchObject({ allMember: true, allVoiceCall: true, allVoiceJoined: true });
        expect(liveInfo(new Set())).toMatchObject({ allMember: false, someMember: false });
    });
});

describe('condition edits', () => {
    const leaf = { type: 'has_role', role_id: ROLE } as const;
    it('the first condition creates the gate; the next ones join its group', () => {
        const a = addCondition(v2(), 'when', leaf);
        expect(a).toEqual({ doc: expect.objectContaining({ when: { all: [leaf] } }), path: 'when.all[0]' });
        const b = addCondition(a.doc, 'when', { type: 'lacks_role', role_id: ROLE2 });
        expect(b.path).toBe('when.all[1]');
        expect(groupKids(b.doc.when)).toHaveLength(2);
    });
    it('a sub-group reads the other way round from its parent', () => {
        const a = addGroup(addCondition(v2(), 'when', leaf).doc, 'when');
        expect(a.path).toBe('when.all[1]');
        expect(getAt(a.doc, 'when.all[1]')).toEqual({ any: [] });
        expect(addGroup(v2(), 'when')).toEqual({ doc: expect.objectContaining({ when: { all: [{ any: [] }] } }), path: 'when.all[0]' });
    });
    it('removing the last condition of a sub-group removes it, and of the gate removes the gate; an If keeps its group', () => {
        const withSub = { ...v2(), when: { all: [leaf, { any: [leaf] }] } } as AutomationDocV2;
        expect(removeCondition(withSub, 'when.all[1].any[0]').when).toEqual({ all: [leaf] });
        expect(removeCondition(v2({ when: { all: [leaf] } }), 'when.all[0]').when).toBeUndefined();
        const inIf = v2({ steps: [{ type: 'if', if: { all: [leaf] }, then: [alert] }] });
        expect(getAt(removeCondition(inIf, 'steps[0].if.all[0]'), 'steps[0].if')).toEqual({ all: [] });
    });
    it('switches All / Any and "doesn\'t" without losing the condition', () => {
        const d = v2({ when: { all: [leaf] } });
        expect(setGroupMode(d, 'when', 'any').when).toEqual({ any: [leaf] });
        expect(setGroupMode(d, 'when', 'all')).toBe(d);
        const neg = setNegated(d, 'when.all[0]', true);
        expect(neg.when).toEqual({ all: [{ not: leaf }] });
        expect(leafPathOf(neg, 'when.all[0]')).toBe('when.all[0].not');
        expect(setNegated(neg, 'when.all[0]', false).when).toEqual({ all: [leaf] });
        expect(validateAutomationV2(neg).ok).toBe(true);
    });
    it('checks "which trigger" first, only in an All list', () => {
        const d = v2({ triggers: [{ kind: 'member_joined' }, sched], steps: [{ type: 'if', if: { all: [leaf] }, then: [alert] }] });
        const fixed = checkTriggerFirst(d, 'steps[0].if.all[0]', ['member_joined']);
        expect(getAt(fixed, 'steps[0].if')).toEqual({ all: [{ type: 'trigger_is', kinds: ['member_joined'] }, leaf] });
        expect(validateAutomationV2(fixed).ok).toBe(true);
        const any = v2({ steps: [{ type: 'if', if: { any: [leaf] }, then: [alert] }] });
        expect(checkTriggerFirst(any, 'steps[0].if.any[0]', ['member_joined'])).toBe(any);
    });
});

describe('step edits', () => {
    it('adds, moves and removes steps, returning where they went', () => {
        const a = addStep(v2(), 'steps', alert);
        expect(a.path).toBe('steps[1]');
        const m = moveStep(a.doc, 'steps[1]', -1);
        expect(m.path).toBe('steps[0]');
        expect(m.doc.steps.map(s => s.type)).toEqual(['alert_mods', 'add_role']);
        expect(moveStep(m.doc, 'steps[0]', -1).doc).toBe(m.doc);
        expect(removeStep(m.doc, 'steps[0]').steps).toEqual([add()]);
    });
    it('a new If starts on "which trigger" with NOTHING ticked when there are several, else empty', () => {
        expect(newIfStep(v2())).toEqual({ type: 'if', if: { all: [] }, then: [] });
        expect(newIfStep(v2({ triggers: [sched, { kind: 'member_joined' }] }))).toEqual({ type: 'if', if: { all: [{ type: 'trigger_is', kinds: [] }] }, then: [] });
    });
    it('adds and removes "Otherwise"', () => {
        const d = v2({ steps: [{ type: 'if', if: { all: [{ type: 'has_role', role_id: ROLE }] }, then: [alert] }] });
        const e = addOtherwise(d, 'steps[0]');
        expect(getAt(e, 'steps[0].else')).toEqual([]);
        expect(getAt(removeOtherwise(e, 'steps[0]'), 'steps[0]')).not.toHaveProperty('else');
    });
    it('wraps a step in "If it was …" so a member step under mixed triggers becomes valid', () => {
        const d = v2({ triggers: [{ kind: 'member_joined' }, sched], steps: [add()] });
        expect(validateAutomationV2(d).ok).toBe(false);
        const w = wrapInIf(d, 'steps[0]', ['member_joined']);
        expect(w.path).toBe('steps[0]');
        expect(w.doc.steps[0]).toEqual({ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }] }, then: [add()] });
        expect(validateAutomationV2(w.doc).ok).toBe(true);
    });
    it('numbers Ifs depth first, Then before Otherwise', () => {
        const inner = { type: 'if', if: { all: [] }, then: [alert] } as AutomationStep;
        const d = v2({ steps: [{ type: 'if', if: { all: [] }, then: [inner], else: [inner] }, inner] });
        expect(ifPaths(d)).toEqual(['steps[0]', 'steps[0].then[0]', 'steps[0].else[0]', 'steps[1]']);
    });
});

describe('where a problem is shown', () => {
    it('maps v1 paths from the API onto the builder\'s v2 paths', () => {
        expect(v1PathToV2('trigger.cron')).toBe('triggers[0].cron');
        expect(v1PathToV2('trigger')).toBe('triggers[0]');
        expect(v1PathToV2('conditions[2].days')).toBe('when.all[2].days');
        expect(v1PathToV2('conditions')).toBe('when');
        expect(v1PathToV2('actions[0].role_id')).toBe('steps[0].role_id');
        expect(v1PathToV2('actions')).toBe('steps');
        expect(v1PathToV2('steps[1].then[0]')).toBe('steps[1].then[0]');
        expect(v1PathToV2('triggers[1]')).toBe('triggers[1]');
    });
    it('puts each problem on the deepest block that drew it, and the rest under "other"', () => {
        const d = v2({ when: { all: [{ not: { type: 'has_role', role_id: '' } }] }, steps: [{ type: 'if', if: { all: [] }, then: [add('')] }] });
        const anchors = anchorsOf(d);
        expect(anchors).toEqual(expect.arrayContaining(['name', 'triggers', 'triggers[0]', 'when', 'when.all[0]', 'when.all[0].not', 'steps', 'steps[0]', 'steps[0].if', 'steps[0].then', 'steps[0].then[0]']));
        const placed = placeProblems([
            { path: 'when.all[0].not.role_id' }, { path: 'steps[0].if.all' }, { path: 'steps[0].then[0].role_id' }, { path: 'steps' }, { path: 'mode' }, { path: 'steps[10]' },
        ], anchors);
        expect(placed.get('when.all[0].not')).toHaveLength(1);
        expect(placed.get('steps[0].if')).toHaveLength(1);
        expect(placed.get('steps[0].then[0]')).toHaveLength(1);
        expect(placed.get('steps')).toHaveLength(2);
        expect(placed.get('other')).toEqual([{ path: 'mode' }]);
    });
});
