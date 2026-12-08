import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * jsdom cannot measure layout, so these pin the CSS rules that keep four 1000x720 problems fixed (a tester found them on desktop):
 * long automation names wrap, the series dialog keeps its Schedule button in view, and the role-menu card in chat grows instead of scrolling.
 */
const css = (f: string) => readFileSync(join(__dirname, '..', '..', '..', 'styles', f), 'utf8');
const rule = (src: string, selector: string) => {
    const i = src.indexOf(`${selector}{`);
    return i < 0 ? '' : src.slice(i, src.indexOf('}', i));
};

describe('automations layout rules', () => {
    it('a long automation name wraps to two lines instead of being cut off on one', () => {
        const r = rule(css('mod-community.css'), '.mcm-row-name');
        expect(r).toContain('-webkit-line-clamp:2');
        expect(r).toContain('white-space:normal');
        expect(r).not.toContain('white-space:nowrap');
    });

    it('in the builder a select or pick button wraps its text and keeps a minimum width (a channel name is never cut to "g…")', () => {
        const src = css('mod-automations-builder.css');
        const sel = rule(src, '.mab .selt>span');
        expect(sel).toContain('white-space:normal');
        expect(sel).not.toContain('nowrap');
        expect(rule(src, '.mab .mk-pill-text')).toContain('white-space:normal');
        expect(rule(src, '.mab .sel')).toContain('min-width:min(100%,140px)');
    });

    it('in the level form a word stays with its control ("At" with the number, "give" with the role)', () => {
        const pair = rule(css('mod-activity.css'), '.mca-pair');
        expect(pair).toContain('inline-flex');
        expect(pair).toContain('flex-wrap:nowrap');
        expect(rule(css('mod-activity.css'), '.mca-word')).toContain('white-space:nowrap');
    });

    it('the message dialogs use the house frame (its footer stays in view) and no longer carry their own sticky footer', () => {
        const src = css('mod-messages.css');
        expect(src).not.toContain('.mmsg-dlg');
        const frame = css('dialog-frame.css');
        expect(rule(frame, '.dlg-body')).toContain('overflow-y:auto');
        expect(rule(frame, '.dlg-foot')).toContain('flex:none');
    });

    it('the role-menu card in chat has no height cap or inner scroll box', () => {
        const src = css('mod-welcome.css');
        for (const m of src.matchAll(/\.mcm-chanmenus-body\s*\{[^}]*\}/g)) {
            expect(m[0]).not.toMatch(/max-height|overflow-y|overflow:\s*(auto|scroll)/);
        }
        expect(rule(src, '.mcm-chanmenus-body')).toContain('flex-wrap:wrap');
    });
});
