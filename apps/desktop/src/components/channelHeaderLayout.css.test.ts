// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readEn } from '../test-support/enSource';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

/**
 * jsdom cannot measure layout, so these pin the rules that keep the channel NAME readable in the header at 1000x720 (a tester saw "g…"):
 * the name has a plain minimum width (a percentage is ignored when the header is sized from its content, which is what cut it),
 * the chips never shrink the name, drop to their icon on narrower windows, and keep their full text as the accessible name.
 */
const { ModCopyChip } = await import('./server/ModCopyChip');
const { MOD_COPY_CHIP_TEXT } = await import('../utils/modLogCopy');
const css = readFileSync(join(__dirname, '..', 'index.css'), 'utf8');
const rule = (selector: string) => {
    const i = css.indexOf(`${selector} {`);
    return i < 0 ? '' : css.slice(i, css.indexOf('}', i));
};

describe('channel header: the name wins', () => {
    it('the name has a plain minimum width and the chips do not shrink', () => {
        expect(rule('.cl-chan-headname')).toMatch(/min-width:\s*\d+ch/);
        expect(rule('.cl-chan-headname')).not.toContain('%');
        expect(rule('.cl-chan-hchip')).toContain('flex: 0 0 auto');
    });
    it('below 1700px the chip text is hidden and only the icon stays', () => {
        const m = css.match(/@media \(max-width: 1699px\) \{([^}]*)\}/);
        expect(m?.[1]).toContain('.mc-chip-long');
        expect(m?.[1]).toContain('.cl-chan-hlabel');
    });
    it('the header marks the name, and both chips carry the wrapper class and an accessible name', async () => {
        const pane = readFileSync(join(__dirname, 'ChatPane.tsx'), 'utf8');
        expect(pane).toContain('truncate cl-chan-headname');
        expect(readEn(join(__dirname, 'server', 'ChannelRulesChip.tsx'))).toMatch(/aria-label="Message filters in this channel"[\s\S]*cl-chan-hlabel|cl-chan-hlabel[\s\S]*aria-label="Message filters/);
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        await act(async () => { root.render(React.createElement(ModCopyChip, { status: { covered: true, retention_days: 30 } as never })); });
        expect(host.querySelector('.cl-chan-hchip')).toBeTruthy();
        expect(host.querySelector('button')?.getAttribute('aria-label')).toBe(MOD_COPY_CHIP_TEXT);
        await act(async () => { root.unmount(); });
        host.remove();
    });
});
