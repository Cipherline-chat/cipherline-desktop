/**
 * Text that was hard to read in the light theme (tester reports, 2026-12): the
 * "New unreads" pill and the orange moderator rows of the person menu. Each rule
 * is read from the stylesheet, its colour resolved through every built-in theme,
 * and held to 4.5:1 against what is actually painted behind it.
 */
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AA_TEXT, contrastRatio } from '../theme/contrast';
import { THEMES, type PaletteToken, type Theme } from '../theme/themes';

const here = dirname(fileURLToPath(import.meta.url));
const css = (name: string) => readFileSync(join(here, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const PILL = css('offscreen-unread.css');
const KIT = css('cl-kit-ext.css');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(sheet: string, selector: string): string {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?:^|[}\\n])\\s*${esc}\\s*\\{([^}]*)\\}`).exec(sheet);
    if (!m) throw new Error(`no rule ${selector}`);
    return m[1];
}

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => `#${c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
/** `color-mix(in srgb, a p%, b)` and alpha-over alike. */
const mix = (a: string, p: number, b: string) => hex(rgb(a).map((v, i) => v * p + rgb(b)[i] * (1 - p)));

/** A literal `#rrggbb` or `var(--cl-token…)` as this theme paints it. */
function colour(theme: Theme, value: string): string {
    const v = value.trim();
    if (/^#[0-9a-f]{6}$/i.test(v)) return v;
    const m = /^var\(--cl-([a-z-]+?)(?:\s*,.*)?\)$/.exec(v);
    const c = m && theme.palette[m[1] as PaletteToken];
    if (!c) throw new Error(`cannot resolve ${value}`);
    return c;
}

const prop = (body: string, name: string) => {
    const m = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(body);
    if (!m) throw new Error(`no ${name}`);
    return m[1].trim();
};

describe.each(Object.values(THEMES))('theme $id', theme => {
    const deep = theme.palette.deep;

    it('"New unreads" pill text reads at 4.5:1, resting and hovered', () => {
        const body = rule(PILL, '.cl-unread-pill--unread');
        const fg = colour(theme, prop(body, '--cl-unread-pill-fg'));
        for (const name of ['--cl-unread-pill-bg', '--cl-unread-pill-bg-hover']) {
            const m = /color-mix\(in srgb,\s*var\(--cl-deep\)\s*(\d+)%,\s*var\(--cl-lume\)\s*\d+%\)/.exec(prop(body, name));
            expect(m, name).not.toBeNull();
            const bg = mix(deep, Number(m![1]) / 100, theme.palette.lume);
            expect(contrastRatio(fg, bg), `${name}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(AA_TEXT);
        }
    });

    it('moderator rows of the person menu read at 4.5:1, resting and hovered', () => {
        const fg = colour(theme, prop(rule(KIT, '.ctxm-row--mod'), 'color'));
        const hover = prop(rule(KIT, '.ctxm-row--mod:hover:not(:disabled),.ctxm-row--mod.focus:not(:disabled),.ctxm-row--mod:focus-visible'), 'background');
        const alpha = Number(/(\.\d+)\s*\)$/.exec(hover)![1]);
        const tint = /--cl-glow-rgb/.test(hover) ? theme.palette.glow : hex(/rgba\((\d+),(\d+),(\d+)/.exec(hover)!.slice(1).map(Number));
        expect(contrastRatio(fg, deep)).toBeGreaterThanOrEqual(AA_TEXT);
        expect(contrastRatio(fg, mix(tint, alpha, deep))).toBeGreaterThanOrEqual(AA_TEXT);
    });
});
