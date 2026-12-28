/**
 * layoutDrop — pure drop planning for the channel list's channels, dividers,
 * sub-categories AND top-level category headers. Split out of
 * ServerChannelList so every rule is unit-tested without simulating dnd-kit
 * pointer gestures.
 *
 * The list is a set of CONTAINERS, each an ordered list of item keys:
 *   ''          the TOP LEVEL: uncategorized channels + dividers and the
 *               top-level categories (`cat:<id>`), in display order - an
 *               uncategorized item may sit above, between or below the
 *               categories (owner, 2026-12-05)
 *   <catId>     a top-level category (channels, dividers, sub-categories)
 *   <subId>     a sub-category (channels, dividers)
 *
 * Unlike the old channel-only drag, nothing is moved between containers while
 * the pointer travels (no onDragOver relocation): the drop is decided ONCE,
 * from the layout as it was when the drag began, the drop target, and which
 * half of the target the pointer is in. So "released over itself" simply
 * means "no change" - the failure mode channelDrop.ts documents cannot occur.
 */

import { closestCenter, pointerWithin, type CollisionDetection } from '@dnd-kit/core';
import { topLevelPositions } from '@cipherline/shared';
import { UNCATEGORIZED_END_ID } from './channelDrop';
import { callsArePlaced, channelsIn, isCallsCategory, itemKey, parseItemKey, topLevelLeaves, type ChannelTree } from './channelTree';

export type LayoutOrder = Record<string, string[]>;
/**
 * Where on the drop target the dragged item is: its top or bottom half.
 * Over a top-level category section, 'before' means the strip at the top of
 * its header (land ABOVE the category, at the top level) and 'into' (or
 * 'after') means inside it, at its end.
 */
export type DropPlace = 'before' | 'after' | 'into';

/** Sentinel droppable after the last category: the very end of the list. */
export const LIST_END_ID = 'list-end';

const isCatKey = (k: string) => k.startsWith('cat:');

/** Container key of the top of the list. */
export const TOP = '';

/** The current layout, as ordered item keys per container. Placeholder rows
 *  (ids starting `pending:`) are not real yet and are left out. */
export function layoutOrderFromTree(tree: ChannelTree): LayoutOrder {
    const real = (id: string) => !id.startsWith('pending:');
    const order: LayoutOrder = {
        [TOP]: [
            ...tree.top.filter(i => real(i.id)).map(i => i.key),
            ...tree.categories.flatMap(c => [`cat:${c.category.category_id}`, ...c.after.filter(i => real(i.id)).map(i => i.key)]),
        ],
    };
    for (const c of tree.categories) {
        order[c.category.category_id] = c.items.filter(i => real(i.id)).map(i => i.key);
        for (const it of c.items) {
            if (it.kind === 'subcategory') order[it.id] = it.items.filter(i => real(i.id)).map(i => i.key);
        }
    }
    return order;
}

/**
 * Which rows are on the calls side, and whether anybody has placed one among
 * the text rows yet. Until then (and as long as a move keeps every calls row
 * after every text row) a write names only the text rows, exactly as before
 * calls joined the list: the server keeps the calls where they are drawn.
 */
export interface CallsSide { keys: ReadonlySet<string>; placed: boolean }
export const NO_CALLS: CallsSide = { keys: new Set(), placed: false };

export function callsSideOf(tree: ChannelTree): CallsSide {
    const keys = new Set<string>();
    const channels = [...topLevelLeaves(tree).flatMap(l => (l.kind === 'channel' ? [l.channel] : [])), ...tree.categories.flatMap(c => channelsIn(c.items))];
    for (const ch of channels) if (ch.kind === 'huddle' || ch.kind === 'voice') keys.add(itemKey('channel', ch.channel_id));
    // A divider has a side of its own only at the top level; inside a category it takes the category's.
    for (const l of topLevelLeaves(tree)) if (l.calls) keys.add(l.key);
    for (const c of tree.categories) if (isCallsCategory(c.category)) keys.add(`cat:${c.category.category_id}`);
    return { keys, placed: callsArePlaced(tree) };
}

function containerOf(order: LayoutOrder, key: string): string | null {
    for (const [c, keys] of Object.entries(order)) if (keys.includes(key)) return c;
    return null;
}

export interface LayoutDropPlan {
    order: LayoutOrder;
    /** Containers whose order changed (source and/or target) - the PATCH body. */
    changed: string[];
    /**
     * The top container's write lists the top-level categories (kind
     * 'category'): an uncategorized item sits among them. When false, the top
     * is written as plain items, and a category-only move can go through
     * PATCH .../categories/reorder (what every API version understands).
     */
    includeTopCategories: boolean;
    /** The top container's write lists the calls rows too: one of them sits among the text rows, or was itself moved. */
    includeCalls?: boolean;
    /** The rows on the calls side once this plan is applied. */
    calls?: ReadonlySet<string>;
}

/**
 * What dropping `activeKey` (`ch:` / `div:` / `sub:`, or `cat:` for a
 * top-level category) on `overId` does.
 *
 * Targets:
 *   - UNCATEGORIZED_END_ID          end of the items above the first category
 *   - LIST_END_ID                   the very end of the list (top level)
 *   - `cat:<id>` (category section) end of that category; for a channel or
 *     divider in the top strip of its header (`place` 'before'), just above
 *     that category at the top level; for a category, sortable semantics
 *   - a category (`cat:`) only ever moves within the top level
 *   - `sub:<id>` for a channel/divider: INTO that sub-category - its start
 *     when the pointer is in the top half (`place` 'before'), else its end
 *   - any item in the same container: sortable semantics (takes its index)
 *   - any item in another container: just before / after it (`place`)
 *
 * A sub-category may only sit directly inside a top-level category (one level
 * of nesting): dropped over something inside a sub-category it lands next to
 * that sub-category instead; dropped at the top of the list it is refused.
 *
 * @returns null when nothing would change, or the drop is not allowed
 *          (`decideLayoutDrop` tells the two apart).
 */
export function planLayoutDrop(
    start: LayoutOrder,
    activeKey: string,
    overId: string,
    place: DropPlace,
    topLevelCategoryIds: ReadonlySet<string>,
    calls: CallsSide = NO_CALLS,
    shownTop?: readonly string[],
): LayoutDropPlan | null {
    const v = decideLayoutDrop(start, activeKey, overId, place, topLevelCategoryIds, calls, shownTop);
    return v.kind === 'move' ? v.plan : null;
}

/** Why a drop is refused. Only one rule today; the server enforces the same. */
export type LayoutDropRefusal = 'orphan-subcategory';

export type LayoutDropVerdict =
    | { kind: 'move'; plan: LayoutDropPlan }
    /** Nothing would change (released over itself / where it already is / unknown target). */
    | { kind: 'noop' }
    /** The item cannot land there. The list shows the drop in red and, on release, says why. */
    | { kind: 'refused'; reason: LayoutDropRefusal };

/**
 * `planLayoutDrop`, but telling "nothing changes" apart from "not allowed",
 * so the list can draw an invalid target in red while dragging and explain a
 * refused drop instead of silently snapping back (owner, 2026-11-16).
 *
 * The only refusal: a sub-category whose drop would land at the TOP of the
 * list (over an uncategorized channel or divider, or the end-of-list zone).
 * Over another sub-category, or anything inside one, is NOT refused: it lands
 * beside that sub-category, inside the same top-level category. Channels and
 * dividers are never refused. Depends only on the target, not on `place`.
 *
 * `shownTop`: the top-level rows the list draws, when it does not draw them
 * all (the calls are in the right panel, callsSplit.ts). The "first category"
 * and the "end of the list" are then the ones on screen, so a drop at the end
 * lands below the last row the person sees and not below calls they cannot.
 */
export function decideLayoutDrop(
    start: LayoutOrder,
    activeKey: string,
    overId: string,
    place: DropPlace,
    topLevelCategoryIds: ReadonlySet<string>,
    calls: CallsSide = NO_CALLS,
    shownTop: readonly string[] = start[TOP] ?? [],
): LayoutDropVerdict {
    const NOOP: LayoutDropVerdict = { kind: 'noop' };
    const activeIsCat = isCatKey(activeKey);
    const active = activeIsCat ? null : parseItemKey(activeKey);
    if (!active && !activeIsCat) return NOOP;
    const source = containerOf(start, activeKey);
    if (source === null) return NOOP;
    if (overId === activeKey) return NOOP;

    let target: string | null = null;
    let overKey: string | null = null; // the item to land next to, if any
    let atStart = false;
    /** Insert at the end of the items above the first category (top level). */
    let beforeCategories = false;
    let atEnd = false;

    if (overId === UNCATEGORIZED_END_ID) {
        target = TOP;
        beforeCategories = true;
    } else if (overId === LIST_END_ID) {
        if (shownTop[shownTop.length - 1] === activeKey) return NOOP;
        target = TOP;
        atEnd = true;
    } else if (isCatKey(overId)) {
        if (activeIsCat || (place === 'before' && active?.kind !== 'subcategory')) {
            // A category over a category: reorder. A channel / divider over the
            // top strip of a category header: just above that category.
            target = TOP;
            overKey = overId;
        } else {
            target = overId.slice(4);
        }
    } else {
        const over = parseItemKey(overId);
        if (!over) return NOOP;
        if (over.kind === 'subcategory' && active?.kind !== 'subcategory' && !activeIsCat) {
            target = over.id;
            atStart = place === 'before';
        } else {
            target = containerOf(start, overId);
            overKey = overId;
        }
    }
    if (target === null || !(target in start)) return NOOP;

    if (activeIsCat) {
        // A top-level category only moves within the top level.
        if (target !== TOP) return NOOP;
    } else if (active!.kind === 'subcategory') {
        // The top of the list: a sub-category cannot be an orphan there.
        if (target === TOP) return { kind: 'refused', reason: 'orphan-subcategory' };
        // Over something INSIDE a sub-category: land beside that sub-category.
        if (!topLevelCategoryIds.has(target)) {
            const sub = target;
            target = containerOf(start, itemKey('subcategory', sub));
            overKey = itemKey('subcategory', sub);
            atStart = false;
        }
        if (target === null || !topLevelCategoryIds.has(target)) return NOOP;
        if (target === active!.id || overKey === activeKey) return NOOP;
    }

    const next: LayoutOrder = { ...start };
    const without = (c: string) => next[c].filter(k => k !== activeKey);
    const side: 'before' | 'after' = place === 'before' ? 'before' : 'after';

    /** Right below the last row on screen (other than the dragged one). */
    const endOfShown = (list: string[]) => {
        const last = shownTop.filter(k => k !== activeKey && list.includes(k)).pop();
        return last ? list.indexOf(last) + 1 : list.length;
    };

    if (target === source && overKey && !(isCatKey(overKey) && !activeIsCat)) {
        // Same container: ordinary sortable move.
        const list = next[source].slice();
        const from = list.indexOf(activeKey);
        const to = list.indexOf(overKey);
        if (from < 0 || to < 0) return NOOP;
        list.splice(to, 0, list.splice(from, 1)[0]);
        next[source] = list;
    } else {
        const list = without(target);
        let index: number;
        if (overKey) {
            const at = list.indexOf(overKey);
            // Over a category header's top strip: always just above it.
            const s2 = isCatKey(overKey) && !activeIsCat ? 'before' : side;
            index = at < 0 ? list.length : at + (s2 === 'after' ? 1 : 0);
        } else if (beforeCategories) {
            const firstCat = list.indexOf(shownTop.find(k => isCatKey(k) && k !== activeKey) ?? '');
            index = firstCat < 0 ? endOfShown(list) : firstCat;
        } else if (atEnd) {
            index = endOfShown(list);
        } else {
            index = atStart ? 0 : list.length;
        }
        list.splice(index, 0, activeKey);
        if (source !== target) next[source] = without(source);
        next[target] = list;
    }

    const changed = [...new Set([source, target])].filter(c => next[c].join('|') !== start[c].join('|'));
    if (changed.length === 0) return NOOP;
    return { kind: 'move', plan: { order: next, changed, ...topWriteOf(next, start, activeKey, calls) } };
}

/**
 * Where a NEW channel or divider goes (owner, 2026-12-16: "create a channel or
 * divider anywhere, not only inside a category"). `container` is the container
 * it is created in (null = the top level), `after` the item key it goes
 * directly below (`ch:` / `div:` / `sub:`, or `cat:<id>` at the top level =
 * just below that category), or null for the very end of the container - at
 * the top level that is below the LAST category.
 */
export interface Placement { container: string | null; after: string | null }

/**
 * The layout write that moves a just-created item (`newKey`, which the server
 * put at the end of its container: for the top level, above the categories)
 * to `placement`. `newKey` may be missing from `start` (the list has not
 * caught up yet): it is inserted. Null when it already sits there.
 */
export function planPlaceNew(start: LayoutOrder, newKey: string, placement: Placement, calls: CallsSide = NO_CALLS): LayoutDropPlan | null {
    const target = placement.container ?? TOP;
    if (!(target in start)) return null;
    const source = containerOf(start, newKey);
    const next: LayoutOrder = { ...start };
    if (source !== null) next[source] = start[source].filter(k => k !== newKey);
    const list = next[target].filter(k => k !== newKey);
    const at = placement.after === null ? -1 : list.indexOf(placement.after);
    list.splice(at < 0 ? list.length : at + 1, 0, newKey);
    next[target] = list;
    const changed = [...new Set([source ?? target, target])].filter(c => next[c].join('|') !== (start[c] ?? []).join('|'));
    if (changed.length === 0) return null;
    return { order: next, changed, ...topWriteOf(next, start, newKey, calls) };
}

/** The container a plan puts `key` in ('' = the top level), or null. */
export function destinationOf(plan: LayoutDropPlan, key: string): string | null {
    return containerOf(plan.order, key);
}

/** Does this top-level order have an uncategorized item below a category? */
export function hasItemsAmongCategories(top: string[]): boolean {
    const first = top.findIndex(isCatKey);
    return first >= 0 && top.slice(first).some(k => !isCatKey(k));
}

/** What the top container's write must list, and the calls side after the move. */
function topWriteOf(next: LayoutOrder, start: LayoutOrder, activeKey: string, side: CallsSide): Pick<LayoutDropPlan, 'includeTopCategories' | 'includeCalls' | 'calls'> {
    const calls = new Set(side.keys);
    const top = next[TOP] ?? [], before = start[TOP] ?? [];
    // A divider that comes out of a category arrives on the text side; one already at the top keeps its side (channel-layout.ts, the server's rule).
    if (activeKey.startsWith('div:') && !before.includes(activeKey)) calls.delete(activeKey);
    const firstCalls = top.findIndex(k => calls.has(k));
    const mixed = firstCalls >= 0 && top.slice(firstCalls).some(k => !calls.has(k));
    const includeCalls = firstCalls >= 0 && (side.placed || mixed || (calls.has(activeKey) && top.includes(activeKey)));
    const text = (keys: string[]) => keys.filter(k => !calls.has(k));
    return {
        includeCalls, calls,
        includeTopCategories: includeCalls || topNeedsCategories(text(top), text(before), isCatKey(activeKey) && !calls.has(activeKey)),
    };
}

/** The top level's rows this plan writes, in order. */
function topKeysOf(plan: LayoutDropPlan): string[] {
    return plan.order[TOP].filter(k => (plan.includeCalls || !plan.calls?.has(k)) && (plan.includeTopCategories || !isCatKey(k)));
}

/**
 * Must the top container's write list the categories? Only when an item sits
 * among them (before or after the move) or a category itself moved. A plain
 * top-of-list reorder stays the request every API version understands.
 */
function topNeedsCategories(next: string[], start: string[], activeIsCat: boolean): boolean {
    if (hasItemsAmongCategories(next)) return true;
    return activeIsCat && hasItemsAmongCategories(start);
}

/** The PATCH /servers/:sid/channel-layout body for the changed containers. */
export function layoutPatchBody(plan: LayoutDropPlan): {
    containers: Array<{ parent_category_id: string | null; items: Array<{ kind: string; id: string }> }>;
} {
    const asItem = (k: string) => (isCatKey(k) ? { kind: 'category', id: k.slice(4) } : (() => {
        const p = parseItemKey(k)!;
        return { kind: p.kind as string, id: p.id };
    })());
    return {
        containers: plan.changed.map(c => ({
            parent_category_id: c === TOP ? null : c,
            items: (c === TOP ? topKeysOf(plan) : plan.order[c]).map(asItem),
        })),
    };
}

/** The new top-level category order, if the plan changed it (for PATCH .../categories/reorder). */
export function topCategoryOrder(plan: LayoutDropPlan): string[] | null {
    if (!plan.changed.includes(TOP)) return null;
    return plan.order[TOP].filter(k => isCatKey(k) && (plan.includeCalls || !plan.calls?.has(k))).map(k => k.slice(4));
}

/**
 * Apply a plan to the local rows (optimistic): every item in a changed
 * container gets its new container and `(i + 1) * 1000` - exactly what the
 * server will write (channel-layout.ts planLayoutWrites). The top level, when
 * it lists categories, is numbered with the shared `topLevelPositions`, and
 * its `cat:` keys get the categories' new positions.
 */
export function applyPlanPositions(plan: LayoutDropPlan): Map<string, { parent: string | null; position: number }> {
    const out = new Map<string, { parent: string | null; position: number }>();
    for (const c of plan.changed) {
        if (c === TOP) {
            // Plain top-of-list write: items only (a category-only move is
            // numbered by the caller, as PATCH .../categories/reorder does).
            const keys = topKeysOf(plan);
            const pos = plan.includeTopCategories
                ? topLevelPositions(keys.map(k => ({ category: isCatKey(k), calls: !!plan.calls?.has(k) })))
                : keys.map((_, i) => (i + 1) * 1000);
            keys.forEach((k, i) => out.set(k, { parent: null, position: pos[i] }));
            continue;
        }
        plan.order[c].forEach((k, i) => out.set(k, { parent: c, position: (i + 1) * 1000 }));
    }
    return out;
}

// ── Collision detection ─────────────────────────────────────────────────────

/** Most specific first: a row, then a sub-category block, then a category section. */
const specificity = (id: string): number =>
    id.startsWith('ch:') || id.startsWith('div:') ? 0
        : id === UNCATEGORIZED_END_ID || id === LIST_END_ID ? 0
            : id.startsWith('sub:') ? 1
                : id.startsWith('cat:') ? 2 : 3;

/**
 * Which droppable the pointer means. Category sections and sub-category
 * blocks are droppables that CONTAIN rows; `closestCenter` alone compares
 * centres, and the centre of a tall category section often sits right on a
 * row inside it - a channel released on "#welding" in a sub-category landed at
 * the end of the parent category. So:
 *
 *   - dragging a category header: nearest category section (closestCenter
 *     among `cat:` only), as before;
 *   - otherwise: the MOST SPECIFIC droppable the pointer is inside (row or
 *     end-of-list sentinel, then sub-category block, then category section);
 *   - pointer in a gap between droppables: nearest row / sub-category /
 *     sentinel by centre, never a whole category section.
 */
export const layoutCollisionDetection: CollisionDetection = (args) => makeLayoutCollisionDetection(() => false)(args);

/**
 * `layoutCollisionDetection`, where a dragged CATEGORY may also land next to
 * an uncategorized item of the top level (`isTopLevelItem`) or on the
 * end-of-list zones: categories and top-level items share one order.
 */
export const makeLayoutCollisionDetection = (isTopLevelItem: (id: string) => boolean): CollisionDetection => (args) => {
    const activeId = String(args.active.id);
    const only = (keep: (id: string) => boolean) => ({
        ...args, droppableContainers: args.droppableContainers.filter(c => keep(String(c.id))),
    });
    if (activeId.startsWith('cat:')) {
        return closestCenter(only(id => id.startsWith('cat:') || isTopLevelItem(id) || id === UNCATEGORIZED_END_ID || id === LIST_END_ID));
    }
    const within = pointerWithin(args);
    if (within.length) {
        const best = [...within].sort((a, b) => specificity(String(a.id)) - specificity(String(b.id)))[0];
        return [best];
    }
    return closestCenter(only(id => !id.startsWith('cat:')));
};
