/**
 * "Block slurs" (owner decision D5): the built-in preset list, its place in the Balanced / Strict / Relaxed protection levels, that the real
 * matcher catches the variants people use, that a custom word list is unaffected, and that the words travel like a custom list (encrypted
 * policy message, only a hash in the signed document).
 *
 * THIS FILE NEVER SPELLS A SLUR. Every input is built from `SLUR_SEED` (or sliced out of it), so a snapshot, a failure message or a log line
 * from here carries no slur text beyond the list file itself. Failure messages name an INDEX, not the word.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { minEngineFor } from '@cipherline/shared';
import { loadRulesEngine, type RulesEngine } from './index';
import {
    PRESET_COPY, SLUR_LIST_ID, buildBody, buildRules, emptyPresetState, presetUnavailableReason, stateFromDocument, suggestedPresetsForLevel, withResponse, type PresetState,
} from './rulePresets';
import { SLUR_SEED } from './presetLists';
import { SERVER } from './rulesTestKit';

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const slursOn = (extra: Partial<PresetState> = {}): PresetState => ({ ...emptyPresetState(), enabled: { slurs: true }, ...extra });

function compile(state: PresetState) {
    const built = buildRules(state);
    const lists: Record<string, string[]> = {};
    if (built.customList) lists['custom.words'] = built.customList;
    if (built.slurList) lists[SLUR_LIST_ID] = built.slurList;
    const doc = {
        schema: 'cipherline.ruleset/v1', server_id: SERVER, version: 1, prev_hash: null, min_engine: minEngineFor(built.rules), signer: { user_id: 'u', device_id: 'd' }, created_at: 1,
        rules: built.rules, lists: built.lists.map(l => (l.source === 'client_part' ? { ...l, content_hash: engine.listHash(lists[l.id] ?? []) } : l)),
    };
    return { built, set: engine.loadUnverified(doc as never, lists) };
}
const outcome = (state: PresetState, text: string, mode: 'pre_send' | 'on_receipt' = 'pre_send') => {
    const { set } = compile(state);
    try { return set.evaluate({ channel_id: 'c1', now: 1 }, { text }, mode).outcome; } finally { set.dispose(); }
};

// The tricks the engine's folding is specified to see through (docs/plans/mod-phase3-engine.md 6.2). Built here from list entries, never typed out.
const LEET: Record<string, string> = { a: '4', e: '3', i: '1', o: '0', s: '5' };
const leet = (w: string) => w.replace(/[aeios]/g, c => LEET[c]);
const shout = (w: string) => w.toUpperCase();
const fullwidth = (w: string) => w.replace(/[a-z]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
const accented = (w: string) => w.replace(/[aeiou]/g, c => `${c}\u0301`);
const hidden = (w: string) => w.replace(/[a-z]/g, (c, i) => (i % 2 ? `${c}\u200b` : c));
const CYR: Record<string, string> = { a: '\u0430', e: '\u0435', o: '\u043e', p: '\u0440', c: '\u0441' };
const cyrillic = (w: string) => w.replace(/[aeopc]/g, c => CYR[c]);
const padded = (w: string) => w.replace(/ /g, '   ');
const stretched = (w: string) => w.replace(/[a-z]/g, c => c + c + c);
const spaced = (w: string) => w.split('').join(' ');
const dotted = (w: string) => w.split('').join('.');

/** Entries of the list, with the index named so a failure never prints the word. */
const each = (f: (w: string, i: number) => void) => SLUR_SEED.forEach((w, i) => f(w, i));

describe('the list itself', () => {
    it('is non-empty, lowercase ASCII, within the engine limits, and has no duplicates', () => {
        expect(SLUR_SEED.length).toBeGreaterThan(20);
        expect(SLUR_SEED.length).toBeLessThanOrEqual(1000);
        const bad: number[] = [];
        each((w, i) => { if (!/^[a-z]+( [a-z]+)*$/.test(w) || w.length > 60) bad.push(i); });
        expect(bad).toEqual([]);
        expect(new Set(SLUR_SEED).size).toBe(SLUR_SEED.length);
    });
    it('the preset is available (the old "not bundled yet" refusal is gone)', () => {
        expect(presetUnavailableReason('slurs')).toBeNull();
    });
    it('the member-facing blurb describes the filter without quoting any entry', () => {
        const blurb = PRESET_COPY.slurs.blurb + PRESET_COPY.slurs.label;
        const hits: number[] = []; each((w, i) => { if (blurb.toLowerCase().includes(w)) hits.push(i); });
        expect(hits).toEqual([]);
    });
});

describe('preset on / off, and the protection levels', () => {
    it('off by default: an untouched Rules screen builds no slur rule and no slur list', () => {
        const b = buildRules(emptyPresetState());
        expect(b.rules).toEqual([]);
        expect(b.slurList).toBeNull();
    });
    it('on: one keyword rule over the built-in list with look-alike folding, block + alert the moderators', () => {
        const b = buildRules(slursOn());
        expect(b.rules).toHaveLength(1);
        expect(b.rules[0]).toMatchObject({ id: 'preset.slurs', kind: 'keywords', params: { lists: [SLUR_LIST_ID], leet: true, whole_word: true }, actions: [{ type: 'block' }, { type: 'flag' }] });
        expect(b.slurList).toEqual([...SLUR_SEED]);
    });
    it('Balanced and Strict suggest it on; Relaxed (and nothing / unknown) suggests nothing', () => {
        expect(suggestedPresetsForLevel('balanced')).toEqual({ slurs: true });
        expect(suggestedPresetsForLevel('strict')).toEqual({ slurs: true });
        expect(suggestedPresetsForLevel('relaxed')).toEqual({});
        expect(suggestedPresetsForLevel(undefined)).toEqual({});
        expect(suggestedPresetsForLevel('lockdown')).toEqual({});
    });
    it('the suggestion never turns on any other filter', () => {
        for (const lv of ['relaxed', 'balanced', 'strict']) expect(Object.keys(suggestedPresetsForLevel(lv)).filter(k => k !== 'slurs')).toEqual([]);
    });
    it('editable by owners: every response works and Off removes the rule and the list again', () => {
        const base = slursOn();
        expect(buildRules(withResponse(base, 'slurs', 'hide')).rules[0].actions).toEqual([{ type: 'hide' }, { type: 'flag' }]);
        expect(buildRules(withResponse(base, 'slurs', 'alert')).rules[0].actions).toEqual([{ type: 'flag' }]);
        expect(buildRules(withResponse(base, 'slurs', 'test')).rules[0].mode).toBe('test');
        const off = buildRules(withResponse(base, 'slurs', 'off'));
        expect(off.rules).toEqual([]);
        expect(off.slurList).toBeNull();
        expect(off.lists).toEqual([]);
    });
    it('scope, skipped roles and the member note carry through, like any filter', () => {
        const s = slursOn({ advanced: { slurs: { scope: { channels: 'exclude', channel_ids: ['c-mods'] }, exempt_roles: ['r1'], explanation: 'Keep it kind.' } } });
        expect(buildRules(s).rules[0]).toMatchObject({ scope: { channels: 'exclude', channel_ids: ['c-mods'] }, exempt_roles: ['r1'], explanation: 'Keep it kind.' });
    });
    it('a published document reads back as "on" with no list entries in it', () => {
        const b = buildRules(slursOn());
        expect(stateFromDocument({ rules: b.rules, lists: b.lists }, null).state.enabled.slurs).toBe(true);
    });
});

describe('the real matcher catches the variants (built from the list, no word typed here)', () => {
    it('blocks every entry as written', () => {
        const missed: number[] = [];
        each((w, i) => { if (outcome(slursOn(), `you ${w} you`) !== 'block') missed.push(i); });
        expect(missed).toEqual([]);
    });
    it.each([
        ['UPPERCASE', shout],
        ['look-alike digits (leetspeak)', leet],
        ['full-width letters', fullwidth],
        ['accents on the vowels', accented],
        ['hidden zero-width characters', hidden],
        ['Cyrillic look-alike letters', cyrillic],
    ])('blocks %s', (_n, f) => {
        const missed: number[] = [];
        each((w, i) => { if (outcome(slursOn(), `so ${f(w)} here`) !== 'block') missed.push(i); });
        expect(missed).toEqual([]);
    });
    it('blocks stretched letters (every letter tripled) for every entry', () => {
        const missed: number[] = [];
        each((w, i) => { if (outcome(slursOn(), `so ${stretched(w)} here`) !== 'block') missed.push(i); });
        expect(missed).toEqual([]);
    });
    it('blocks letters spaced apart, for every single-word entry of 4 or more letters', () => {
        const words = SLUR_SEED.filter(w => /^[a-z]{4,}$/.test(w));
        expect(words.length).toBeGreaterThan(20);
        const missed: number[] = [];
        SLUR_SEED.forEach((w, i) => {
            if (!/^[a-z]{4,}$/.test(w)) return;
            for (const f of [spaced, dotted]) if (outcome(slursOn(), `so ${f(w)} here`) !== 'block') missed.push(i);
        });
        expect(missed).toEqual([]);
    });
    it('does not match a spaced word shorter than 4 letters (too easy to hit by accident)', () => {
        const short = SLUR_SEED.filter(w => /^[a-z]{1,3}$/.test(w));
        for (const w of short) expect(outcome(slursOn(), `so ${spaced(w)} here`)).toBe('allow');
    });
    it('everyday sentences with single letters and stretched words stay allowed', () => {
        for (const t of ['I a m so happy', 'a b c d e f g', 'Plan A B C D then E', 'soooo goooood to see you', 'hellooooo everyone', 'x y z a b', 'I need a b c d', 'Q & A: the l i s t']) {
            expect(outcome(slursOn(), t)).toBe('allow');
        }
    });
    it('a phrase with extra spaces inside it is still the phrase', () => {
        const phrases = SLUR_SEED.filter(w => w.includes(' '));
        expect(phrases.length).toBeGreaterThan(0);
        for (const w of phrases) expect(outcome(slursOn(), `so ${padded(w)} here`)).toBe('block');
    });
    it('a hidden-on-receipt response still hides the same variants for everyone else', () => {
        const w = SLUR_SEED[0];
        expect(outcome(withResponse(slursOn(), 'slurs', 'hide'), `x ${leet(w)} y`, 'on_receipt')).toBe('hide');
    });
    it('does not block ordinary sentences, names that merely contain an entry, or clean text', () => {
        const clean = [
            'good morning everyone, the meeting is at noon', 'Pakistan and Pakistani food are great', 'I use a cigarette-free office', 'the Troon golf course is lovely',
            'please do not retire early', 'my grandpa is a sambo champion', 'a chink in the armour', 'the dyke held back the sea', 'hello, how is the build going?',
        ];
        for (const t of clean) expect(outcome(slursOn(), t)).toBe('allow');
        // An entry as a fragment inside a longer, different word is not a hit (whole-word matching).
        const w = SLUR_SEED.find(x => !x.includes(' '))!;
        expect(outcome(slursOn(), `${w}xyz and abc${w}`)).toBe('allow');
    });
});

describe('custom lists are unaffected', () => {
    it('the custom list still blocks its own words with slurs ON, and the slur list never absorbs them', () => {
        const s = slursOn({ enabled: { slurs: true, custom_words: true }, customWords: ['zorbleflux'] });
        expect(outcome(s, 'hello zorbleflux')).toBe('block');
        expect(outcome(s, 'hello there')).toBe('allow');
        const b = buildRules(s);
        expect(b.customList).toEqual(['zorbleflux']);
        expect(b.slurList).toEqual([...SLUR_SEED]);
        expect(b.slurList).not.toContain('zorbleflux');
    });
    it('the custom list works alone (slurs off) exactly as before', () => {
        const s: PresetState = { ...emptyPresetState(), enabled: { custom_words: true }, customWords: ['zorbleflux'] };
        expect(outcome(s, 'hello zorbleflux')).toBe('block');
        expect(buildRules(s).slurList).toBeNull();
        expect(outcome(s, `you ${SLUR_SEED[0]} you`)).toBe('allow');
    });
    it('the custom list sees stretched and spaced letters too (all word lists, not only the built-in one)', () => {
        const s: PresetState = { ...emptyPresetState(), enabled: { custom_words: true }, customWords: ['zorbleflux', 'zap'] };
        expect(outcome(s, 'hello zzzorrrbleflllux')).toBe('block');
        expect(outcome(s, 'hello z o r b l e f l u x')).toBe('block');
        expect(outcome(s, 'hello zaaap')).toBe('block');
        expect(outcome(s, 'hello z a p')).toBe('allow'); // 3 letters: never matched spaced apart
    });
    it('two client lists get two distinct ids and hashes', () => {
        const b = buildRules(slursOn({ enabled: { slurs: true, custom_words: true }, customWords: ['zorbleflux'] }));
        expect(b.lists.map(l => l.id).sort()).toEqual(['custom.words', SLUR_LIST_ID].sort());
        expect(engine.listHash([...SLUR_SEED])).not.toBe(engine.listHash(['zorbleflux']));
    });
});

describe('rule format level: the new matching is additive and never raises the floor', () => {
    const body = (state: PresetState) => buildBody({ serverId: SERVER, version: 1, prevHash: null, signer: { user_id: 'u', device_id: 'd' }, createdAt: 1, built: buildRules(state) });
    it('a word-list rule carries params.norm, is still a plain level-1 rule, and the set does NOT need engine 2', () => {
        for (const p of ['slurs', 'custom_words'] as const) {
            const b = body({ ...emptyPresetState(), enabled: { [p]: true }, customWords: ['zorbleflux'] });
            expect(b.rules[0].requires).toBeUndefined();
            expect(b.rules[0].params).toMatchObject({ norm: ['stretch', 'spaced'] });
            expect(b.min_engine).toBe(1);
        }
    });
    it('a set with no word list is at engine 1 too', () => {
        const b = body({ ...emptyPresetState(), enabled: { invite_links: true, risky_files: true, caps_spam: true } });
        expect(b.rules.every(r => r.requires === undefined)).toBe(true);
        expect(b.min_engine).toBe(1);
    });
});
