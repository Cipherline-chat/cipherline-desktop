import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8');

// Regression (2026-12-13): a picker-shell block pasted into the middle of the
// ".img-gif-save-btn, .gif-msg-save-btn, .gif-bookmark-btn {...}" selector list
// stripped position:absolute from the GIF save badge, so it floated below the GIF.
describe('GIF save badge base rule', () => {
    it('keeps the badges in ONE rule with position:absolute, no comment or picker shell mixed in', () => {
        const m = css.match(/\.img-gif-save-btn,\s*\.gif-msg-save-btn,\s*\.gif-bookmark-btn\s*\{([^}]*)\}/);
        expect(m).not.toBeNull();
        expect(m![1]).toContain('position: absolute');
    });
    it('puts the badge in the top-right corner of the media', () => {
        expect(css).toMatch(/\.img-gif-save-btn\s*\{\s*top:\s*6px;\s*right:\s*6px;/);
    });
});
