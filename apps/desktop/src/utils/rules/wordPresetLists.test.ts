import { beforeAll, describe, expect, it } from 'vitest';
import { RULES_LIMITS } from '@cipherline/shared';
import { loadRulesEngine, type RulesEngine } from './index';
import { PRESET_IDS, buildBody, buildRules, emptyPresetState, suggestedPresetsForLevel, type PresetState } from './rulePresets';
import { PROFANITY_SEED, SEXUAL_SEED } from './wordPresetLists';
import { SLUR_SEED } from './slurList';

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

describe.each([['profanity', PROFANITY_SEED], ['sexual_content', SEXUAL_SEED]] as const)('%s list hygiene', (_name, seed) => {
    it('is short, lowercase ASCII, within the engine\'s entry limits, with no duplicates', () => {
        expect(seed.length).toBeGreaterThan(10);
        expect(seed.length).toBeLessThanOrEqual(150);
        expect(new Set(seed).size).toBe(seed.length);
        for (const w of seed) { expect(w).toMatch(/^[a-z0-9 ]+$/); expect(w.length).toBeLessThanOrEqual(RULES_LIMITS.maxEntryChars); }
    });
    it('shares nothing with the slur list (each filter does one job)', () => {
        const slurs = new Set(SLUR_SEED);
        expect(seed.filter(w => slurs.has(w))).toEqual([]);
    });
});

describe('the new presets', () => {
    it('exist, are OFF by default, and no protection level switches them on (only the slur filter is ever suggested)', () => {
        expect(PRESET_IDS).toContain('profanity');
        expect(PRESET_IDS).toContain('sexual_content');
        expect(buildRules(emptyPresetState()).rules).toEqual([]);
        for (const level of ['off', 'relaxed', 'balanced', 'strict', undefined]) {
            const s = suggestedPresetsForLevel(level);
            expect(s.profanity).toBeUndefined();
            expect(s.sexual_content).toBeUndefined();
        }
    });

    it('switched on, each is one valid rule over its own ENCRYPTED list; the signed document holds no word', () => {
        const state: PresetState = { ...emptyPresetState(), enabled: { profanity: true, sexual_content: true } };
        const built = buildRules(state);
        expect(built.rules.map(r => r.id)).toEqual(['preset.profanity', 'preset.sexual_content']);
        expect(built.lists.map(l => [l.id, l.source])).toEqual([['preset.profanity', 'client_part'], ['preset.sexual_content', 'client_part']]);
        expect(built.extraClientLists).toEqual({ 'preset.profanity': [...PROFANITY_SEED], 'preset.sexual_content': [...SEXUAL_SEED] });
        const doc = JSON.stringify(built.rules) + JSON.stringify(built.lists);
        for (const w of [...PROFANITY_SEED, ...SEXUAL_SEED]) expect(doc.includes(`"${w}"`), 'a list word is in the signed part').toBe(false);
    });

    it('enforced by the real engine: a list word blocks (also with look-alike letters, caps and stretched letters); an ordinary sentence does not', () => {
        const state: PresetState = { ...emptyPresetState(), enabled: { profanity: true, sexual_content: true } };
        const built = buildRules(state);
        const entries = built.extraClientLists!;
        const lists = built.lists.map(l => ({ ...l, content_hash: engine.listHash(entries[l.id]) }));
        const body = buildBody({ serverId: 's', version: 1, prevHash: null, signer: { user_id: 'u', device_id: 'd' }, createdAt: 1, built: { ...built, lists } });
        const set = engine.loadUnverified(body, entries);
        expect(set.info.warnings).toEqual([]);
        const v = (text: string) => set.evaluate({ channel_id: 'c', now: 1_800_000_000 }, { text }, 'pre_send').outcome;
        const p = PROFANITY_SEED[0]; const x = SEXUAL_SEED[0];
        expect(v(`well ${p} that`)).toBe('block');
        expect(v(`WELL ${p.toUpperCase()} THAT`)).toBe('block');
        expect(v(`look at this ${x}`)).toBe('block');
        expect(v(`${p[0]}${p[1].repeat(3)}${p.slice(2)}`)).toBe('block'); // a stretched letter
        expect(v('a perfectly nice afternoon in the garden')).toBe('allow');
        set.dispose();
    });
});
