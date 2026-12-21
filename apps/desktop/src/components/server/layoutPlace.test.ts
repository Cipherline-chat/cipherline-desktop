import { describe, it, expect } from 'vitest';
import { planPlaceNew, layoutPatchBody, applyPlanPositions, destinationOf, decideLayoutDrop, TOP, LIST_END_ID } from './layoutDrop';
import { mergeTopLevel, TOP_BAND_BASE } from '@cipherline/shared';

// Top: two loose channels, then categories A and B. A holds a1, a2; B holds b1.
const start = () => ({
    [TOP]: ['ch:w', 'ch:x', 'cat:A', 'cat:B'],
    A: ['ch:a1', 'ch:a2'],
    B: ['ch:b1'],
});
// What the server answers a top-level create with: the end of the items ABOVE the categories.
const withNewTop = (key: string) => ({ ...start(), [TOP]: ['ch:w', 'ch:x', key, 'cat:A', 'cat:B'] });

describe('planPlaceNew (create a channel or divider at a chosen spot)', () => {
    it('below a category: lands right after it at the top level, and the write lists the categories', () => {
        const plan = planPlaceNew(withNewTop('div:n'), 'div:n', { container: null, after: 'cat:A' })!;
        expect(plan.order[TOP]).toEqual(['ch:w', 'ch:x', 'cat:A', 'div:n', 'cat:B']);
        expect(plan.includeTopCategories).toBe(true);
        expect(layoutPatchBody(plan).containers).toEqual([{
            parent_category_id: null,
            items: [
                { kind: 'channel', id: 'w' }, { kind: 'channel', id: 'x' }, { kind: 'category', id: 'A' },
                { kind: 'divider', id: 'n' }, { kind: 'category', id: 'B' },
            ],
        }]);
    });

    it('positions it in the category band, drawn between A and B by the shared merge', () => {
        const plan = planPlaceNew(withNewTop('div:n'), 'div:n', { container: null, after: 'cat:A' })!;
        const pos = applyPlanPositions(plan);
        const n = pos.get('div:n')!;
        expect(n.parent).toBeNull();
        expect(n.position).toBeGreaterThanOrEqual(TOP_BAND_BASE);
        const merged = mergeTopLevel(
            [{ kind: 'divider' as const, id: 'n', position: n.position }, { kind: 'channel' as const, id: 'w', position: pos.get('ch:w')!.position }],
            [{ id: 'A', position: pos.get('cat:A')!.position }, { id: 'B', position: pos.get('cat:B')!.position }],
        ).map(e => (e.type === 'category' ? `cat:${e.item.id}` : e.item.id));
        expect(merged).toEqual(['w', 'cat:A', 'n', 'cat:B']);
    });

    it('at the end of the top level: below the LAST category (blank space under the list)', () => {
        const plan = planPlaceNew(withNewTop('ch:n'), 'ch:n', { container: null, after: null })!;
        expect(plan.order[TOP]).toEqual(['ch:w', 'ch:x', 'cat:A', 'cat:B', 'ch:n']);
        expect(plan.includeTopCategories).toBe(true);
    });

    it('below a channel inside a category: right after it, only that category is written', () => {
        const s = { ...start(), A: ['ch:a1', 'ch:a2', 'ch:n'] };
        const plan = planPlaceNew(s, 'ch:n', { container: 'A', after: 'ch:a1' })!;
        expect(plan.order.A).toEqual(['ch:a1', 'ch:n', 'ch:a2']);
        expect(plan.changed).toEqual(['A']);
    });

    it('below a loose channel above the categories: a plain top write every API version understands', () => {
        const plan = planPlaceNew(withNewTop('div:n'), 'div:n', { container: null, after: 'ch:w' })!;
        expect(plan.order[TOP]).toEqual(['ch:w', 'div:n', 'ch:x', 'cat:A', 'cat:B']);
        expect(plan.includeTopCategories).toBe(false);
        expect(layoutPatchBody(plan).containers[0].items.map(i => i.kind)).toEqual(['channel', 'divider', 'channel']);
    });

    it('already where it belongs (the end, above the categories): nothing to write', () => {
        expect(planPlaceNew(withNewTop('ch:n'), 'ch:n', { container: null, after: 'ch:x' })).toBeNull();
    });

    it('the list has not caught up yet (new key missing): it is inserted', () => {
        const plan = planPlaceNew(start(), 'ch:n', { container: null, after: 'cat:B' })!;
        expect(plan.order[TOP]).toEqual(['ch:w', 'ch:x', 'cat:A', 'cat:B', 'ch:n']);
    });

    it('an anchor that has gone (deleted meanwhile): the end of the container', () => {
        const s = { ...start(), B: ['ch:b1', 'ch:n'] };
        expect(planPlaceNew(s, 'ch:n', { container: 'B', after: 'ch:gone' })).toBeNull();
        const plan = planPlaceNew({ ...start(), B: ['ch:n', 'ch:b1'] }, 'ch:n', { container: 'B', after: 'ch:gone' })!;
        expect(plan.order.B).toEqual(['ch:b1', 'ch:n']);
    });

    it('an unknown container: no plan', () => {
        expect(planPlaceNew(start(), 'ch:n', { container: 'Z', after: null })).toBeNull();
    });
});

describe('destinationOf (the drop label names where the item lands)', () => {
    it('a channel dropped on the end-of-list zone lands at the top level', () => {
        const v = decideLayoutDrop(start(), 'ch:a1', LIST_END_ID, 'after', new Set(['A', 'B']));
        expect(v.kind).toBe('move');
        if (v.kind === 'move') expect(destinationOf(v.plan, 'ch:a1')).toBe(TOP);
    });
    it('over the top strip of a category header: top level; lower on the header: inside it', () => {
        const above = decideLayoutDrop(start(), 'ch:w', 'cat:B', 'before', new Set(['A', 'B']));
        const into = decideLayoutDrop(start(), 'ch:w', 'cat:B', 'into', new Set(['A', 'B']));
        expect(above.kind === 'move' && destinationOf(above.plan, 'ch:w')).toBe(TOP);
        expect(into.kind === 'move' && destinationOf(into.plan, 'ch:w')).toBe('B');
    });
});
