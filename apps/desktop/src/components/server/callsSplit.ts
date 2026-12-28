/**
 * callsSplit — one server layout, two places it is drawn (owner, 2026-12-26).
 *
 * The server keeps ONE order: a call may be stored anywhere among the text
 * channels (design B, 2026-12-24, shipped in 0.2.7), and phones and older
 * desktops read it that way. This desktop draws the calls in the right-hand
 * panel again. So the full tree (channelTree.ts) is built from everything and
 * then split, and every row lands on exactly one side:
 *
 *   text side   the channel list: text channels and apps
 *   calls side  the right panel, or the Calls block of the channel list while
 *               the panel is collapsed: every Calls channel, in groups
 *
 * A call somebody put in a text category is shown under that category's name
 * on the calls side, in server order. A server nobody rearranged keeps the
 * order its Calls panel always had: Calls categories first, loose calls last.
 *
 * Pure: no React, no I/O. callsSplit.test.ts pins the rules.
 */
import type { CategoryInfo, ChannelInfo, DividerInfo } from '../../hooks/useServers';
import { isCategoryBandPosition } from '@cipherline/shared';
import { buildChannelTree, callsArePlaced, isCallsCategory, itemKey, type ChannelTree, type TreeCategory, type TreeItem, type TreeLeaf, type TreeSub } from './channelTree';
import { layoutOrderFromTree, TOP, type LayoutOrder } from './layoutDrop';

/** A Calls channel. (The deprecated voice kind has a section of its own in the panel.) */
const isHuddle = (c: ChannelInfo) => c.kind === 'huddle';
/** What the channel list draws: text channels and installed apps. An app channel the API did not describe stays out: it would render as a plain chat. */
const isText = (c: ChannelInfo & { miniapp_install_id?: string | null }) => c.kind === 'text' || (c.kind === 'app' && !!c.miniapp_install_id);

/** One heading of the calls side with the calls under it, or a run of loose calls (no category). */
export interface CallsGroup {
    key: string;
    /** The category or sub-category the rows are in; null = none. */
    container: string | null;
    category: CategoryInfo | null;
    /** A sub-category's parent, for its name ("Parent / Sub"). */
    parent: CategoryInfo | null;
    /** The heading is in the channel list too, and belongs there: a text category with a call in it. */
    guest: boolean;
    items: TreeLeaf[];
}
export interface SplitLayout { text: ChannelTree; calls: CallsGroup[] }

const leavesOf = (items: readonly TreeItem[]) => items.filter((i): i is TreeLeaf => i.kind !== 'subcategory');
const subsOf = (items: readonly TreeItem[]) => items.filter((i): i is TreeSub => i.kind === 'subcategory');
const some = (items: readonly TreeLeaf[], is: (c: ChannelInfo) => boolean) => items.some(i => i.kind === 'channel' && is(i.channel));

/** Which sides draw a container's heading, and which of the two its dividers go to. */
interface Sides { text: boolean; calls: boolean; dividers: 'text' | 'calls' }

function sidesOf(category: CategoryInfo, own: readonly TreeLeaf[], subs: readonly { items: readonly TreeLeaf[]; sides: Sides }[]): Sides {
    const callsKind = isCallsCategory(category);
    const ownText = some(own, isText), ownCalls = some(own, isHuddle);
    const anyText = ownText || subs.some(s => some(s.items, isText));
    // An empty category is drawn where its own kind lives; one that holds something, wherever that is.
    const text = callsKind ? anyText : ownText || !ownCalls || subs.some(s => s.sides.text);
    const calls = ownCalls || (callsKind && !anyText);
    const dividers = !text ? 'calls' : !calls ? 'text' : callsKind ? (ownCalls ? 'calls' : 'text') : ownText ? 'text' : 'calls';
    return { text, calls, dividers };
}

/** Split the full tree. Every text or app channel is on the text side once, every Calls channel and divider on one side once. */
export function splitLayout(tree: ChannelTree): SplitLayout {
    const text: ChannelTree = { top: [], categories: [] };
    const calls: CallsGroup[] = [];
    const keep = (items: readonly TreeLeaf[], side: 'text' | 'calls', dividers: 'text' | 'calls') => items.filter(i =>
        (i.kind === 'divider' ? dividers === side : side === 'calls' ? isHuddle(i.channel) : isText(i.channel)));
    /** Top-level rows: a divider there says itself which side it is on. */
    const loose = (items: readonly TreeLeaf[], after: string | null) => {
        const shown = items.filter(i => (i.kind === 'divider' ? !i.calls : isText(i.channel)));
        (text.categories.length ? text.categories[text.categories.length - 1].after : text.top).push(...shown);
        const own = items.filter(i => (i.kind === 'divider' ? !!i.calls : isHuddle(i.channel)));
        if (own.length === 0) return;
        const last = calls[calls.length - 1];
        // Text rows in between are not drawn there, so runs that meet are one run.
        if (last && last.container === null) last.items.push(...own);
        else calls.push({ key: `loose:${after ?? ''}`, container: null, category: null, parent: null, guest: false, items: [...own] });
    };

    loose(tree.top, null);
    for (const c of tree.categories) {
        const own = leavesOf(c.items);
        const subs = subsOf(c.items).map(s => ({ sub: s, items: s.items, sides: sidesOf(s.category, s.items, []) }));
        const sides = sidesOf(c.category, own, subs);
        if (sides.text) {
            const shown = new Set(keep(own, 'text', sides.dividers).map(i => i.key));
            const items = c.items.flatMap((i): TreeItem[] => {
                if (i.kind !== 'subcategory') return shown.has(i.key) ? [i] : [];
                const s = subs.find(x => x.sub === i)!;
                return s.sides.text ? [{ ...i, items: keep(i.items, 'text', s.sides.dividers) }] : [];
            });
            text.categories.push({ category: c.category, items, after: [] } satisfies TreeCategory);
        }
        const push = (category: CategoryInfo, parent: CategoryInfo | null, items: readonly TreeLeaf[], s: Sides) => {
            if (!s.calls) return;
            calls.push({
                key: category.category_id, container: category.category_id, category, parent,
                guest: s.text && !isCallsCategory(category), items: keep(items, 'calls', s.dividers),
            });
        };
        push(c.category, null, own, sides);
        for (const s of subs) push(s.sub.category, c.category, s.items, s.sides);
        loose(c.after, c.category.category_id);
    }
    // Never rearranged: the Calls panel drew its loose rows below its categories.
    if (!callsArePlaced(tree) && calls.length > 1 && calls[0].container === null) {
        const first = calls.shift()!;
        const last = calls[calls.length - 1];
        if (last.container === null) last.items.push(...first.items); else calls.push(first);
    }
    return { text, calls };
}

/** What the top level of the channel list draws, in order (`cat:` keys included). */
export function shownTopKeys(text: ChannelTree): string[] {
    return layoutOrderFromTree(text)[TOP];
}

// ── dnd-kit ids in the panel (a Calls channel, a divider, a heading) ────────
export const CALLS_CHANNEL_PREFIX = 'hd:';
export const CALLS_DIVIDER_PREFIX = 'cdiv:';
export const CALLS_CATEGORY_PREFIX = 'hcat:';
export const callsChannelKey = (id: string) => `${CALLS_CHANNEL_PREFIX}${id}`;
export const callsDividerKey = (id: string) => `${CALLS_DIVIDER_PREFIX}${id}`;
export const callsLeafKey = (l: TreeLeaf) => (l.kind === 'channel' ? callsChannelKey(l.id) : callsDividerKey(l.id));
/** The same row in the layout's own terms (`ch:` / `div:`), or null for anything else. */
const layoutKey = (dndId: string): string | null => (dndId.startsWith(CALLS_CHANNEL_PREFIX) ? itemKey('channel', dndId.slice(CALLS_CHANNEL_PREFIX.length))
    : dndId.startsWith(CALLS_DIVIDER_PREFIX) ? itemKey('divider', dndId.slice(CALLS_DIVIDER_PREFIX.length)) : null);

/** Where a dragged row would land: a group, and the row in it that it takes the place of (null = the end). */
export interface CallsDropSpot { group: string; over: string | null }

/** The end of the loose rows, when there are none yet. */
const LOOSE_END = 'loose:end';

/**
 * The spot under the pointer, or null when the row cannot go there. `overId`
 * null-or-heading means the end of that group. Over a heading of its own group
 * nothing changes. A divider stays out of a guest heading: in a text category
 * it would belong to the channel list and vanish from here.
 */
export function callsDropSpot(groups: readonly CallsGroup[], dragId: string, overId: string, topEndId: string): CallsDropSpot | null {
    const home = groups.find(g => g.items.some(i => callsLeafKey(i) === dragId));
    if (!home || overId === dragId) return null;
    const divider = dragId.startsWith(CALLS_DIVIDER_PREFIX);
    if (overId === topEndId) return divider ? { group: groups.filter(g => g.container === null).pop()?.key ?? LOOSE_END, over: null } : null;
    const to = overId.startsWith(CALLS_CATEGORY_PREFIX)
        ? groups.find(g => g.container === overId.slice(CALLS_CATEGORY_PREFIX.length))
        : groups.find(g => g.items.some(i => callsLeafKey(i) === overId));
    if (!to || (divider && to.guest)) return null;
    if (overId.startsWith(CALLS_CATEGORY_PREFIX)) return to === home ? null : { group: to.key, over: null };
    return { group: to.key, over: overId };
}

/** The groups as drawn while a row hovers over another group: the row sits at that group's end, headings stay put. */
export function previewCallsMove(groups: CallsGroup[], dragId: string, spot: CallsDropSpot | null): CallsGroup[] {
    const home = groups.find(g => g.items.some(i => callsLeafKey(i) === dragId));
    if (!spot || !home || home.key === spot.group) return groups;
    const leaf = home.items.find(i => callsLeafKey(i) === dragId)!;
    const all = groups.some(g => g.key === spot.group) ? groups : [...groups, { key: LOOSE_END, container: null, category: null, parent: null, guest: false, items: [] }];
    return all.map(g => (g === home ? { ...g, items: g.items.filter(i => i !== leaf) } : g.key === spot.group ? { ...g, items: [...g.items, leaf] } : g));
}

// ── Dragging in the panel ───────────────────────────────────────────────────
//
// A call dragged among calls changes its place among calls and nothing else:
// within a container the calls trade the places they hold, so the text rows
// between them (which the panel does not draw) stay where they are.

export interface CallsRows { channels: ChannelInfo[]; categories: CategoryInfo[]; dividers: DividerInfo[] }

/** The PATCH /channel-layout body, and the rows as they will be. */
export interface CallsMovePlan {
    containers: Array<{ parent_category_id: string | null; list_kind: 'calls'; items: Array<{ kind: 'channel' | 'divider' | 'subcategory'; id: string }> }>;
    rows: CallsRows;
}

const strictlyUp = (sorted: number[]) => { for (let i = 1; i < sorted.length; i++) sorted[i] = Math.max(sorted[i], sorted[i - 1] + 1); return sorted; };

/**
 * Drop the row `dragId` in `container`, in the place of the row `overId` (null
 * = below the last call there). `rows` is the layout as it is stored.
 * Null when nothing changes or the target is gone.
 */
export function planCallsMove(rows: CallsRows, dragId: string, container: string | null, overId: string | null): CallsMovePlan | null {
    const key = layoutKey(dragId), over = overId === null ? null : layoutKey(overId);
    if (!key) return null;
    const tree = buildChannelTree(rows.channels, rows.categories, rows.dividers);
    const { calls } = splitLayout(tree);
    const full: LayoutOrder = layoutOrderFromTree(tree);
    const shown = (c: string | null) => calls.filter(g => g.container === c).flatMap(g => g.items.filter(i => !i.id.startsWith('pending:')).map(i => i.key));
    const from = calls.find(g => g.items.some(i => i.key === key))?.container;
    if (from === undefined || (container !== null && !(container in full))) return null;

    // The top level: the calls' own loose rows and nothing else (the API lets those trade places among themselves).
    const listOf = (c: string | null) => (c === null ? shown(null) : full[c]);
    const next = new Map<string | null, string[]>();
    if (from === container) {
        const own = shown(container);
        const at = own.indexOf(key), to = over === null ? own.length - 1 : own.indexOf(over);
        if (to < 0 || to === at) return null;
        const moved = own.filter(k => k !== key);
        moved.splice(to, 0, key);
        const mine = new Set(own);
        next.set(container, listOf(container).map(k => (mine.has(k) ? moved.shift()! : k)));
    } else {
        const dest = listOf(container).slice();
        const own = shown(container);
        const anchor = over !== null && own.includes(over) ? over : null;
        const last = own[own.length - 1];
        dest.splice(anchor ? dest.indexOf(anchor) : last ? dest.indexOf(last) + 1 : dest.length, 0, key);
        next.set(container, dest);
        next.set(from, listOf(from).filter(k => k !== key));
    }

    // The positions the server will write (apps/api channel-layout.ts planLayoutWrites).
    const at = new Map<string, { parent: string | null; position: number }>();
    for (const [c, keys] of next) {
        const slots = c === null ? tree.top.concat(tree.categories.flatMap(x => x.after)).filter(l => keys.includes(l.key)).map(l => l.position) : [];
        if (slots.some(isCategoryBandPosition)) {
            const free = slots.sort((a, b) => a - b);
            while (free.length < keys.length) free.push(free[free.length - 1] + 1);
            strictlyUp(free);
            keys.forEach((k, i) => at.set(k, { parent: null, position: free[i] }));
        } else keys.forEach((k, i) => at.set(k, { parent: c, position: (i + 1) * 1000 }));
    }
    const intoText = container !== null && !rows.categories.some(c => c.category_id === container && isCallsCategory(c));
    return {
        containers: [...next].map(([c, keys]) => ({
            parent_category_id: c, list_kind: 'calls' as const,
            items: keys.map(k => (k.startsWith('ch:') ? { kind: 'channel' as const, id: k.slice(3) } : k.startsWith('div:') ? { kind: 'divider' as const, id: k.slice(4) } : { kind: 'subcategory' as const, id: k.slice(4) })),
        })),
        rows: {
            channels: rows.channels.map(c => { const m = at.get(itemKey('channel', c.channel_id)); return m ? { ...c, parent_category_id: m.parent, position: m.position } : c; }),
            categories: rows.categories.map(c => { const m = at.get(itemKey('subcategory', c.category_id)); return m ? { ...c, position: m.position } : c; }),
            dividers: rows.dividers.map(d => {
                const m = at.get(itemKey('divider', d.divider_id));
                if (!m) return d;
                const moved = itemKey('divider', d.divider_id) === key && from !== container;
                return { ...d, parent_category_id: m.parent, position: m.position, ...(moved ? { list_kind: intoText ? 'text' as const : 'calls' as const } : {}) };
            }),
        },
    };
}

/** The position of a new row at the end of `container`, until the server says. */
export function endOfCallsContainer(rows: CallsRows, container: string | null): number {
    const inside = [...rows.channels, ...rows.dividers, ...(container === null ? [] : rows.categories)].filter(x => (x.parent_category_id ?? null) === container);
    return Math.max(0, ...inside.map(x => x.position)) + 1000;
}

/** A Calls category whose place is changed in the panel: the ids for PATCH .../categories/reorder, and the categories as they will be. */
export function planCallsCategoryMove(rows: CallsRows, id: string, overId: string): { category_ids: string[]; categories: CategoryInfo[] } | null {
    const tree = buildChannelTree([], rows.categories, []);
    const all = tree.categories.map(c => c.category).filter(isCallsCategory);
    const from = all.findIndex(c => c.category_id === id), to = all.findIndex(c => c.category_id === overId);
    if (from < 0 || to < 0 || from === to) return null;
    const next = all.slice();
    next.splice(to, 0, next.splice(from, 1)[0]);
    const slots = strictlyUp(all.map(c => c.position).sort((a, b) => a - b));
    const at = new Map(next.map((c, i) => [c.category_id, slots[i]]));
    return {
        category_ids: next.map(c => c.category_id),
        categories: rows.categories.map(c => (at.has(c.category_id) ? { ...c, position: at.get(c.category_id)! } : c)),
    };
}
