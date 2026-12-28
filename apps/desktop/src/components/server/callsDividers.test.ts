/**
 * Calls-panel dividers: what PATCH /channel-layout is sent when one is dragged
 * (channels and dividers interleaved in one container; every other rule of a
 * panel drag is in callsSplit.test.ts), and the draw rule shared with the text
 * list.
 */
import { describe, it, expect } from 'vitest';
import type { ChannelInfo, CategoryInfo, DividerInfo } from '../../hooks/useServers';
import { callsChannelKey, callsDividerKey, planCallsMove, splitLayout, type CallsRows } from './callsSplit';
import { buildChannelTree, dividerVisibility } from './channelTree';

const hd = (id: string, parent: string | null, position: number): ChannelInfo => ({
    channel_id: id, server_id: 's', kind: 'huddle', name: id, topic: null, icon_emoji: null, icon_name: null,
    position, parent_category_id: parent, active_call_session_id: null, member_limit: null, max_calls: null,
} as ChannelInfo);
const dv = (id: string, parent: string | null, position: number, style: DividerInfo['style'] = 'label'): DividerInfo => ({
    divider_id: id, server_id: 's', parent_category_id: parent, list_kind: 'calls', position, style, label: id, color: null,
});
const cat = (id: string, position: number): CategoryInfo => ({
    category_id: id, server_id: 's', name: id, position, kind: 'huddle', icon_name: null, parent_category_id: null,
});

const rows = (channels: ChannelInfo[], dividers: DividerInfo[], categories = [cat('C', 1000), cat('E', 2000)]): CallsRows => ({ channels, dividers, categories });
const ids = (plan: ReturnType<typeof planCallsMove>, n = 0) => plan!.containers[n].items.map(i => i.id);

describe('the panel interleaves channels and dividers', () => {
    it('by position, per container', () => {
        const r = rows([hd('a', 'C', 1000), hd('b', 'C', 3000), hd('z', null, 500)], [dv('d', 'C', 2000), dv('t', null, 100)]);
        const { calls } = splitLayout(buildChannelTree(r.channels, r.categories, r.dividers));
        expect(calls.map(g => [g.container, g.items.map(i => i.id)])).toEqual([['C', ['a', 'd', 'b']], ['E', []], [null, ['t', 'z']]]);
    });
});

describe('dragging a divider', () => {
    const r = rows([hd('a', 'C', 1000), hd('b', 'C', 2000)], [dv('d', 'C', 1500)]);

    it('past a channel within a category renumbers the container', () => {
        const plan = planCallsMove(r, callsDividerKey('d'), 'C', callsChannelKey('b'))!;
        expect(plan.containers).toEqual([{ parent_category_id: 'C', list_kind: 'calls', items: [{ kind: 'channel', id: 'a' }, { kind: 'channel', id: 'b' }, { kind: 'divider', id: 'd' }] }]);
        expect(plan.rows.dividers[0].position).toBe(3000);
    });

    it('and a channel past a divider', () => {
        expect(ids(planCallsMove(r, callsChannelKey('b'), 'C', callsDividerKey('d')))).toEqual(['a', 'b', 'd']);
        expect(ids(planCallsMove(r, callsChannelKey('a'), 'C', callsDividerKey('d')))).toEqual(['d', 'a', 'b']);
    });

    it('into another category lists BOTH containers (destination first), tagged by parent', () => {
        const plan = planCallsMove({ ...r, channels: [...r.channels, hd('e1', 'E', 1000)] }, callsDividerKey('d'), 'E', callsChannelKey('e1'))!;
        expect(plan.containers.map(c => c.parent_category_id)).toEqual(['E', 'C']);
        expect(ids(plan)).toEqual(['d', 'e1']);
        expect(ids(plan, 1)).toEqual(['a', 'b']);
    });

    it('onto the zone under no category it ends up last there, and the source category is renumbered', () => {
        const plan = planCallsMove({ ...r, channels: [...r.channels, hd('z', null, 500)] }, callsDividerKey('d'), null, null)!;
        expect(plan.containers.map(c => c.parent_category_id)).toEqual([null, 'C']);
        expect(ids(plan)).toEqual(['z', 'd']);
        expect(ids(plan, 1)).toEqual(['a', 'b']);
    });

    it('among top-level dividers: last on the zone, first on the first', () => {
        const top = rows([], [dv('d', null, 1000), dv('t1', null, 2000), dv('t2', null, 3000)]);
        expect(ids(planCallsMove(top, callsDividerKey('d'), null, null))).toEqual(['t1', 't2', 'd']);
        expect(ids(planCallsMove(top, callsDividerKey('t2'), null, callsDividerKey('d')))).toEqual(['t2', 'd', 't1']);
    });

    it('an unknown item plans nothing', () => {
        expect(planCallsMove(r, callsDividerKey('ghost'), 'C', null)).toBeNull();
    });
});

describe('Calls list divider visibility (same rule as the text list: every divider is drawn)', () => {
    it('a divider is shown first, last, between and alone in a Calls category, in every style', () => {
        for (const style of ['label', 'header', 'pill', 'text', 'line', 'dots', 'space'] as const) {
            const tree = buildChannelTree(
                [hd('a', 'C', 2000)],
                [cat('C', 1000), cat('E', 2000)],
                [dv('head', 'C', 500, style), dv('tail', 'C', 9000, style), dv('alone', 'E', 1000, style), dv('top', null, 100, style)],
            );
            const v = dividerVisibility(tree);
            for (const id of ['head', 'tail', 'alone', 'top']) expect(v.shown.has(id)).toBe(true);
            expect(v.faded.size).toBe(0);
        }
    });

    it('a divider in a Calls category the member cannot see is not sent, so nothing shows', () => {
        // The category is absent from a member's list: the divider's container is gone.
        const tree = buildChannelTree([], [], []);
        expect(dividerVisibility(tree).shown.size).toBe(0);
    });
});
