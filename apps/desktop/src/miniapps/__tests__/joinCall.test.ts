// "Join a call" for an app that plays into calls (contract §9.3): the host's list, the member's choice.
// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { registerMentionsLinks, type CallChoice, type MentionsLinks } from '../mentions/host';
import { closeCallChoice, openCallChoice } from '../runtime/callChoice';
import { JoinCallDialogHost } from '../ui/JoinCallDialog';

vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia;
});

let root: Root, box: HTMLElement;
let calls: CallChoice[] = [];
const go = vi.fn();
beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    registerMentionsLinks({ channels: () => [], calls: (s: string) => (s === 's1' ? calls : []) } as unknown as MentionsLinks);
    box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
    act(() => root.render(h(JoinCallDialogHost)));
});
afterEach(() => { act(() => { closeCallChoice(); root.unmount(); }); box.remove(); registerMentionsLinks(null); go.mockReset(); });
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.mapp-invite-rows button')];

describe('Join a call', () => {
    it('lists running calls first, joins the one that is picked, and closes', () => {
        calls = [
            { key: 'c1', name: 'Hangout', people: [], live: false, go: vi.fn() },
            { key: 'c2', name: 'Late show', people: ['a', 'b'], live: true, go },
        ];
        act(() => openCallChoice('s1'));
        expect(buttons().map(b => b.textContent)).toEqual(['Join', 'Start']);
        expect(document.body.textContent).toContain('2 people in it now');
        act(() => buttons()[0].click());
        expect(go).toHaveBeenCalledTimes(1);
        expect(buttons()).toEqual([]);
    });
    it('says so when there is no call to join', () => {
        calls = [];
        act(() => openCallChoice('s1'));
        expect(document.body.textContent).toContain('There is no call here you can join.');
    });
});
