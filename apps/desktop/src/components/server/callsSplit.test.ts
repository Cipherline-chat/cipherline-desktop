import { describe, it, expect } from 'vitest';
import type { CategoryInfo, ChannelInfo, DividerInfo } from '../../hooks/useServers';
import { buildChannelTree, channelsIn, topLevelLeaves } from './channelTree';
import { callsDropSpot, endOfCallsContainer, planCallsCategoryMove, planCallsMove, previewCallsMove, shownTopKeys, splitLayout, type CallsRows } from './callsSplit';
import { callsSideOf, decideLayoutDrop, layoutOrderFromTree, layoutPatchBody, LIST_END_ID, TOP } from './layoutDrop';
import { UNCATEGORIZED_END_ID } from './channelDrop';

const BAND = 1_000_000_000;
const ch = (id: string, parent: string | null, position: number, kind = 'text', extra: object = {}) => ({ channel_id: id, server_id: 's', name: id, kind, parent_category_id: parent, position, ...extra }) as unknown as ChannelInfo;
const call = (id: string, parent: string | null, position: number) => ch(id, parent, position, 'huddle');
const cat = (id: string, position: number, kind: 'text' | 'huddle' = 'text', parent: string | null = null) => ({ category_id: id, server_id: 's', name: id, kind, position, parent_category_id: parent }) as unknown as CategoryInfo;
const div = (id: string, parent: string | null, position: number, list_kind: 'text' | 'calls' = 'text') => ({ divider_id: id, server_id: 's', parent_category_id: parent, position, list_kind, style: 'label', label: id, color: null }) as unknown as DividerInfo;

const split = (channels: ChannelInfo[], categories: CategoryInfo[], dividers: DividerInfo[] = []) => splitLayout(buildChannelTree(channels, categories, dividers));
const groups = (s: ReturnType<typeof split>) => s.calls.map(g => `${g.parent ? `${g.parent.name}/` : ''}${g.category?.name ?? '-'}:${g.items.map(i => i.id).join(',')}`);
const list = (s: ReturnType<typeof split>) => [
    ...s.text.top.map(i => i.id),
    ...s.text.categories.flatMap(c => [`[${c.category.name}]`, ...c.items.flatMap(i => (i.kind === 'subcategory' ? [`<${i.category.name}>`, ...i.items.map(x => x.id)] : [i.id])), ...c.after.map(i => i.id)]),
];

describe('a server nobody rearranged', () => {
    // Text: general, [Talk: chat]. Calls panel: [Lounge: a, b], [Games: c], loose z and a divider.
    const s = split(
        [ch('general', null, 1000), ch('chat', 'Talk', 1000), call('a', 'Lounge', 1000), call('b', 'Lounge', 2000), call('c', 'Games', 1000), call('z', null, 1000)],
        [cat('Talk', 1000), cat('Lounge', 1000, 'huddle'), cat('Games', 2000, 'huddle')],
        [div('line', 'Lounge', 1500, 'calls'), div('end', null, 2000, 'calls'), div('news', null, 2000)],
    );
    it('has the two lists it always had: Calls categories first, loose calls last', () => {
        expect(groups(s)).toEqual(['Lounge:a,line,b', 'Games:c', '-:z,end']);
        expect(list(s)).toEqual(['general', 'news', '[Talk]', 'chat']);
    });
    it('a Calls divider numbered between the Calls categories is drawn there', () => {
        const t = split([call('a', 'L', 1000), call('b', 'G', 1000)], [cat('L', 1000, 'huddle'), cat('G', 2000, 'huddle')], [div('mid', null, BAND + 1500, 'calls')]);
        expect(groups(t)).toEqual(['L:a', '-:mid', 'G:b']);
    });
    it('an empty category is drawn where its kind lives', () => {
        const t = split([], [cat('T', 1000), cat('C', 1000, 'huddle')]);
        expect(list(t)).toEqual(['[T]']);
        expect(groups(t)).toEqual(['C:']);
    });
});

describe('calls members placed among the text rows', () => {
    const s = split(
        [call('top', null, BAND + 500), ch('chat', 'Talk', 1000), call('duo', 'Talk', 2000), ch('late', 'Talk', 3000), call('squad', 'Sub', 1000), call('a', 'Lounge', 1000), call('low', null, BAND + 9000)],
        [cat('Talk', 1000), cat('Sub', 4000, 'text', 'Talk'), cat('News', 2000), cat('Lounge', BAND + 3000, 'huddle')],
        [div('d', 'Talk', 1500)],
    );
    it('are in the panel in server order, under the name of their category', () => {
        expect(groups(s)).toEqual(['-:top', 'Talk:duo', 'Talk/Sub:squad', 'Lounge:a', '-:low']);
    });
    it('and not in the channel list, which keeps its own rows and dividers', () => {
        expect(list(s)).toEqual(['[Talk]', 'chat', 'd', 'late', '[News]']);
    });
    it('a text category in both places is a guest in the panel; one that holds only calls lives there', () => {
        expect(s.calls.find(g => g.key === 'Talk')!.guest).toBe(true);
        expect(s.calls.find(g => g.key === 'Sub')!.guest).toBe(false);
        expect(s.calls.find(g => g.key === 'Lounge')!.guest).toBe(false);
    });
    it('a Calls category with a text channel in it: the channel is in the list, the calls in the panel', () => {
        const t = split([call('a', 'L', 1000), ch('notes', 'L', 2000), ch('only', 'M', 1000)], [cat('L', BAND + 1000, 'huddle'), cat('M', BAND + 2000, 'huddle')], [div('x', 'L', 1500), div('y', 'M', 1500)]);
        expect(groups(t)).toEqual(['L:a,x']);
        expect(list(t)).toEqual(['[L]', 'notes', '[M]', 'only', 'y']);
    });
});

describe('nothing is lost and nothing is drawn twice', () => {
    // A small deterministic generator: every mix of kinds, nesting and positions.
    const rnd = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    it.each(Array.from({ length: 300 }, (_, i) => i + 1))('layout %i', (seed) => {
        const r = rnd(seed), pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
        const cats: CategoryInfo[] = [];
        for (let i = 0; i < 1 + r() * 4; i++) { const k = pick(['text', 'huddle'] as const); cats.push(cat(`C${i}`, (k === 'huddle' && r() < 0.5 ? BAND : 0) + Math.floor(r() * 5) * 1000, k)); }
        for (const p of cats.slice()) if (r() < 0.5) cats.push(cat(`${p.name}s`, Math.floor(r() * 5) * 1000, p.kind as 'text', p.category_id));
        const place = () => pick([null, ...cats.map(c => c.category_id)]);
        const pos = (p: string | null) => (p === null && r() < 0.5 ? BAND : 0) + Math.floor(r() * 6) * 1000;
        const chans = Array.from({ length: Math.floor(r() * 12) }, (_, i) => { const p = place(); return ch(`c${i}`, p, pos(p), pick(['text', 'huddle', 'app']), { miniapp_install_id: 'i' }); });
        const divs = Array.from({ length: Math.floor(r() * 5) }, (_, i) => { const p = place(); return div(`d${i}`, p, pos(p), pick(['text', 'calls'] as const)); });
        const s = split(chans, cats, divs);
        const inList = [...topLevelLeaves(s.text).flatMap(l => (l.kind === 'channel' ? [l.channel] : [])), ...s.text.categories.flatMap(c => channelsIn(c.items))];
        const inPanel = s.calls.flatMap(g => channelsIn(g.items));
        expect(inList.map(c => c.channel_id).sort()).toEqual(chans.filter(c => c.kind !== 'huddle').map(c => c.channel_id).sort());
        expect(inPanel.map(c => c.channel_id).sort()).toEqual(chans.filter(c => c.kind === 'huddle').map(c => c.channel_id).sort());
        const drawn = [...topLevelLeaves(s.text), ...s.text.categories.flatMap(c => c.items.flatMap(i => (i.kind === 'subcategory' ? i.items : [i]))), ...s.calls.flatMap(g => g.items)].flatMap(l => (l.kind === 'divider' ? [l.id] : []));
        expect(drawn.sort()).toEqual(divs.map(d => d.divider_id).sort());
        const heads = new Set([...s.text.categories.flatMap(c => [c.category.category_id, ...c.items.flatMap(i => (i.kind === 'subcategory' ? [i.id] : []))]), ...s.calls.flatMap(g => (g.container ? [g.container] : []))]);
        expect([...heads].sort()).toEqual(cats.map(c => c.category_id).sort());
    });
});

describe('dragging in the channel list, with the calls out of sight', () => {
    const untouched = buildChannelTree(
        [ch('a', null, 1000), ch('chat', 'T', 1000), call('x', 'L', 1000), call('z', null, 1000)],
        [cat('T', 1000), cat('U', 2000), cat('L', 1000, 'huddle')], [],
    );
    const drop = (tree: ReturnType<typeof buildChannelTree>, active: string, over: string, place: 'before' | 'after' | 'into' = 'after') => decideLayoutDrop(
        layoutOrderFromTree(tree), active, over, place, new Set(tree.categories.map(c => c.category.category_id)), callsSideOf(tree), shownTopKeys(splitLayout(tree).text),
    );
    it('the end of the list is below the last row on screen, and the calls are not touched', () => {
        const v = drop(untouched, 'ch:a', LIST_END_ID);
        expect(v.kind).toBe('move');
        if (v.kind !== 'move') return;
        expect(v.plan.order[TOP]).toEqual(['cat:T', 'cat:U', 'ch:a', 'ch:z', 'cat:L']);
        expect(layoutPatchBody(v.plan).containers[0].items.map(i => i.id)).toEqual(['T', 'U', 'a']);
        expect(drop(untouched, 'cat:U', LIST_END_ID).kind).toBe('noop');
    });
    it('without the visible rows the same drop would land among the calls (control)', () => {
        const v = decideLayoutDrop(layoutOrderFromTree(untouched), 'ch:a', LIST_END_ID, 'after', new Set(['T', 'U', 'L']), callsSideOf(untouched));
        expect(v.kind === 'move' && layoutPatchBody(v.plan).containers[0].items.map(i => i.id)).toEqual(['T', 'U', 'z', 'L', 'a']);
    });
    it('"above the first category" means the first one on screen', () => {
        const t = buildChannelTree([ch('a', null, 1000), ch('chat', 'T', 1000), call('x', 'L', 1000)], [cat('L', BAND + 1000, 'huddle'), cat('T', 2000)], []);
        const v = drop(t, 'ch:chat', UNCATEGORIZED_END_ID);
        expect(v.kind === 'move' && v.plan.order[TOP]).toEqual(['ch:a', 'cat:L', 'ch:chat', 'cat:T']);
    });
});

describe('dragging in the panel', () => {
    const rows: CallsRows = {
        channels: [ch('t1', 'T', 1000), call('c1', 'T', 2000), ch('t2', 'T', 3000), call('c2', 'T', 4000), ch('t3', 'T', 5000), call('a', 'L', 1000), call('b', 'L', 2000), call('z', null, 1000), call('y', null, 2000)],
        categories: [cat('T', 1000), cat('S', 6000, 'text', 'T'), cat('L', 1000, 'huddle'), cat('M', 2000, 'huddle')],
        dividers: [div('line', 'L', 1500, 'calls')],
    };
    const body = (p: ReturnType<typeof planCallsMove>) => p!.containers.map(c => `${c.parent_category_id}:${c.items.map(i => i.id).join(',')}`);
    it('changes only the place among calls: text rows and sub-categories in between stay', () => {
        const p = planCallsMove(rows, 'hd:c2', 'T', 'hd:c1');
        expect(body(p)).toEqual(['T:t1,c2,t2,c1,t3,S']);
        const again = splitLayout(buildChannelTree(p!.rows.channels, p!.rows.categories, p!.rows.dividers));
        expect(again.calls.find(g => g.key === 'T')!.items.map(i => i.id)).toEqual(['c2', 'c1']);
        expect(again.text.categories[0].items.map(i => i.id)).toEqual(['t1', 't2', 't3', 'S']);
    });
    it('to another category: next to the call it was dropped on, and the old place is written too', () => {
        expect(body(planCallsMove(rows, 'hd:a', 'T', 'hd:c1'))).toEqual(['T:t1,a,c1,t2,c2,t3,S', 'L:line,b']);
        expect(body(planCallsMove(rows, 'hd:c1', 'L', null))).toEqual(['L:a,line,b,c1', 'T:t1,t2,c2,t3,S']);
        expect(body(planCallsMove(rows, 'hd:c1', 'M', null))).toEqual(['M:c1', 'T:t1,t2,c2,t3,S']);
    });
    it('loose calls: only the calls\' own loose rows are named', () => {
        expect(body(planCallsMove(rows, 'hd:y', null, 'hd:z'))).toEqual(['null:y,z']);
        expect(planCallsMove(rows, 'hd:y', null, 'hd:z')!.rows.channels.filter(c => !c.parent_category_id).map(c => [c.channel_id, c.position])).toEqual([['z', 2000], ['y', 1000]]);
    });
    it('placed loose calls trade their places among the text rows', () => {
        const placed: CallsRows = { channels: [call('z', null, BAND + 500), ch('t', null, BAND + 900), call('y', null, BAND + 1500)], categories: [cat('T', 1000)], dividers: [] };
        const p = planCallsMove(placed, 'hd:y', null, 'hd:z')!;
        expect(p.rows.channels.map(c => [c.channel_id, c.position - BAND])).toEqual([['z', 1500], ['t', 900], ['y', 500]]);
    });
    it('a divider that leaves for a text category changes side; dropped where it was, nothing is written', () => {
        expect(planCallsMove(rows, 'cdiv:line', 'T', null)!.rows.dividers[0]).toMatchObject({ parent_category_id: 'T', list_kind: 'text' });
        expect(planCallsMove(rows, 'hd:a', 'L', 'hd:a')).toBeNull();
        expect(planCallsMove(rows, 'hd:b', 'L', null)).toBeNull();
        expect(planCallsMove(rows, 'hd:nope', 'L', null)).toBeNull();
        expect(planCallsMove(rows, 'hd:a', 'gone', null)).toBeNull();
    });
    it('Calls categories trade places; text categories are not named', () => {
        const p = planCallsCategoryMove(rows, 'M', 'L')!;
        expect(p.category_ids).toEqual(['M', 'L']);
        expect(p.categories.map(c => [c.category_id, c.position])).toEqual([['T', 1000], ['S', 6000], ['L', 2000], ['M', 1000]]);
        expect(planCallsCategoryMove(rows, 'T', 'L')).toBeNull();
    });
});

describe('where a dragged row may land', () => {
    const g = split(
        [ch('t', 'T', 1000), call('c', 'T', 2000), call('a', 'L', 1000), call('b', 'L', 2000)],
        [cat('T', 1000), cat('L', BAND + 2000, 'huddle'), cat('M', BAND + 3000, 'huddle')], [div('line', 'L', 1500, 'calls')],
    ).calls;
    const at = (drag: string, over: string) => callsDropSpot(g, drag, over, 'END');
    it('on a row: that row\'s place; on a heading: the end of that group; on its own heading or itself: nowhere', () => {
        expect(at('hd:a', 'hd:c')).toEqual({ group: 'T', over: 'hd:c' });
        expect(at('hd:a', 'hcat:M')).toEqual({ group: 'M', over: null });
        expect(at('hd:a', 'hcat:L')).toBeNull();
        expect(at('hd:a', 'hd:a')).toBeNull();
    });
    it('a divider may leave every category, a call may not; a divider stays out of a text category', () => {
        expect(at('cdiv:line', 'END')).toEqual({ group: 'loose:end', over: null });
        expect(at('hd:a', 'END')).toBeNull();
        expect(at('cdiv:line', 'hd:c')).toBeNull();
    });
    it('while hovering, the row is shown at the end of that group and no heading goes away', () => {
        const p = previewCallsMove(g, 'hd:c', { group: 'M', over: null });
        expect(p.map(x => `${x.key}:${x.items.map(i => i.id)}`)).toEqual(['T:', 'L:a,line,b', 'M:c']);
        expect(previewCallsMove(g, 'hd:a', { group: 'L', over: 'hd:b' })).toBe(g);
        expect(previewCallsMove(g, 'cdiv:line', { group: 'loose:end', over: null }).at(-1)!.items.map(i => i.id)).toEqual(['line']);
    });
    it('a new row counts everything in its container', () => {
        const rows: CallsRows = { channels: [ch('t', 'T', 7000), call('c', 'T', 2000)], categories: [cat('T', 1000), cat('S', 9000, 'text', 'T')], dividers: [] };
        expect(endOfCallsContainer(rows, 'T')).toBe(10000);
        expect(endOfCallsContainer(rows, null)).toBe(1000);
    });
});
