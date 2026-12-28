import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/** A long list (every server you are in) must be reachable: the menu is height-capped, so it has to scroll. */
describe('ClMenu scrolling', () => {
    const css = readFileSync(resolve(__dirname, '../../styles/mod-kit.css'), 'utf8');
    const rule = /\.mk-menu\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';

    it('scrolls vertically past its maxHeight instead of clipping', () => {
        expect(rule).toContain('overflow-y:auto');
        expect(rule).not.toMatch(/overflow:\s*hidden/);
    });
});
