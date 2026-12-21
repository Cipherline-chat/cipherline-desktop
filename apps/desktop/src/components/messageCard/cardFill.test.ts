/**
 * Owner 2026-12-12: a STYLED info card (MessageCard box: fit-content, and .icard-shell caps it at 440px in the chat) fills the full width in
 * the Server guide's Welcome section and in a channel's pinned card strip, like a plain card does. The chat feed keeps fit-content.
 * Proven in a browser by harness/card-fill-shots.mjs; this pins the two rules so a CSS tidy-up cannot quietly drop them.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const css = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../styles', f), 'utf8').replace(/\s+/g, '');

describe('styled welcome / pinned cards fill their column', () => {
    it('the Server guide stretches the styled card shell', () => {
        expect(css('server-menu.css')).toContain('.spg-sec.icard-shell{width:100%;max-width:none;}');
    });
    it('the pinned card strip stretches the styled card shell', () => {
        expect(css('mod-messages.css')).toContain('.cis-body.icard-shell{width:100%;max-width:none}');
    });
});
