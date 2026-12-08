/**
 * The card colour token `muted` is labelled "Subtle" (its own id). It used to be
 * the bare "Muted", the same id as the mute STATE, so one translation had to
 * serve both and the catalogs picked the colour; fixing "Muted" for the state
 * must not turn this colour into "En sourdine" / "已静音".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setActiveCatalog } from '../../i18n/core';

// The colour picker's tree reads matchMedia (reduced-motion) while rendering.
vi.hoisted(() => {
    const g = globalThis as { window?: Record<string, unknown> };
    g.window ??= globalThis as unknown as Record<string, unknown>;
    g.window.matchMedia = (q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    });
});
const { CardColorField } = await import('./CardColorField');

const catalogOf = (lang: string) => JSON.parse(readFileSync(join(__dirname, '../../i18n/locales', `${lang}.json`), 'utf8')) as Record<string, string>;
afterEach(() => setActiveCatalog('en', null));

/** The title of the `muted` theme-colour swatch. */
function mutedSwatchTitle(): string {
    const html = renderToStaticMarkup(React.createElement(CardColorField, { label: 'Text', value: null, onChange: () => {} }));
    const m = html.match(/<button[^>]*data-token="muted"[^>]*>/);
    expect(m, 'the muted swatch renders').toBeTruthy();
    return (m![0].match(/title="([^"]*)"/) ?? [])[1] ?? '';
}

describe('CardColorField: the "muted" colour is called Subtle', () => {
    it('English: "Subtle (theme colour…)"', () => {
        expect(mutedSwatchTitle().startsWith('Subtle (')).toBe(true);
    });

    it.each([['fr', 'Discret', 'En sourdine'], ['zh-CN', '柔和', '已静音'], ['de', 'Dezent', 'Stummgeschaltet']])(
        '%s: the colour reads %s, never the mute state %s', (lang, colour, state) => {
            setActiveCatalog(lang, catalogOf(lang));
            const title = mutedSwatchTitle();
            expect(title.startsWith(colour)).toBe(true);
            expect(title).not.toContain(state);
        });
});
