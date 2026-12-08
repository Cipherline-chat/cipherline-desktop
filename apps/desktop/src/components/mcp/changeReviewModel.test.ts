/**
 * "Leave this out" in the AI-change review (docs/plans/mod-phase5c-mcp.md): groups from the dry-run payload, the toggle (never the last group), the
 * counts and the Apply label, which red rows still need a tick, the diff that is shown, and the ids sent with the approval.
 */
import { describe, it, expect } from 'vitest';
import type { Op } from '@cipherline/shared';
import {
    applyBlockedReason, applyCount, applyLabel, effectiveLeftOut, headlineFor, leaveOutIds, leaveOutNotes, opGroup, planModelFor, requiredReds, tickedRequired, toggleLeftOut, viewOf,
    type ReviewGroupId,
} from './changeReviewModel';
import { BATCH_GROUPS } from '../../utils/mcpAssistant/batch';
import type { McpReview } from '../../utils/mcpAssistant/types';

const ops: Op[] = [
    { op: 'create_channel', ref: 'c:a', name: 'announcements', kind: 'text', category: null },
    { op: 'create_role', ref: 'r:h', name: 'Helpers' },
    { op: 'set_safety', level: { from: 'balanced', to: 'strict', applied: 'strict' }, changes: [], rules_text: false, rules_gate: null },
];
const plan = (o: Op[] = ops) => ({ ops: o, left_alone: [], matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} }, counts: { new_roles: 1, new_categories: 0, new_channels: 1, new_automations: 0, new_role_menus: 0, changed: 0, conflicts: 0, blocked: 0 }, warnings: [] });
const review = (payload: Record<string, unknown> = {}, over: Partial<McpReview> = {}): McpReview => ({
    change_set_id: '22222222-2222-4222-8222-222222222222', session_id: 1, client: 'Claude', code: 'K7Q2', server_id: '11111111-1111-4111-8111-111111111111', new_server: false, note: null,
    payload: {
        can_apply: true, problems: [], plan_fingerprint: 'p', title: 'T', server_name: 'Raid Night', plan: plan(), warnings: [],
        filters: [{ text: 'Turn on invite links', kind: 'add', red: false }], words: null, lockdown: { action: 'start', text: 'Start a lockdown' },
        dangerous: ['Role would kick', 'Filter off', 'LOCKDOWN'], dangerous_groups: ['structure', 'filters', 'lockdown'], changes: 5, ...payload,
    },
    fingerprint: 'a'.repeat(64), requested_at: 1, expires_at: 2, seq: 1, replanned: false, item_count: 4, ...over,
});
const none = new Set<ReviewGroupId>();

describe('groups', () => {
    it('are built from the plan (by blueprint part), the filters patch and the lockdown, in a fixed order, with their change and red counts', () => {
        const v = viewOf(review());
        expect(v.groups.map((g) => g.id)).toEqual(['structure', 'safety', 'filters', 'lockdown']);
        expect(v.groups.map((g) => g.changes)).toEqual([2, 1, 1, 1]);
        expect(v.groups.map((g) => g.red)).toEqual([1, 0, 1, 1]);
        expect(v.groups[0].label).toBe('Channels and roles');
        expect(v.groups[2].label).toMatch(/Message filters/);
    });

    it('one group, or a new server, offers nothing to choose', () => {
        expect(viewOf(review({ filters: [], lockdown: null, plan: plan([ops[0]]), dangerous: [], dangerous_groups: [] })).groups).toEqual([]);
        expect(viewOf(review({}, { new_server: true })).groups).toEqual([]);
        expect(viewOf(review({ plan: null, filters: [], lockdown: null, dangerous: [], dangerous_groups: [] })).groups).toEqual([]);
    });

    it('conflicts and blocked rows are not changes and make no group of their own', () => {
        const v = viewOf(review({ plan: plan([ops[0], { op: 'conflict', kind: 'role', ref: 'r:x', name: 'X', message: 'm', fields: [], resolution: 'keep_mine' }, { op: 'blocked', ref: null, reason: 'no' }]), filters: [], lockdown: null, dangerous: [], dangerous_groups: [] }));
        expect(v.groups).toEqual([]);
    });

    it('words alone make the filters group; a missing or mismatched dangerous_groups leaves every red row required', () => {
        const v = viewOf(review({ filters: [], words: { added: ['x'], removed: [], total_after: 1, mode: 'add' }, dangerous_groups: ['structure'] }));
        expect(v.groups.map((g) => g.id)).toContain('filters');
        expect(v.dangerousGroups).toEqual([null, null, null]);
        expect(requiredReds(v, new Set(['structure']))).toEqual([0, 1, 2]);
        expect(viewOf(review({ dangerous_groups: undefined })).dangerousGroups).toEqual([null, null, null]);
        expect(viewOf(review({ dangerous_groups: ['structure', 'nope', 'lockdown'] })).dangerousGroups).toEqual(['structure', null, 'lockdown']);
    });

    it('every planned change belongs to a group (or, for a blocked row, none) and every group id is one the apply understands', () => {
        const all: Op[] = [
            ...ops,
            { op: 'update_role', ref: 'r', id: 'i', name: 'n', fields: [] }, { op: 'set_everyone_permissions', add: [], remove: [], applied: true }, { op: 'create_category', ref: 'k', name: 'n', kind: 'text' },
            { op: 'update_channel', ref: 'c', id: 'i', name: 'n', fields: [] }, { op: 'set_overrides', target: 'channel', ref: 'c', id: null, name: 'n', add: [], change: [], applied_change: true },
            { op: 'set_moderation', sections: [] }, { op: 'publish_rules', rule_ids: [], list_ids: [] }, { op: 'create_automation', ref: 'a', name: 'n' }, { op: 'create_role_menu', ref: 'm', name: 'n' },
            { op: 'set_welcome', channel: null, starting_roles: [], after: 'join' }, { op: 'set_onboarding', questions: 1 }, { op: 'set_logs', mod_log_channel: null }, { op: 'set_sticky_roles' },
            { op: 'set_activity', enabled: true }, { op: 'post_info_card', ref: 'i', channel: 'c', pin: null },
            { op: 'conflict', kind: 'welcome', ref: 'w', name: 'W', message: 'm', fields: [], resolution: 'keep_mine' }, { op: 'conflict', kind: 'moderation', ref: 'w', name: 'W', message: 'm', fields: [], resolution: 'keep_mine' },
            { op: 'conflict', kind: 'channel', ref: 'w', name: 'W', message: 'm', fields: [], resolution: 'keep_mine' },
        ];
        for (const o of all) expect(BATCH_GROUPS as readonly string[]).toContain(opGroup(o));
        expect(opGroup({ op: 'blocked', ref: null, reason: 'x' })).toBeNull();
        expect(new Set(all.map(opGroup))).toEqual(new Set(['structure', 'safety', 'moderation', 'rules', 'automations', 'welcome']));
    });
});

describe('toggle', () => {
    const v = viewOf(review());
    it('leaves a group out and puts it back', () => {
        const a = toggleLeftOut(none, 'filters', v.groups);
        expect([...a]).toEqual(['filters']);
        expect([...toggleLeftOut(a, 'filters', v.groups)]).toEqual([]);
    });
    it('refuses to leave out the LAST remaining group, and ignores a group the review does not have', () => {
        let s = none;
        for (const id of ['structure', 'safety', 'filters'] as const) s = toggleLeftOut(s, id, v.groups);
        expect([...s].sort()).toEqual(['filters', 'safety', 'structure']);
        expect(toggleLeftOut(s, 'lockdown', v.groups).has('lockdown')).toBe(false);
        expect(toggleLeftOut(none, 'welcome', v.groups).size).toBe(0);
    });
    it('does not change the set it was given', () => {
        const s = new Set<ReviewGroupId>(['safety']);
        toggleLeftOut(s, 'filters', v.groups);
        expect([...s]).toEqual(['safety']);
    });
    it('a stale choice is dropped (a group a re-plan removed) and "all of them" is never effective', () => {
        expect([...effectiveLeftOut(new Set<ReviewGroupId>(['welcome', 'safety']), v.groups)]).toEqual(['safety']);
        expect(effectiveLeftOut(new Set<ReviewGroupId>(['structure', 'safety', 'filters', 'lockdown']), v.groups).size).toBe(0);
    });
    it('the ids sent are in the fixed group order, only for groups left out', () => {
        expect(leaveOutIds(new Set<ReviewGroupId>(['lockdown', 'structure']), v.groups)).toEqual(['structure', 'lockdown']);
        expect(leaveOutIds(none, v.groups)).toEqual([]);
    });
});

describe('counts, label, headline', () => {
    const v = viewOf(review());
    it('"Apply N of M groups" and the changes that remain', () => {
        expect(applyCount(v, none)).toEqual({ applied: 4, total: 4, changes: 5, leftOut: 0 });
        expect(applyCount(v, new Set<ReviewGroupId>(['structure', 'lockdown']))).toEqual({ applied: 2, total: 4, changes: 2, leftOut: 2 });
        expect(applyLabel(v, none)).toBe('Apply');
        expect(applyLabel(v, new Set<ReviewGroupId>(['structure']))).toBe('Apply 3 of 4 groups');
    });
    it('the headline follows the count, singular included', () => {
        expect(headlineFor(v, none)).toBe('Claude wants to make 5 changes to Raid Night');
        expect(headlineFor(v, new Set<ReviewGroupId>(['structure', 'safety', 'filters']))).toBe('Claude wants to make 1 change to Raid Night');
    });
    it('never goes below zero when the payload count is smaller than the groups', () => {
        expect(applyCount({ groups: v.groups, changes: 1 }, new Set<ReviewGroupId>(['structure', 'safety']))).toMatchObject({ changes: 0 });
    });
});

describe('red rows follow their group', () => {
    const v = viewOf(review());
    it('a left-out group needs no tick; the rest still do', () => {
        expect(requiredReds(v, none)).toEqual([0, 1, 2]);
        expect(requiredReds(v, new Set<ReviewGroupId>(['lockdown']))).toEqual([0, 1]);
        expect(requiredReds(v, new Set<ReviewGroupId>(['structure', 'filters', 'lockdown']))).toEqual([]);
    });
    it('only ticks of rows that are still required count, and the Apply gate uses that', () => {
        const req = requiredReds(v, new Set<ReviewGroupId>(['lockdown']));
        expect(tickedRequired(req, new Set([2]))).toBe(0);
        expect(tickedRequired(req, new Set([0, 2]))).toBe(1);
        const gate = { visibleForMs: 5000, focused: true, busy: false };
        expect(applyBlockedReason(v, { ...gate, ticked: 0, required: req.length })).toMatch(/^2 changes need your OK/);
        expect(applyBlockedReason(v, { ...gate, ticked: 2, required: req.length })).toBeNull();
        expect(applyBlockedReason(v, { ...gate, ticked: 2 })).toMatch(/^1 change needs your OK/); // default: every red row
    });
});

describe('the diff that is shown is what gets applied', () => {
    const v = viewOf(review());
    it('a left-out group is absent from the plan model; everything stays when nothing is left out', () => {
        expect(planModelFor(v, none)!.adds).toHaveLength(2);
        const m = planModelFor(v, new Set<ReviewGroupId>(['structure']))!;
        expect(m.adds).toHaveLength(0);
        expect(m.changes).toHaveLength(1); // the protection change stays
        expect(planModelFor(viewOf(review({ plan: null })), none)).toBeNull();
    });
    it('notes warn that groups can depend on each other', () => {
        expect(leaveOutNotes(none, v.groups)).toEqual([]);
        expect(leaveOutNotes(new Set<ReviewGroupId>(['structure']), viewOf(review({ plan: plan([...ops, { op: 'set_welcome', channel: null, starting_roles: [], after: 'join' }]) })).groups).join(' ')).toMatch(/apply nothing/);
        expect(leaveOutNotes(new Set<ReviewGroupId>(['structure']), v.groups)).toEqual([]); // nothing kept that could depend on it
    });
});

describe('edits, deletes and member actions (direct group)', () => {
    const direct = [
        { key: 'edit_channel:c', kind: 'edit', text: 'Change #general', lines: ['Topic: “a” → “b”'], red: false },
        { key: 'delete:c', kind: 'delete', text: 'Delete the channel #old and all its messages', lines: [], red: false }, // a payload that forgets the flag: deletes are red anyway
        { key: 'member:m:kick', kind: 'member', text: 'Remove Bob from the server', lines: [], red: true },
        { key: 'x', kind: 'weird', text: 'ignored', lines: [] },
    ];
    const rv = review({ plan: null, filters: [], lockdown: null, direct, dangerous: ['Delete the channel #old', 'Remove Bob'], dangerous_groups: ['direct', 'direct'], changes: 3 });
    it('parses defensively; delete and member rows are always red', () => {
        const v = viewOf(rv);
        expect(v.direct.map((r) => [r.kind, r.red])).toEqual([['edit', false], ['delete', true], ['member', true]]);
        expect(viewOf(review({ direct: 'nope' })).direct).toEqual([]);
        expect(BATCH_GROUPS).toContain('direct');
    });
    it('is a group that can be left out; its red rows then need no tick, and they need one while it stays', () => {
        const v = viewOf(rv);
        expect(v.groups).toEqual([]); // a single group is not offered as a choice
        const v2 = viewOf(review({ ...rv.payload, plan: plan() }));
        expect(v2.groups.map((g) => g.id)).toEqual(['structure', 'safety', 'direct']);
        expect(requiredReds(v2, none)).toEqual([0, 1]);
        expect(requiredReds(v2, new Set<ReviewGroupId>(['direct']))).toEqual([]);
        expect(applyBlockedReason(v2, { visibleForMs: 5000, focused: true, ticked: 1, busy: false, required: 2 })).toMatch(/^1 change needs your OK/);
        expect(applyBlockedReason(v2, { visibleForMs: 5000, focused: true, ticked: 2, busy: false, required: 2 })).toBeNull();
    });
});
