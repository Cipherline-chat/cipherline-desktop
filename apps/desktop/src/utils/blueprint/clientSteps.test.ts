import { describe, expect, it, vi } from 'vitest';
import { TEMPLATES, type RuleDef } from '@cipherline/shared';
import { buildRules, emptyPresetState, stateFromDocument, type PresetState } from '../rules/rulePresets';
import { CRISIS_WORDS_STARTER } from '../rules/presetLists';
import { CardStepError, describeOutcome, loadPending, mergeTemplateRules, runClientSteps, savePending, PENDING_KEY_PREFIX, type ClientStepsIo } from './clientSteps';
import type { ClientSteps } from './blueprintApi';

const supportRules = () => {
    const bp = TEMPLATES.find((t) => t.id === 'support')!.blueprint;
    return { rules: bp.rules!.rules as Array<Record<string, unknown>>, lists: bp.rules!.lists as Array<Record<string, unknown>>, rule_ids: (bp.rules!.rules as Array<{ id: string }>).map((r) => r.id) };
};
const empty = { state: emptyPresetState(), foreignRules: [] as RuleDef[], foreignLists: [] };

describe('mergeTemplateRules: a template goes on top of what the server already has', () => {
    it('switches on the presets the server lacks, with the template’s settings, and carries the rules the screen does not manage', () => {
        const m = mergeTemplateRules(empty, supportRules());
        expect(m.state.enabled).toMatchObject({ invite_links: true, scam_links: true, mention_spam: true, custom_words: true });
        expect(m.foreign.rules.map((r) => r.id)).toEqual(['rule.links_new_members']);
        expect(m.enabled).toContain('preset.custom_words');
    });

    it('the crisis rule is ALERT-ONLY (never blocks), and its starter words are copied into the server’s own encrypted list', () => {
        const m = mergeTemplateRules(empty, supportRules());
        expect(m.state.advanced.custom_words).toMatchObject({ alert_only: true });
        expect(m.state.customWords).toEqual(expect.arrayContaining(['kill myself', 'suicide']));
        expect(m.state.customWords.length).toBe(CRISIS_WORDS_STARTER.length);
        expect(m.state.customListName).toBe('Crisis words');
        const built = buildRules(m.state, m.foreign);
        const rule = built.rules.find((r) => r.id === 'preset.custom_words')!;
        expect(rule.actions).toEqual([{ type: 'flag' }]); // nobody in crisis is ever blocked
        expect(built.customList).toEqual(m.state.customWords);
        expect(built.lists.find((l) => l.id === 'custom.words')).toMatchObject({ source: 'client_part' });
        // a template carries no word at all: the starter is the app's, added at apply time
        expect(JSON.stringify(supportRules().lists)).not.toMatch(/suicide/);
    });

    it('never changes a preset that is already on, and never removes anything ("keep yours")', () => {
        const state: PresetState = { ...emptyPresetState(), enabled: { invite_links: true, caps_spam: true }, advanced: { invite_links: { explanation: 'mine', test_only: true } } };
        const m = mergeTemplateRules({ state, foreignRules: [{ id: 'mine.rule', kind: 'links' } as RuleDef], foreignLists: [] }, supportRules());
        expect(m.state.enabled.caps_spam).toBe(true);
        expect(m.state.advanced.invite_links).toEqual({ explanation: 'mine', test_only: true });
        expect(m.foreign.rules.map((r) => r.id)).toEqual(['mine.rule', 'rule.links_new_members']);
        expect(m.enabled).not.toContain('preset.invite_links');
    });

    it('adds starter words to the server’s own list without replacing or duplicating them', () => {
        const state: PresetState = { ...emptyPresetState(), customWords: ['my own', 'Suicide'], customListName: 'Blocked words' };
        const m = mergeTemplateRules({ state, foreignRules: [], foreignLists: [] }, supportRules());
        expect(m.state.customWords.filter((w) => w.toLowerCase() === 'suicide')).toHaveLength(1);
        expect(m.state.customWords).toContain('my own');
        expect(m.state.customListName).toBe('Blocked words');
    });

    it('a server that already blocks custom words keeps that rule: the crisis list is not forced on it', () => {
        const state: PresetState = { ...emptyPresetState(), enabled: { custom_words: true }, customWords: ['x'] };
        const m = mergeTemplateRules({ state, foreignRules: [], foreignLists: [] }, supportRules());
        expect(m.state.customWords).toEqual(['x']);
        expect(m.state.advanced.custom_words).toBeUndefined();
    });

    it('round trip: what the merge builds reads back as the same presets (the Rules screen reopens exactly as published)', () => {
        const m = mergeTemplateRules(empty, supportRules());
        const built = buildRules(m.state, m.foreign);
        const back = stateFromDocument({ rules: built.rules, lists: built.lists }, built.customList);
        expect(back.state.enabled).toEqual(m.state.enabled);
        expect(back.state.advanced.custom_words).toMatchObject({ alert_only: true });
        expect(back.foreignRules.map((r) => r.id)).toEqual(['rule.links_new_members']);
    });

    it('every template merges into a publishable rule set that stays inside the engine’s limits', () => {
        for (const t of TEMPLATES) {
            if (!t.blueprint.rules) continue;
            const step = { rules: t.blueprint.rules.rules as Array<Record<string, unknown>>, lists: t.blueprint.rules.lists as Array<Record<string, unknown>>, rule_ids: (t.blueprint.rules.rules as Array<{ id: string }>).map((r) => r.id) };
            const built = buildRules(...(() => { const m = mergeTemplateRules(empty, step); return [m.state, m.foreign] as const; })());
            expect(built.rules.length).toBeGreaterThan(0);
            expect(built.rules.length).toBeLessThanOrEqual(50);
            expect(built.lists.length).toBeLessThanOrEqual(10);
        }
    });
});

describe('runClientSteps: the device half, in order, never throwing', () => {
    const steps = (over: Partial<ClientSteps> = {}): ClientSteps => ({
        rules_to_publish: supportRules(),
        info_cards: [
            { ref: 'i:one', channel_id: 'c1', pin: 'top', card: { title: 'One', body: 'b' }, fallback_text: 'One' },
            { ref: 'i:two', channel_id: 'c2', pin: null, card: { title: 'Two', body: 'b' }, fallback_text: 'Two' },
        ],
        welcome_text: null, ...over,
    });
    const io = (over: Partial<ClientStepsIo> = {}): ClientStepsIo => ({
        publishRules: vi.fn(async () => ({ ok: true as const })), postCard: vi.fn(async (c: string) => ({ id: `m-${c}` })), pinCard: vi.fn(async () => undefined), ...over,
    });

    it('signs and publishes the rules FIRST, then posts and pins each card', async () => {
        const order: string[] = [];
        const i = io({ publishRules: vi.fn(async () => { order.push('rules'); return { ok: true as const }; }), postCard: vi.fn(async (c) => { order.push(`post ${c}`); return { id: `m-${c}` }; }), pinCard: vi.fn(async (c, m, p) => { order.push(`pin ${c} ${m} ${p}`); }) });
        const out = await runClientSteps(steps(), i);
        expect(order).toEqual(['rules', 'post c1', 'pin c1 m-c1 top', 'post c2']);
        expect(out).toMatchObject({ rules: 'done', pending: null });
        expect(out.cards.map((c) => c.state)).toEqual(['done', 'done']);
    });

    it('a failed publish leaves the rules pending (one atomic PUT: nothing half-written) and still posts the cards', async () => {
        const out = await runClientSteps(steps(), io({ publishRules: vi.fn(async () => ({ ok: false as const, message: 'Another moderator changed the rules.' })) }));
        expect(out.rules).toBe('failed');
        expect(out.rulesMessage).toBe('Another moderator changed the rules.');
        expect(out.pending?.rules_to_publish).not.toBeNull();
        expect(out.pending?.info_cards).toEqual([]);
        expect(out.cards.every((c) => c.state === 'done')).toBe(true);
    });

    it('a card that cannot be posted yet (channel key still syncing) is kept for the retry, the others go through', async () => {
        const out = await runClientSteps(steps(), io({ postCard: vi.fn(async (c) => { if (c === 'c1') throw new CardStepError('keys'); return { id: 'm2' }; }) }));
        expect(out.cards).toEqual([{ ref: 'i:one', state: 'failed', reason: 'keys' }, { ref: 'i:two', state: 'done' }]);
        expect(out.pending?.info_cards.map((c) => c.ref)).toEqual(['i:one']);
        expect(out.pending?.info_cards[0].message_id).toBeUndefined();
        expect(out.pending?.rules_to_publish).toBeNull();
    });

    it('each failure keeps its own reason: a rules refusal is not reported as keys, an unknown throw is a plain failure', async () => {
        const out = await runClientSteps(steps(), io({ postCard: vi.fn(async (c) => { throw c === 'c1' ? new CardStepError('rules') : new Error('network'); }) }));
        expect(out.cards).toEqual([{ ref: 'i:one', state: 'failed', reason: 'rules' }, { ref: 'i:two', state: 'failed', reason: 'error' }]);
    });

    it('a throwing publish is a failure, not an exception; a pin failure keeps the POSTED card for a pin-only retry', async () => {
        const out = await runClientSteps(steps(), io({ publishRules: vi.fn(async () => { throw new Error('boom'); }), pinCard: vi.fn(async () => { throw new Error('no'); }) }));
        expect(out.rules).toBe('failed');
        expect(out.cards[0]).toEqual({ ref: 'i:one', state: 'failed', reason: 'pin' });
        expect(out.pending?.info_cards[0]).toMatchObject({ ref: 'i:one', message_id: 'm-c1' });
    });

    it('the retry of a posted-but-unpinned card only pins it: never a second copy in the channel', async () => {
        const first = await runClientSteps(steps(), io({ pinCard: vi.fn(async () => { throw new Error('no'); }) }));
        const retry = io();
        const out = await runClientSteps(first.pending!, retry);
        expect(retry.postCard).not.toHaveBeenCalled();
        expect(retry.pinCard).toHaveBeenCalledWith('c1', 'm-c1', 'top');
        expect(out.cards).toEqual([{ ref: 'i:one', state: 'done' }]);
        expect(out.pending).toBeNull();
    });

    it('nothing to do is nothing done', async () => {
        const out = await runClientSteps({ rules_to_publish: null, info_cards: [], welcome_text: null }, io());
        expect(out).toEqual({ rules: 'none', cards: [], pending: null });
    });

    it('the result is explained in plain sentences', () => {
        expect(describeOutcome({ rules: 'done', cards: [{ ref: 'a', state: 'done' }], pending: null })).toMatchObject({ tone: 'ok' });
        const bad = describeOutcome({ rules: 'failed', rulesMessage: 'x', cards: [{ ref: 'a', state: 'failed' }], pending: { rules_to_publish: null, info_cards: [], welcome_text: null } });
        expect(bad.tone).toBe('warn');
        expect(bad.lines.join(' ')).toMatch(/Finish setting up/);
    });

    it('the sentence names the real reason: keys only when it was the keys', () => {
        const pending = { rules_to_publish: null, info_cards: [], welcome_text: null };
        const say = (reason: 'keys' | 'rules' | 'pin' | 'error') => describeOutcome({ rules: 'done', cards: [{ ref: 'a', state: 'failed', reason }], pending }).lines.join(' ');
        expect(say('keys')).toMatch(/1 info card couldn’t be posted yet \(this server’s keys are still syncing\)\./);
        expect(say('rules')).toMatch(/1 info card couldn’t be posted yet \(your new filters hadn’t reached this device\)\./);
        expect(say('pin')).toMatch(/1 info card posted but not pinned yet\./);
        expect(say('error')).toMatch(/^Your message filters .* 1 info card couldn’t be posted yet\. You can finish/);
        for (const r of ['rules', 'pin', 'error'] as const) expect(say(r)).not.toMatch(/keys/);
    });
});

describe('pending steps in the encrypted local store', () => {
    const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
    it('round-trips, and clears itself when nothing is left', () => {
        const s = mem();
        const p: ClientSteps = { rules_to_publish: supportRules(), info_cards: [], welcome_text: null };
        savePending(s, 'srv', p);
        expect(s.m.has(`${PENDING_KEY_PREFIX}srv`)).toBe(true);
        expect(loadPending(s, 'srv')).toEqual(p);
        savePending(s, 'srv', null);
        expect(loadPending(s, 'srv')).toBeNull();
        savePending(s, 'srv', { rules_to_publish: null, info_cards: [], welcome_text: null });
        expect(s.m.size).toBe(0);
    });
    it('a locked store or junk is simply "nothing remembered", never a crash', () => {
        const locked = { getItem: () => { throw new Error('locked'); }, setItem: () => { throw new Error('locked'); }, removeItem: () => { throw new Error('locked'); } };
        expect(loadPending(locked, 'x')).toBeNull();
        expect(() => savePending(locked, 'x', { rules_to_publish: supportRules(), info_cards: [], welcome_text: null })).not.toThrow();
        const junk = mem(); junk.setItem(`${PENDING_KEY_PREFIX}x`, '{nope');
        expect(loadPending(junk, 'x')).toBeNull();
    });
});

describe('a new template server also gets what its protection level turns on', () => {
    it('adds Block slurs for a Balanced server that the template did not list, and never re-adds what the template already set', () => {
        const empty = { state: emptyPresetState(), foreignRules: [], foreignLists: [] };
        const step = { rules: [{ id: 'preset.invite_links', kind: 'links' }], lists: [] } as never;
        const m = mergeTemplateRules(empty, step, undefined, { slurs: true });
        expect(m.state.enabled.slurs).toBe(true);
        expect(m.enabled).toEqual(['preset.invite_links', 'preset.slurs']);
        expect(mergeTemplateRules(empty, step).state.enabled.slurs).toBeUndefined();
    });
});
