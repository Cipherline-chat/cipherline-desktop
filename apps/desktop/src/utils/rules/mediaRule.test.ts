/**
 * `media.explicit_blur`: a server asks every member's app to blur explicit images. Covers the rule-set field end to end on the client
 * (build -> sign -> verify with the REAL WASM engine -> read -> per-channel answer), the editor state round trip, the member-facing summary,
 * and old-client behaviour: an engine that predates the field verifies the document and never reads it.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { explicitActionFor, explicitBlurRequiredFor, type RuleSetMedia } from '@cipherline/shared';
import { loadRulesEngine, type RulesEngine } from './index';
import { RulesRuntime } from './rulesRuntime';
import { EXPLICIT_BLOCK_SUMMARY, EXPLICIT_BLUR_SUMMARY, summariseRules } from './rulesCopy';
import { buildBody, buildRules, emptyPresetState, mediaFor, stateFromDocument, type PresetState } from './rulePresets';
import { applyRulesPatch } from '../mcpAssistant/batch';
import { makeServerBlocksExplicit, makeServerForcesBlur } from '../explicitBlur/serverForced';
import { BLOCK_INVITES, FakeServer, MemoryCache, SERVER, bodyOf, makeDevice, signDoc, signerOf } from './rulesTestKit';

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });
const made: RulesRuntime[] = [];
afterEach(() => { while (made.length) made.pop()!.dispose(); });

const NOW = 1_800_000_100;
function setup(signers?: (d: ReturnType<typeof makeDevice>) => ReturnType<typeof signerOf>[]) {
    const mod = makeDevice('mod1', 'dev1');
    const server = new FakeServer();
    server.signers = signers ? signers(mod) : [signerOf(mod)];
    const rt = new RulesRuntime({ serverId: SERVER, engine, api: server.api, cache: new MemoryCache(), now: () => NOW });
    made.push(rt);
    return { mod, server, rt };
}
const withMedia = (mod: ReturnType<typeof makeDevice>, media: unknown, rules: unknown[] = [BLOCK_INVITES]) =>
    signDoc(engine, bodyOf(1, null, mod, rules as never, { media } as never), mod);

describe('explicitBlurRequiredFor (the per-channel answer)', () => {
    it.each<[string, unknown, string | null, boolean]>([
        ['no media at all', undefined, 'c1', false],
        ['media without the key', {}, 'c1', false],
        ['off', { explicit_blur: 'off' }, 'c1', false],
        ['required, whole server', { explicit_blur: 'required' }, 'c1', true],
        ['required, scope all', { explicit_blur: 'required', scope: { channels: 'all' } }, 'c1', true],
        ['required, include: a listed channel', { explicit_blur: 'required', scope: { channels: 'include', channel_ids: ['c1'] } }, 'c1', true],
        ['required, include: case-insensitive', { explicit_blur: 'required', scope: { channels: 'include', channel_ids: ['C1'] } }, 'c1', true],
        ['required, include: an unlisted channel', { explicit_blur: 'required', scope: { channels: 'include', channel_ids: ['c1'] } }, 'c2', false],
        ['required, include: no channel on screen', { explicit_blur: 'required', scope: { channels: 'include', channel_ids: ['c1'] } }, null, false],
        ['required, exclude: a listed channel', { explicit_blur: 'required', scope: { channels: 'exclude', channel_ids: ['c1'] } }, 'c1', false],
        ['required, exclude: an unlisted channel', { explicit_blur: 'required', scope: { channels: 'exclude', channel_ids: ['c1'] } }, 'c2', true],
        ['required, exclude: no channel on screen', { explicit_blur: 'required', scope: { channels: 'exclude', channel_ids: ['c1'] } }, null, true],
        ['a future value reads as no ask', { explicit_blur: 'strict' }, 'c1', false],
        ['a malformed scope covers nothing', { explicit_blur: 'required', scope: { channels: 'some' } }, 'c1', false],
        ['a scope that is a string covers nothing', { explicit_blur: 'required', scope: 'all' }, 'c1', false],
        ['media that is an array', ['required'], 'c1', false],
        ['media that is a string', 'required', 'c1', false],
    ])('%s', (_n, media, ch, want) => expect(explicitBlurRequiredFor(media, ch)).toBe(want));
});

describe('the rule set carries it: build -> sign -> verify -> read', () => {
    it('is parsed from a document the real engine verified, per channel', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, withMedia(mod, { explicit_blur: 'required', scope: { channels: 'include', channel_ids: ['c-in'] } }));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ phase: 'ready', version: 1, unverified: null });
        expect(rt.getMedia()).toEqual({ explicit_blur: 'required', scope: { channels: 'include', channel_ids: ['c-in'] } });
        expect(rt.explicitBlurRequired('c-in')).toBe(true);
        expect(rt.explicitBlurRequired('c-out')).toBe(false);
    });

    it('a server with no media field asks for nothing', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [BLOCK_INVITES]), mod));
        await rt.refresh();
        expect(rt.getMedia()).toBeNull();
        expect(rt.explicitBlurRequired('c1')).toBe(false);
    });

    it('a document with media that was tampered with after signing is REFUSED, so the ask never applies', async () => {
        const { rt, server, mod } = setup();
        const good = withMedia(mod, { explicit_blur: 'off' });
        server.publish(engine, { ...good, media: { explicit_blur: 'required' } });
        await rt.refresh();
        expect(rt.getState().unverified).toBe('bad_signature');
        expect(rt.explicitBlurRequired('c1')).toBe(false);
    });

    it('a signer the server no longer lists with the safety right cannot switch it on for everyone', async () => {
        const { rt, server, mod } = setup(d => [{ ...signerOf(d), can_manage_safety: false }]);
        server.publish(engine, withMedia(mod, { explicit_blur: 'required' }, []));
        await rt.refresh();
        expect(rt.getMedia()).toBeNull();
        expect(rt.explicitBlurRequired('c1')).toBe(false);
    });

    it('the runtime keeps enforcing the ordinary rules next to it', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, withMedia(mod, { explicit_blur: 'required' }));
        await rt.refresh();
        expect(rt.evaluate('c1', { text: 'join https://discord.gg/abcdef now' }, 'pre_send')!.outcome).toBe('block');
        expect(rt.explicitBlurRequired('c1')).toBe(true);
    });

    it('a newer version that turns it off ends the ask', async () => {
        const { rt, server, mod } = setup();
        const v1 = withMedia(mod, { explicit_blur: 'required' });
        server.publish(engine, v1);
        await rt.refresh();
        expect(rt.explicitBlurRequired('c1')).toBe(true);
        server.publish(engine, signDoc(engine, bodyOf(2, engine.contentHash(v1), mod, [BLOCK_INVITES] as never, { media: { explicit_blur: 'off' } } as never), mod));
        await rt.refresh(true);
        expect(rt.explicitBlurRequired('c1')).toBe(false);
    });
});

describe('old clients: the field is ignored, nothing breaks', () => {
    it('a value this build does not know still verifies, needs no newer engine, and blocks nobody from posting', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, withMedia(mod, { explicit_blur: 'strict', future_key: { a: [1] } }));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ phase: 'ready', unverified: null, engineTooOld: false });
        expect(rt.explicitBlurRequired('c1')).toBe(false);
        expect(rt.evaluate('c1', { text: 'hello' }, 'pre_send')!.outcome).toBe('allow');
    });

    it('a media-only document (no rules) loads and evaluates to nothing for a message', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, withMedia(mod, { explicit_blur: 'required' }, []));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ phase: 'ready', engineTooOld: false });
        expect(rt.evaluate('c1', { text: 'anything' }, 'pre_send')!.outcome).toBe('allow');
    });
});

describe('the editor state round trip', () => {
    const on = (scope?: PresetState['explicitBlur'] extends infer T ? (T extends { scope?: infer S } ? S : never) : never): PresetState =>
        ({ ...emptyPresetState(), explicitBlur: { on: true, ...(scope ? { scope } : {}) } });

    it('an untouched server writes no media field at all (its document is exactly what it was)', () => {
        expect(mediaFor(emptyPresetState())).toBeUndefined();
        const body = buildBody({ serverId: SERVER, version: 1, prevHash: null, signer: { user_id: 'u', device_id: 'd' }, createdAt: 1, built: buildRules(emptyPresetState()) });
        expect('media' in body).toBe(false);
    });

    it('on = required for the whole server; off writes an explicit off', () => {
        expect(mediaFor(on())).toEqual({ explicit_blur: 'required' });
        expect(mediaFor({ ...emptyPresetState(), explicitBlur: { on: false } })).toEqual({ explicit_blur: 'off' });
    });

    it('chosen channels travel as the same scope a rule uses; "everywhere" writes no scope; off drops a kept scope from the document', () => {
        const scope = { channels: 'include' as const, channel_ids: ['c1', 'c2'] };
        expect(mediaFor(on(scope))).toEqual({ explicit_blur: 'required', scope });
        expect(mediaFor(on({ channels: 'all', channel_ids: [] }))).toEqual({ explicit_blur: 'required' });
        expect(mediaFor({ ...emptyPresetState(), explicitBlur: { on: false, scope } })).toEqual({ explicit_blur: 'off' });
    });

    it('is signed into the body, and reads back to the same editor state', () => {
        const scope = { channels: 'exclude' as const, channel_ids: ['c9'] };
        const state = on(scope);
        const body = buildBody({ serverId: SERVER, version: 1, prevHash: null, signer: { user_id: 'u', device_id: 'd' }, createdAt: 1, built: buildRules(state) });
        expect(body.media).toEqual({ explicit_blur: 'required', scope });
        expect(stateFromDocument(body, null).state.explicitBlur).toEqual({ on: true, scope });
    });

    it('keys a newer author put in media survive an edit made on this screen', () => {
        const doc = { rules: [], lists: [], media: { explicit_blur: 'required', future_key: { a: 1 } } as RuleSetMedia };
        const read = stateFromDocument(doc, null).state;
        expect(read.explicitBlur).toEqual({ on: true, extra: { future_key: { a: 1 } } });
        expect(mediaFor(read)).toEqual({ explicit_blur: 'required', future_key: { a: 1 } });
    });

    it('changing only the filters keeps the media ask', () => {
        const read = stateFromDocument({ rules: [], lists: [], media: { explicit_blur: 'required' } }, null).state;
        const next: PresetState = { ...read, enabled: { invite_links: true } };
        expect(buildRules(next).media).toEqual({ explicit_blur: 'required' });
    });

    it('a filter change made by the assistant or a template keeps the media ask (it cannot silently drop it)', () => {
        const read = stateFromDocument({ rules: [], lists: [], media: { explicit_blur: 'required' } }, null).state;
        const next = applyRulesPatch(read, { set: [{ preset: 'invite_links', mode: 'block' }], off: [] } as never);
        expect(buildRules(next).media).toEqual({ explicit_blur: 'required' });
    });

    it('a document with no media reads as never set', () => {
        expect(stateFromDocument({ rules: [], lists: [] }, null).state.explicitBlur).toBeUndefined();
    });
});

describe('what a member sees in "rules in this channel"', () => {
    const doc = { rules: [], lists: [] } as unknown as Parameters<typeof summariseRules>[0];
    it('names the blur for a covered channel only, and never as a blocking rule', () => {
        const media: RuleSetMedia = { explicit_blur: 'required', scope: { channels: 'include', channel_ids: ['c1'] } };
        const lines = summariseRules(doc, 'c1', media);
        expect(lines).toEqual([{ id: 'media.explicit_blur', text: EXPLICIT_BLUR_SUMMARY, testOnly: false, blocks: false }]);
        expect(summariseRules(doc, 'c2', media)).toEqual([]);
        expect(summariseRules(doc, 'c1', null)).toEqual([]);
    });
});

describe('makeServerForcesBlur (what the Dashboard hands to the view)', () => {
    const ask = (m: unknown) => ({ explicitBlurRequired: (c: string | null | undefined) => explicitBlurRequiredFor(m, c) });
    it('answers per server and channel, and fails to "no" for anything it cannot read', () => {
        const f = makeServerForcesBlur(id => (id === 'srv-1' ? ask({ explicit_blur: 'required', scope: { channels: 'include', channel_ids: ['c1'] } }) : null));
        expect(f('srv-1', 'c1')).toBe(true);
        expect(f('srv-1', 'c2')).toBe(false);
        expect(f('srv-2', 'c1')).toBe(false);          // no runtime for that server
        expect(f(null, 'c1')).toBe(false);
        expect(f(undefined)).toBe(false);
        expect(makeServerForcesBlur(() => { throw new Error('boom'); })('srv-1', 'c1')).toBe(false);
    });
});


describe('media.explicit_action: Block, compatibly (a sibling of explicit_blur, which stays "required")', () => {
    it.each<[string, unknown, string | null, 'blur' | 'block' | null]>([
        ['no ask', undefined, 'c1', null],
        ['off, even with an action', { explicit_blur: 'off', explicit_action: 'block' }, 'c1', null],
        ['required, no action = blur (every rule set written before this field)', { explicit_blur: 'required' }, 'c1', 'blur'],
        ['required + blur', { explicit_blur: 'required', explicit_action: 'blur' }, 'c1', 'blur'],
        ['required + block', { explicit_blur: 'required', explicit_action: 'block' }, 'c1', 'block'],
        ['a future action reads as the milder blur, never a guess toward hiding', { explicit_blur: 'required', explicit_action: 'delete' }, 'c1', 'blur'],
        ['block honours the channel scope', { explicit_blur: 'required', explicit_action: 'block', scope: { channels: 'include', channel_ids: ['c1'] } }, 'c2', null],
        ['block inside its scope', { explicit_blur: 'required', explicit_action: 'block', scope: { channels: 'include', channel_ids: ['c1'] } }, 'c1', 'block'],
    ])('%s', (_n, media, ch, want) => expect(explicitActionFor(media, ch)).toBe(want));

    it('an app that only knows "required" (an older reader) still blurs a Block server', () => {
        const media = { explicit_blur: 'required', explicit_action: 'block' };
        expect(explicitBlurRequiredFor(media, 'c1')).toBe(true);
    });

    it('is signed and verified by the REAL engine like any media key, and read per channel', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, withMedia(mod, { explicit_blur: 'required', explicit_action: 'block', scope: { channels: 'include', channel_ids: ['c-in'] } }));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ phase: 'ready', unverified: null, engineTooOld: false });
        expect(rt.explicitBlurRequired('c-in')).toBe(true);
        expect(rt.explicitBlurBlocks('c-in')).toBe(true);
        expect(rt.explicitBlurBlocks('c-out')).toBe(false);
        // never a blocking rule for the engine: nobody needs a newer engine to post
        expect(rt.evaluate('c-in', { text: 'hello' }, 'pre_send')!.outcome).toBe('allow');
    });

    it('a tampered action after signing is refused, so the ask never applies', async () => {
        const { rt, server, mod } = setup();
        const good = withMedia(mod, { explicit_blur: 'required' });
        server.publish(engine, { ...good, media: { explicit_blur: 'required', explicit_action: 'block' } });
        await rt.refresh();
        expect(rt.getState().unverified).toBe('bad_signature');
        expect(rt.explicitBlurBlocks('c1')).toBe(false);
    });

    it('editor round trip: Block is written beside required, Blur writes nothing extra, off drops it, extras survive', () => {
        const base = emptyPresetState();
        expect(mediaFor({ ...base, explicitBlur: { on: true, action: 'block' } })).toEqual({ explicit_blur: 'required', explicit_action: 'block' });
        expect(mediaFor({ ...base, explicitBlur: { on: true, action: 'blur' } })).toEqual({ explicit_blur: 'required' });
        expect(mediaFor({ ...base, explicitBlur: { on: true } })).toEqual({ explicit_blur: 'required' });
        expect(mediaFor({ ...base, explicitBlur: { on: false, action: 'block' } })).toEqual({ explicit_blur: 'off' });
        const read = stateFromDocument({ rules: [], lists: [], media: { explicit_blur: 'required', explicit_action: 'block', future_key: 1 } as RuleSetMedia }, null).state;
        expect(read.explicitBlur).toEqual({ on: true, action: 'block', extra: { future_key: 1 } });
        expect(mediaFor(read)).toEqual({ explicit_blur: 'required', explicit_action: 'block', future_key: 1 });
        // an old document (no action) opens as Blur and re-saves unchanged
        const old = stateFromDocument({ rules: [], lists: [], media: { explicit_blur: 'required' } }, null).state;
        expect(old.explicitBlur?.action).toBeUndefined();
        expect(mediaFor(old)).toEqual({ explicit_blur: 'required' });
    });

    it('members are told, in their own words, which one applies in the channel', () => {
        const doc = { rules: [], lists: [] } as unknown as Parameters<typeof summariseRules>[0];
        const block: RuleSetMedia = { explicit_blur: 'required', explicit_action: 'block' };
        expect(summariseRules(doc, 'c1', block)).toEqual([{ id: 'media.explicit_blur', text: EXPLICIT_BLOCK_SUMMARY, testOnly: false, blocks: true }]);
        expect(EXPLICIT_BLOCK_SUMMARY).toMatch(/can.t be sent here/);
        expect(EXPLICIT_BLOCK_SUMMARY).toMatch(/no Show button/);
        expect(summariseRules(doc, 'c1', { explicit_blur: 'required' })).toEqual([{ id: 'media.explicit_blur', text: EXPLICIT_BLUR_SUMMARY, testOnly: false, blocks: false }]);
    });

    it('makeServerBlocksExplicit: only where the server also forces blur; an older runtime reads as blur; fails to "no"', () => {
        const ask = (m: unknown, hasBlocks = true) => ({
            explicitBlurRequired: (c: string | null | undefined) => explicitBlurRequiredFor(m, c),
            ...(hasBlocks ? { explicitBlurBlocks: (c: string | null | undefined) => explicitActionFor(m, c) === 'block' } : {}),
        });
        const m = { explicit_blur: 'required', explicit_action: 'block', scope: { channels: 'include', channel_ids: ['c1'] } };
        const f = makeServerBlocksExplicit(id => (id === 'srv-1' ? ask(m) : id === 'srv-old' ? ask(m, false) : null));
        expect(f('srv-1', 'c1')).toBe(true);
        expect(f('srv-1', 'c2')).toBe(false);
        expect(f('srv-old', 'c1')).toBe(false);
        expect(f('srv-x', 'c1')).toBe(false);
        expect(f(null, 'c1')).toBe(false);
        expect(makeServerBlocksExplicit(() => { throw new Error('boom'); })('srv-1', 'c1')).toBe(false);
    });
});
