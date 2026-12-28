/** Names of people without video read at 4.5:1 or better in every theme, on every ground they sit on. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AA_TEXT, contrastRatio, relativeLuminance } from '../../theme/contrast';
import { deriveCustomTheme, mixHex } from '../../theme/customTheme';
import { CUSTOM_THEME_PRESETS } from '../../theme/customPresets';
import { DARK_THEME, THEMES, themeCssText, type Theme } from '../../theme/themes';
import { callNameGrounds, callNameInk, type CallNameGround } from './callNameInk';

const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');
const GROUNDS: CallNameGround[] = ['card', 'corner', 'row'];
// A member can build a theme whose page is a mid grey: the hardest ground there is for the pill.
const GREY = deriveCustomTheme({ ...CUSTOM_THEME_PRESETS[1].def, name: 'Grey', colors: { ...CUSTOM_THEME_PRESETS[1].def.colors, bg: '#c9c9c9', panel: '#d2d2d2', surface: '#c4c4c4' } });
const ALL: [string, Theme][] = [
    ...Object.entries(THEMES),
    ...CUSTOM_THEME_PRESETS.map((p): [string, Theme] => [`custom ${p.key}`, deriveCustomTheme(p.def)]),
    ['custom grey', GREY],
];
const ROLE_COLORS = ['#000000', '#ffffff', '#1c2240', '#d1d5db', '#ffe58a', '#3498db', '#e74c3c', '#2ecc71', '#7f7f7f', '#0000ff', '#ffff00', '#ff00ff'];

/** The color a style really paints in this theme (the tokens the helper may answer with). */
const painted = (color: string, on: Theme, where: CallNameGround, t = where === 'corner' ? DARK_THEME : on) => color === 'var(--cl-text)' ? t.palette.text : color === 'var(--cl-faint)' ? t.palette.faint
    : color === 'rgb(var(--cl-bright-rgb) / 0.8)' ? mixHex(t.palette.deep, t.palette.bright, 0.8) : color;
const worst = (color: string, t: Theme, where: CallNameGround) => Math.min(...callNameGrounds(t, where).map((g) => contrastRatio(painted(color, t, where), g)));

describe.each(ALL)('names in the call, theme %s', (_id, theme) => {
    it.each(GROUNDS)('without a role color, on the %s', (where) => {
        expect(worst(callNameInk(null, null, theme, where).style.color as string, theme, where)).toBeGreaterThanOrEqual(AA_TEXT);
    });
    it.each(GROUNDS)('in any role color, one or two, on the %s', (where) => {
        for (const a of ROLE_COLORS) {
            expect(worst(callNameInk(a, null, theme, where).style.color as string, theme, where), a).toBeGreaterThanOrEqual(AA_TEXT);
            for (const b of ROLE_COLORS) {
                const s = callNameInk(a, b, theme, where).style as Record<string, string>;
                for (const c of [s.color, s['--cl-role-a'] ?? s.color, s['--cl-role-b'] ?? s.color]) expect(worst(c, theme, where), `${a} ${b}`).toBeGreaterThanOrEqual(AA_TEXT);
            }
        }
    });
    it('on the stage: a dark tile, a dark pill and a light name, as in the dark theme', () => {
        expect(callNameGrounds(theme, 'corner')).toEqual(callNameGrounds(DARK_THEME, 'corner'));
        expect(relativeLuminance(callNameGrounds(theme, 'corner')[0])).toBeLessThan(0.01);
        expect(callNameInk(null, null, theme, 'corner').style.color).toBe('var(--cl-text)');
        expect(worst('var(--cl-text)', theme, 'corner')).toBeGreaterThan(15);
        for (const c of ROLE_COLORS) expect(worst(callNameInk(c, null, theme, 'corner').style.color as string, theme, 'corner'), c).toBeGreaterThanOrEqual(Math.max(AA_TEXT, theme.nameMinContrast));
        // And that is what the page paints: on the stage every theme declares the dark theme's page, text and line colors again.
        const island = themeCssText(theme).split('\n').find((r) => r.includes('.cl-island-dark')) ?? (theme.id === 'dark' && !theme.customId ? themeCssText(theme) : '');
        for (const k of ['abyss', 'text', 'surface', 'border'] as const) expect(island, k).toContain(`--cl-${k}:${DARK_THEME.palette[k]};`);
    });
    it('a muted person in a row, and the names in the line of people', () => {
        expect(worst(callNameInk('#e74c3c', null, theme, 'row', true).style.color as string, theme, 'row')).toBeGreaterThanOrEqual(AA_TEXT);
        expect(contrastRatio(theme.palette.muted, theme.palette.deep)).toBeGreaterThanOrEqual(AA_TEXT);
    });
});

describe('what it answers', () => {
    it('the old fixed grey was the bug: 1.5:1 on a light panel', () => {
        expect(worst('#d1d5db', THEMES.light, 'card')).toBeLessThan(1.5);
    });
    it('the theme text itself wherever that reads, and a role color as it was picked wherever that reads', () => {
        for (const t of Object.values(THEMES)) for (const where of ['card', 'corner'] as const) expect(callNameInk(null, null, t, where).style.color).toBe('var(--cl-text)');
        expect(callNameInk('#ffe58a', null, THEMES.dark, 'card').style.color).toBe('#ffe58a');
        expect(callNameInk('#ff0000', '#00ff00', THEMES.dark, 'corner').className).toBe('cl-role-gradient');
    });
});

describe('the grounds are the ones on screen', () => {
    it('the card, the corner pill and the row still have the tints this file calculates with', () => {
        const card = src('ParticipantCard.tsx');
        expect(card).toContain('rounded-full bg-pure-white/5 max-w-full');
        expect(src('TileCornerChrome.tsx')).toContain('bg-pure-black/35');
        const stage = src('FullscreenOverlay.tsx');
        expect(stage).toContain('flex items-center justify-center bg-cl-abyss');
        // The stage, and nothing else in there, is dark in every theme; the corner pill exists only on it.
        expect(stage).toMatch(/ref=\{stageRef\}[\s\S]{0,260}className=\{`cl-island-dark /);
        expect(stage.match(/className=[^\n]*cl-island-dark/g)).toHaveLength(1);
        // The light themes' warm button edge must not reach it (custom light themes set the same variable on the root).
        const light = readFileSync(join(__dirname, '../../styles/theme-light.css'), 'utf8');
        expect(light).toContain(':root[data-scheme="light"] #call-fullscreen-root .cl-island-dark { --lt-line: var(--cl-border); }');
        const before = stage.slice(0, stage.indexOf('── STRIP ──'));
        expect(before.match(/cornerChrome \/>/g)).toHaveLength(stage.match(/cornerChrome \/>/g)!.length);
        expect(src('../SidebarConference.tsx')).toContain('overflow-hidden bg-white/[0.04]');
        expect(src('../../index.css')).toMatch(/\.cl-peopleline-name \{[^}]*color: var\(--cl-muted\)/);
    });
    it('no name in the card has a color of its own', () => {
        const card = src('ParticipantCard.tsx');
        expect(card).not.toMatch(/#[0-9a-f]{6}/i);
        expect(card).toContain("callNameInk(roleColor, roleSecondary, theme, cornerChrome ? 'corner' : 'card')");
        expect(card).toContain("callNameInk(roleColor, roleSecondary, theme, 'row', silenced)");
        expect(card).not.toContain('text-white/40');
    });
});
