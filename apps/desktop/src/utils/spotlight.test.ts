// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { __resetSpotlight, claimSpotlight, otherDialogOpen, releaseSpotlight, spotlightBusy, spotlightOwner } from './spotlight';

afterEach(() => { __resetSpotlight(); document.body.innerHTML = ''; });

describe('spotlight', () => {
    it('one holder at a time; only the holder releases', () => {
        expect(claimSpotlight('a')).toBe(true);
        expect(claimSpotlight('a')).toBe(true);
        expect(claimSpotlight('b')).toBe(false);
        releaseSpotlight('b');
        expect(spotlightOwner()).toBe('a');
        releaseSpotlight('a');
        expect(spotlightBusy()).toBe(false);
        expect(claimSpotlight('b')).toBe(true);
    });
    it('sees another visible dialog, but not its own or a hidden one', () => {
        // jsdom lays nothing out: getClientRects is empty, so stub "visible".
        const mk = (html: string, visible: boolean) => {
            const host = document.createElement('div');
            host.innerHTML = html;
            const el = host.firstElementChild as HTMLElement;
            el.getClientRects = () => (visible ? [{}] : []) as unknown as DOMRectList;
            document.body.appendChild(host);
            return el;
        };
        expect(otherDialogOpen()).toBe(false);
        mk('<div role="dialog" aria-modal="true"></div>', false);
        expect(otherDialogOpen()).toBe(false);
        const mine = mk('<div class="mine" role="dialog" aria-modal="true"></div>', true);
        expect(otherDialogOpen(mine)).toBe(false);
        expect(otherDialogOpen()).toBe(true);
        mk('<div role="dialog"></div>', true);
        expect(otherDialogOpen(mine)).toBe(true);
    });
});
