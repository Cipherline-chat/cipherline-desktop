// @vitest-environment jsdom
// Owner 2026-12-24: "I'm not sure what this group thing is": the builder's group now shows as headings in the list.
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({
        matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});
import type { AutomationRowView } from '../automationsModel';
const { byGroup } = await import('../automationBuilderModel');

const row = (id: string, category: string) => ({ id, category }) as AutomationRowView;
const told = (rows: AutomationRowView[]) => byGroup(rows).map(x => `${x.heading ? `[${x.heading}] ` : ''}${x.row.id}`);

describe('byGroup', () => {
    it('puts a heading before the first of each group, in the builder\'s order, and keeps the order inside a group', () => {
        expect(told([row('a', 'notify'), row('b', 'roles'), row('c', 'welcome'), row('d', 'roles')])).toEqual(['[Welcome] c', '[Roles] b', 'd', '[Notify] a']);
    });
    it('shows no heading when everything is in one group', () => expect(told([row('a', 'roles'), row('b', 'roles')])).toEqual(['a', 'b']));
    it('an automation made elsewhere, in a group the builder does not offer, comes last', () => {
        expect(told([row('x', 'replies'), row('a', 'protect')])).toEqual(['[Protect] a', '[Auto-replies] x']);
    });
});
