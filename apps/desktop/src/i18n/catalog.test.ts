/**
 * The translation catalogs (src/i18n/locales/<code>.json) against the English
 * source messages (src/i18n/messages.json, written by scripts/i18n/extract.mjs):
 * every translation must parse, keep every {placeholder} and <tag>, keep brand
 * names, and give each plural every category the language needs. A MISSING
 * translation is not a failure here (the app shows English for it, and a new
 * string must not block every other branch); `node scripts/i18n/extract.mjs
 * --check` is the completeness gate before a release.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs tooling, no type declarations
import { collectMessages, validateTranslation } from '../../scripts/i18n/catalog-lib.mjs';
// @ts-expect-error -- plain .mjs tooling, no type declarations
import { listSourceFiles, DESKTOP_DIR, I18N_DIR } from '../../scripts/i18n/files.mjs';
import { LANGUAGES, SOURCE_LANGUAGE } from './languages';
import { parseIcu } from './icu';

const messagesPath = path.join(I18N_DIR, 'messages.json');
const messages = JSON.parse(fs.readFileSync(messagesPath, 'utf8')) as Record<string, unknown>;
const ids = Object.keys(messages);

describe('i18n catalogs', () => {
    it('messages.json matches the source (run node scripts/i18n/extract.mjs)', () => {
        const { messages: live, problems } = collectMessages(listSourceFiles(['src']), DESKTOP_DIR) as { messages: Map<string, unknown>; problems: string[] };
        expect(problems).toEqual([]);
        const missing = [...live.keys()].filter(id => !(id in messages));
        const stale = ids.filter(id => !live.has(id));
        expect({ missing: missing.slice(0, 20), stale: stale.slice(0, 20) }).toEqual({ missing: [], stale: [] });
    }, 120_000);

    it('every source message is valid ICU', () => {
        const bad = ids.filter(id => { try { parseIcu(id); return false; } catch { return true; } });
        expect(bad).toEqual([]);
    });

    for (const lang of LANGUAGES) {
        if (lang.code === SOURCE_LANGUAGE) continue;
        it(`${lang.code}: translations are well-formed`, () => {
            const file = path.join(I18N_DIR, 'locales', `${lang.code}.json`);
            expect(fs.existsSync(file), `${file} missing`).toBe(true);
            const cat = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>;
            const problems: string[] = [];
            for (const [id, tr] of Object.entries(cat)) {
                if (!(id in messages)) continue; // stale entries are harmless (extract reports them)
                const errs = validateTranslation(id, tr, lang.code) as string[];
                if (errs.length) problems.push(`${JSON.stringify(id).slice(0, 80)}: ${errs.join('; ')}`);
            }
            expect(problems.slice(0, 30), `${problems.length} invalid`).toEqual([]);
            const missing = ids.filter(id => !(id in cat)).length;
            if (missing) console.warn(`[i18n] ${lang.code}: ${missing} of ${ids.length} messages untranslated (English shown)`);
        });
    }
});
