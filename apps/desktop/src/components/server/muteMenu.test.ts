/**
 * The "Mute <noun>" / "Unmute <noun>" rows are WHOLE phrases per noun (owner
 * 2026-12-07, "Yes, fix it"). They used to be `t('Mute {noun}', { noun })` with
 * an English noun dropped into the translated frame, so a Spanish user read
 * "Silenciar Channel". Every locale must now carry its own translation for every
 * noun, and buildMuteItems must use it in both the muted and unmuted states.
 */
import { afterEach, describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setActiveCatalog } from '../../i18n/core';
import type { ChannelMuteApi } from '../../contexts/ChannelMuteContext';
import type { ContextMenuItem } from '../primitives/ContextMenu';
import { muteLabels, type MuteNoun } from '../../utils/channelMute';
import { buildMuteItems, MutedGlyph } from './muteMenu';

const NOUNS: MuteNoun[] = ['Server', 'Group', 'Conversation', 'Channel', 'Category', 'Sub-category'];
const LOCALE_DIR = join(__dirname, '../../i18n/locales');
const LOCALES = readdirSync(LOCALE_DIR).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''));
const catalogOf = (lang: string) => JSON.parse(readFileSync(join(LOCALE_DIR, `${lang}.json`), 'utf8')) as Record<string, string>;

afterEach(() => setActiveCatalog('en', null));

type Row = Extract<ContextMenuItem, { label: string }>;
/** buildMuteItems only returns action rows; narrow the union for the assertions. */
const build = (...a: Parameters<typeof buildMuteItems>) => buildMuteItems(...a) as Row[];

const api = (mutes: ChannelMuteApi['mutes'] = {}): ChannelMuteApi => ({
    mutes, now: Date.now(), isMuted: (id: string | null | undefined) => !!id && id in mutes,
    mute: () => {}, unmute: () => {}, migrateLegacyMutes: () => {},
} as unknown as ChannelMuteApi);

describe('muteLabels', () => {
    it('English: one whole phrase per noun', () => {
        for (const n of NOUNS) expect(muteLabels(n)).toEqual({ mute: `Mute ${n}`, unmute: `Unmute ${n}` });
    });

    it('there is a locale catalog to check (the loop below is not vacuous)', () => {
        expect(LOCALES.length).toBeGreaterThanOrEqual(16);
        expect(LOCALES).toContain('es');
    });

    it.each(LOCALES)('%s: every noun is translated, and no English noun leaks in', lang => {
        setActiveCatalog(lang, catalogOf(lang));
        for (const n of NOUNS) {
            const { mute, unmute } = muteLabels(n);
            expect(mute, `${lang} Mute ${n}`).not.toBe(`Mute ${n}`);
            expect(unmute, `${lang} Unmute ${n}`).not.toBe(`Unmute ${n}`);
            expect(mute).not.toBe(unmute);
            // "Server" is the native word in several languages (de, id, it, nl); the other nouns never are.
            if (n !== 'Server') {
                expect(mute, `${lang} Mute ${n}`).not.toContain(n);
                expect(unmute, `${lang} Unmute ${n}`).not.toContain(n);
            }
        }
    });

    it('the reported case: Spanish reads "Silenciar canal", not "Silenciar Channel"', () => {
        setActiveCatalog('es', catalogOf('es'));
        expect(muteLabels('Channel').mute).toBe('Silenciar canal');
    });
});

describe('buildMuteItems uses the per-noun phrase', () => {
    it('unmuted → "Mute <noun>" with the duration submenu', () => {
        setActiveCatalog('es', catalogOf('es'));
        const items = build(api(), 'ch1', 'Channel');
        expect(items).toHaveLength(1);
        expect(items[0].label).toBe('Silenciar canal');
        expect(items[0].submenu?.length).toBeGreaterThan(0);
    });

    it('muted → "Unmute <noun>" plus the hint row', () => {
        setActiveCatalog('es', catalogOf('es'));
        const items = build(api({ cat1: { until: null } }), 'cat1', 'Category');
        expect(items.map(i => i.label)[0]).toBe('Dejar de silenciar la categoría');
        expect(items).toHaveLength(2);
        expect(items[1].disabled).toBe(true);
    });

    it('English stays English', () => {
        expect(build(api(), 'g', 'Group')[0].label).toBe('Mute Group');
        expect(build(api({ s: { until: null } }), 's', 'Server')[0].label).toBe('Unmute Server');
    });
});

/**
 * The bare "Muted" is the mute STATE (the muted-channel glyph's tooltip, the server
 * notification level "Muted"). It used to be shared with the card colour token
 * "muted", and the catalogs translated the colour (fr "Discret", zh "柔和"), so a
 * muted channel's tooltip read "Discret" in French. The colour now has its own id,
 * "Subtle". Oracle: each catalog's own "(muted)" state word, minus the brackets.
 */
describe('the bare "Muted" is the mute state', () => {
    const stateWord = (c: Record<string, string>) => c['(muted)'].replace(/^[(（]\s*|\s*[)）]$/g, '');

    it.each(LOCALES)('%s: "Muted" reads like the catalog\'s own "(muted)", and differs from the colour "Subtle"', lang => {
        const c = catalogOf(lang);
        expect(c['(muted)'], `${lang} has "(muted)"`).toBeTruthy();
        expect(c['Muted'].toLocaleLowerCase(lang)).toBe(stateWord(c).toLocaleLowerCase(lang));
        expect(c['Subtle'], `${lang} has "Subtle"`).toBeTruthy();
        expect(c['Subtle']).not.toBe(c['Muted']);
    });

    it('the reported case: the muted-channel glyph reads "En sourdine" in French, not "Discret"', () => {
        setActiveCatalog('fr', catalogOf('fr'));
        const html = renderToStaticMarkup(React.createElement(MutedGlyph));
        expect(html).toContain('title="En sourdine"');
        expect(html).not.toContain('Discret');
    });
});
