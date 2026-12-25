/**
 * The Filters page's logic (SPEC 5.4): the "What happens" responses, inline-tunable numbers, the new "Block risky files" preset, and
 * the file facts reaching the engine. Pure model + the real WASM engine; no React.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadRulesEngine, type RulesEngine } from './index';
import {
    PRESET_IDS, RISKY_FILE_EXTS, TUNE_LIMITS, buildRules, emptyPresetState, presetBlurb, responseOf, responsesFor, stateFromDocument, tuneOf, withResponse,
    type PresetId, type PresetState,
} from './rulePresets';
import { summariseRules } from './rulesCopy';
import { SERVER } from './rulesTestKit';

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const load = (state: PresetState) => {
    const built = buildRules(state);
    return engine.loadUnverified({
        schema: 'cipherline.ruleset/v1', server_id: SERVER, version: 1, prev_hash: null, min_engine: 1, signer: { user_id: 'u', device_id: 'd' },
        created_at: 1, rules: built.rules, lists: built.lists.map(l => (l.source === 'client_part' ? { ...l, content_hash: engine.listHash(built.customList ?? []) } : l)),
    } as never, { 'custom.words': built.customList ?? [] });
};
const ev = (state: PresetState, msg: Parameters<ReturnType<typeof load>['evaluate']>[1], mode: 'pre_send' | 'on_receipt' = 'pre_send') => {
    const set = load(state);
    try { return set.evaluate({ channel_id: 'c1', now: 1 }, msg, mode); } finally { set.dispose(); }
};

describe('"What happens" responses', () => {
    it('starts Off; each response maps to exactly one state and back', () => {
        let s = emptyPresetState();
        expect(responseOf(s, 'invite_links')).toBe('off');
        for (const r of ['block', 'hide', 'alert', 'test'] as const) {
            s = withResponse(s, 'invite_links', r);
            expect(responseOf(s, 'invite_links')).toBe(r);
            expect(s.enabled.invite_links).toBe(true);
        }
        s = withResponse(s, 'invite_links', 'off');
        expect(responseOf(s, 'invite_links')).toBe('off');
        expect(s.advanced.invite_links).toBeUndefined(); // an Off filter leaves no residue, so toggling on and off is not "unsaved changes"
    });

    it('switching response keeps scope, roles and the note', () => {
        let s = withResponse(emptyPresetState(), 'caps_spam', 'block');
        s = { ...s, advanced: { caps_spam: { ...s.advanced.caps_spam, exempt_roles: ['r1'], explanation: 'Please ease off the caps.' } } };
        s = withResponse(s, 'caps_spam', 'test');
        expect(s.advanced.caps_spam).toMatchObject({ exempt_roles: ['r1'], explanation: 'Please ease off the caps.', test_only: true });
        s = withResponse(s, 'caps_spam', 'block');
        expect(s.advanced.caps_spam?.test_only).toBeUndefined();
    });

    it('Block stops the sender; Hide only hides on receipt; Tell mods only never blocks or hides; Test only never acts', () => {
        const msg = { text: 'join https://discord.gg/abc' };
        const run = (r: 'block' | 'hide' | 'alert' | 'test', mode: 'pre_send' | 'on_receipt') => ev(withResponse(emptyPresetState(), 'invite_links', r), msg, mode);
        expect(run('block', 'pre_send').outcome).toBe('block');
        expect(run('hide', 'pre_send').outcome).not.toBe('block');
        expect(run('hide', 'on_receipt').outcome).toBe('hide');
        expect(run('alert', 'pre_send').outcome).not.toBe('block');
        expect(run('alert', 'on_receipt').outcome).not.toBe('hide');
        expect(run('test', 'pre_send').outcome).toBe('allow');
        expect(run('test', 'pre_send').test_hits.length).toBe(1);
    });

    it('every response round-trips through a published document', () => {
        for (const r of ['block', 'hide', 'alert', 'test'] as const) {
            const built = buildRules(withResponse(emptyPresetState(), 'mention_spam', r));
            const back = stateFromDocument({ rules: built.rules, lists: built.lists }, null);
            expect(responseOf(back.state, 'mention_spam')).toBe(r);
        }
    });

    it('file filters only offer Block, Test only and Off (hiding and alerting act on text the receiver can see)', () => {
        expect(responsesFor('risky_files')).toEqual(['block', 'test', 'off']);
        expect(responsesFor('invite_links')).toEqual(['block', 'hide', 'alert', 'test', 'off']);
    });
});

describe('inline numbers', () => {
    it('defaults match the old fixed presets, so an untouched filter publishes exactly what it used to', () => {
        const t = tuneOf(undefined);
        expect(t).toMatchObject({ max: 5, emojiMax: 10, capsPercent: 70, count: 3, windowSecs: 60 });
        const rules = buildRules({ ...emptyPresetState(), enabled: { mention_spam: true, caps_spam: true, emoji_spam: true, repeat_spam: true } }).rules;
        const by = (id: string) => rules.find(r => r.id === `preset.${id}`)!.params;
        expect(by('mention_spam')).toEqual({ max: 5 });
        expect(by('caps_spam')).toEqual({ max_permille: 700, min_letters: 12 });
        expect(by('emoji_spam')).toEqual({ max: 10 });
        expect(by('repeat_spam')).toEqual({ count: 3, window_secs: 60, min_chars: 4 });
    });

    it('tuned numbers reach the rule, are clamped to sane limits, and read back', () => {
        const s: PresetState = {
            ...emptyPresetState(),
            enabled: { mention_spam: true, caps_spam: true, repeat_spam: true },
            advanced: { mention_spam: { tune: { max: 2 } }, caps_spam: { tune: { capsPercent: 5 } }, repeat_spam: { tune: { count: 4, windowSecs: 30 } } },
        };
        const rules = buildRules(s).rules;
        const by = (id: string) => rules.find(r => r.id === `preset.${id}`)!.params as Record<string, number>;
        expect(by('mention_spam').max).toBe(2);
        expect(by('caps_spam').max_permille).toBe(TUNE_LIMITS.capsPercent.min * 10); // 5% is clamped up to the floor
        expect(by('repeat_spam')).toMatchObject({ count: 4, window_secs: 30 });
        const back = stateFromDocument({ rules, lists: [] }, null).state;
        expect(back.advanced.mention_spam?.tune).toEqual({ max: 2 });
        expect(back.advanced.repeat_spam?.tune).toEqual({ count: 4, windowSecs: 30 });
    });

    it('the one-line description follows the numbers', () => {
        expect(presetBlurb('mention_spam', { tune: { max: 3 } })).toBe('A message can mention at most 3 people or roles.');
        expect(presetBlurb('mention_spam', { tune: { max: 1 } })).toContain('1 person or role');
        expect(presetBlurb('repeat_spam', { tune: { count: 5, windowSecs: 120 } })).toBe('The same message sent 5 times in 2 minutes is stopped.');
        expect(presetBlurb('repeat_spam')).toContain('3 times in 1 minute');
    });
});

describe('Block risky files', () => {
    const on = withResponse(emptyPresetState(), 'risky_files', 'block');
    const att = (name: string) => ({ text: '', attachments: [{ name, mime: '', size: 1000 }] });

    it('is in the preset list, starts OFF, and is one valid engine rule (kind attachments)', () => {
        expect(PRESET_IDS).toContain('risky_files');
        expect(buildRules(emptyPresetState()).rules).toEqual([]);
        const rule = buildRules(on).rules[0];
        expect(rule).toMatchObject({ id: 'preset.risky_files', kind: 'attachments' });
        const set = load(on);
        expect(set.info.warnings).toEqual([]);
        expect(set.info.unsupported).toEqual([]);
        set.dispose();
    });

    it('stops programs and installers (any case), lets documents, images and archives through', () => {
        for (const n of ['setup.exe', 'SETUP.EXE', 'run.bat', 'game.apk', 'a.b.c.ps1', 'Mac.dmg', 'x.jar', 'urgent.scr']) expect(ev(on, att(n)).outcome, n).toBe('block');
        for (const n of ['photo.png', 'notes.pdf', 'report.docx', 'bundle.zip', 'song.mp3', 'README']) expect(ev(on, att(n)).outcome, n).toBe('allow');
    });

    it('a message with no attachments is untouched, and Test only counts without blocking', () => {
        expect(ev(on, { text: 'hello' }).outcome).toBe('allow');
        const test = withResponse(emptyPresetState(), 'risky_files', 'test');
        const v = ev(test, att('setup.exe'));
        expect(v.outcome).toBe('allow');
        expect(v.test_hits.length).toBe(1);
    });

    it('keeps its scope, skipped roles and member note through publish and back', () => {
        const s: PresetState = { ...on, advanced: { risky_files: { scope: { channels: 'exclude', channel_ids: ['c9'] }, exempt_roles: ['r-mod'], explanation: 'Zip it first.' } } };
        const built = buildRules(s);
        const back = stateFromDocument({ rules: built.rules, lists: built.lists }, null).state;
        expect(back.advanced.risky_files).toEqual({ scope: { channels: 'exclude', channel_ids: ['c9'] }, exempt_roles: ['r-mod'], explanation: 'Zip it first.' });
        expect(ev(s, att('setup.exe')).outcome).toBe('block');
    });

    it('the extension list is conservative: nothing a person normally shares, everything lower case without a dot', () => {
        for (const e of RISKY_FILE_EXTS) expect(e).toMatch(/^[a-z0-9-]+$/);
        for (const harmless of ['zip', 'pdf', 'png', 'jpg', 'txt', 'docx', 'mp4', 'mp3', 'gif']) expect(RISKY_FILE_EXTS).not.toContain(harmless);
    });

    it('"Rules in this channel" says it in plain words', () => {
        const built = buildRules(on);
        const lines = summariseRules({ rules: built.rules, lists: built.lists } as never, 'c1');
        expect(lines.map(l => l.text)).toEqual(['Blocks risky files (programs and installers)']);
    });
});

describe('the composer hands the staged files to the engine (before the upload, never to the server)', () => {
    const chat = readFileSync(new URL('../../components/ChatPane.tsx', import.meta.url), 'utf8');
    it('ChatPane builds name / type / size from the staged files and passes them to useComposerRules', () => {
        expect(chat).toMatch(/const composerAttachments = useMemo\([\s\S]{0,200}stagedFiles\.map\(f => \(\{ name: f\.name, mime: f\.type, size: f\.size \}\)\)/);
        expect(chat).toMatch(/useComposerRules\(\{[\s\S]{0,400}attachments: composerAttachments/);
    });
    it('only server channels are checked (DMs have no server rules)', () => {
        expect(chat).toMatch(/isServerChannel && stagedFiles\.length > 0/);
    });
});

describe('every preset still has a label, a sentence and a stable id', () => {
    it('no preset is missing from the copy', () => {
        for (const p of PRESET_IDS as readonly PresetId[]) expect(presetBlurb(p).length).toBeGreaterThan(10);
    });
});
