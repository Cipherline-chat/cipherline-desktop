// @vitest-environment jsdom
/**
 * lineShows() decides whether an edit the browser made itself can be kept as it
 * stands (so its spell check survives) or the line must be rebuilt.
 */
import { describe, expect, it } from 'vitest';
import { docFromWire } from '../../utils/formatting/richWire';
import { buildBlock, lineShows } from './richDom';

const block = (wire: string) => docFromWire(wire)[0];

describe('lineShows', () => {
    it('accepts the line the browser typed into, once its text matches the model', () => {
        const el = buildBlock(block('helo **bold**'));
        expect(lineShows(el, block('helo **bold**'))).toBe(true);
        (el.firstChild as Text).data = 'helos ';
        expect(lineShows(el, block('helos **bold**'))).toBe(true);
    });

    it('rejects different text, an extra node, or a different set of runs', () => {
        const el = buildBlock(block('helo'));
        expect(lineShows(el, block('hello'))).toBe(false);
        expect(lineShows(el, block('he**lo**'))).toBe(false);
        el.appendChild(document.createTextNode('x'));
        expect(lineShows(el, block('helo'))).toBe(false);
    });
});
