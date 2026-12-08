// @vitest-environment jsdom
/**
 * Server Settings -> Rules, end to end through the REAL hook, publisher, registry and WASM engine: only the network (axios) and the
 * Electron signer are faked. The signer is a real Ed25519 key, and the document the screen PUTs is verified by the engine with
 * exactly what the server would list as trusted signers, so "the screen's Save produces a set every member's app accepts" is proven here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { sign as nodeSign } from 'node:crypto';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const kit = await import('../../utils/rules/rulesTestKit');
const mod = kit.makeDevice('me', 'dev-1');
const SID = '99999999-9999-4999-8999-999999999999';
const SID2 = '88888888-8888-4888-8888-888888888888'; // a server of its own: the trusted-set store below is per server and some tests leave a v1 behind
const policyMessages = new Map<string, unknown>();
const puts: Array<{ doc: Record<string, unknown> }> = [];
let headVersion = 0;
let putStatus = 200;
let safetyLevel: string | undefined;
let existingDoc: Record<string, unknown> | null = null;
const encrypted: string[] = [];
const safetyPuts: unknown[] = [];
let safetyPutFails = false;

const respond = (url: string, method: string, body?: unknown) => {
    if (method === 'get') {
        if (/\/ruleset\/signers$/.test(url)) return { data: { signers: [kit.signerOf(mod)] } };
        if (/\/ruleset$/.test(url)) {
            if (existingDoc) return { status: 200, headers: { etag: '"rs-1"' }, data: { version: 1, hash: 'ignored', engine_level: 1, doc: existingDoc, policy_channel_id: 'policy-1' } };
            return { status: 200, headers: { etag: '"rs-0"' }, data: { version: 0, policy_channel_id: 'policy-1' } };
        }
        if (/\/safety$/.test(url)) return { data: { rules: [{ title: 'Be kind' }], rules_gate: false, ...(safetyLevel ? { level: safetyLevel } : {}) } };
        if (/\/channels$/.test(url)) return { data: [{ channel_id: 'c1', name: 'general', kind: 'text' }] };
        if (/\/roles$/.test(url)) return { data: [{ role_id: 'r-mod', name: 'Mod' }] };
    }
    if (method === 'post' && /\/ruleset\/policy-channel$/.test(url)) return { data: { channel_id: 'policy-1' } };
    if (method === 'post' && /\/channels\/policy-1\/messages$/.test(url)) { policyMessages.set('m1', body); return { data: { id: 'm1' } }; }
    if (method === 'put' && /\/ruleset$/.test(url)) {
        if (putStatus !== 200) throw Object.assign(new Error('x'), { response: { status: putStatus, data: { code: 'RULESET_CONFLICT', version: 3, hash: 'h' } } });
        puts.push(body as { doc: Record<string, unknown> });
        headVersion = 1;
        return { data: { version: 1, hash: 'ignored' } };
    }
    if (method === 'put' && /\/safety$/.test(url)) { if (safetyPutFails) throw new Error('safety put failed'); safetyPuts.push(body); return { data: {} }; }
    throw new Error(`unmocked ${method} ${url}`);
};
vi.mock('axios', () => {
    const wrap = (method: string) => async (url: string, a?: unknown, b?: unknown) => {
        const body = method === 'get' || method === 'delete' ? undefined : a;
        void b;
        return respond(url, method, body);
    };
    const interceptors = { request: { use: () => 0 }, response: { use: () => 0 } };
    return { default: { get: wrap('get'), post: wrap('post'), put: wrap('put'), delete: wrap('delete'), interceptors } };
});
vi.mock('../../utils/secureLocalStore', () => {
    const m = new Map<string, string>();
    return { default: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, whenAccountReady: async () => undefined } };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ deviceId: 'dev-1' }) }));

const { ServerRulesTab } = await import('./ServerRulesTab');
const { UnsavedChangesContext, useUnsavedChangesGuard } = await import('../../hooks/useUnsavedChangesGuard');
const reg = await import('../../utils/rules/rulesRegistry');
const { loadRulesEngine } = await import('../../utils/rules');

let root: Root;
let host: HTMLElement;
beforeEach(() => {
    puts.length = 0; policyMessages.clear(); headVersion = 0; putStatus = 200; safetyLevel = undefined; existingDoc = null; encrypted.length = 0; safetyPuts.length = 0; safetyPutFails = false;
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    (window as unknown as { electronAPI: unknown }).electronAPI = {
        signRuleSet: async (b64: string) => ({ identityPub: mod.publicKeyB64, sig: nodeSign(null, Buffer.from(b64, 'base64'), mod.privateKey).toString('base64') }),
        encryptChannelMessage: async (json: string) => { encrypted.push(json); return { epoch: 4, nonce_b64: 'n', ciphertext_b64: 'ct', signature_b64: 's' }; },
        getLatestChannelEpoch: async () => 4,
    };
    reg.setPolicyKeyEnsurer(async () => undefined);
});
afterEach(() => { act(() => root.unmount()); host.remove(); reg.resetRulesRegistryForTests(); delete (window as unknown as { electronAPI?: unknown }).electronAPI; });

const flush = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };
const mount = async (extra: { preselectSlurs?: boolean; sid?: string } = {}) => {
    const { sid, ...props } = extra;
    act(() => root.render(React.createElement(ServerRulesTab, { server: { server_id: sid ?? SID }, token: 't', userId: 'me', ...props })));
    // The WASM engine compiles on first use (~100 ms): wait for the screen to leave "Loading".
    await vi.waitFor(async () => { await flush(1); expect(host.textContent).not.toContain('Loading rules'); }, { timeout: 5000, interval: 25 });
};
const button = (label: RegExp) => [...host.querySelectorAll('button')].find(b => label.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const setValue = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
};
const toggle = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLElement;
const goTo = async (tab: RegExp) => { await act(async () => { button(tab)!.click(); }); await flush(2); };
/** Open a filter's "What happens" menu and pick a choice. The menu is portaled to <body>. */
const pick = async (filter: string, choice: string) => {
    await act(async () => { (host.querySelector(`[aria-label="${filter}: what happens"]`) as HTMLElement).click(); });
    const opt = [...document.body.querySelectorAll('[role="option"]')].find(o => (o.textContent ?? '').startsWith(choice)) as HTMLElement;
    await act(async () => { opt.click(); });
};
const typeSample = async (text: string) => {
    await act(async () => { setValue(host.querySelector('textarea[aria-label="Sample message"]') as HTMLTextAreaElement, text); });
    await vi.waitFor(async () => { await flush(1); expect(host.querySelector('[data-testid="rules-verdict"]')).not.toBeNull(); }, { timeout: 5000, interval: 40 });
};

describe('Server Settings -> Rules & filters', () => {
    it('opens on Server rules with the four pages; the rules text comes from Safety', async () => {
        await mount();
        for (const t of [/Server rules/, /^Filters/, /Word & link lists/, /Test a message/]) expect(button(t)).toBeTruthy();
        expect((host.querySelector('input[aria-label="Rule 1 title"]') as HTMLInputElement).value).toBe('Be kind');
        expect(toggle('Members must accept the rules before they can chat')).not.toBeNull();
        expect(host.querySelector('[data-testid="rules-preview"]')!.textContent).toContain('Be kind'); // the member's sheet, live
    });

    it('Filters: one row each, everything starts Off, Save disabled until something changes, settings collapsed', async () => {
        await mount();
        await goTo(/^Filters/);
        for (const t of ['Block invite links', 'Block known scam and phishing links', 'Block risky files', 'Limit mentions', 'Block your own words']) expect(host.textContent).toContain(t);
        expect((host.querySelector('[aria-label="Block invite links: what happens"]') as HTMLElement).textContent).toContain('Off');
        expect(host.querySelector('[data-testid="rule-invite_links"]')).toBeNull();
        expect(button(/^Save$/)!.disabled).toBe(true);
    });

    it('"Explicit images for everyone" is a sentence row, Off to start, with the honest limits behind its chevron', async () => {
        await mount();
        await goTo(/^Filters/);
        const row = host.querySelector('[data-preset="explicit_blur"]')!;
        expect(row.textContent).toContain('Explicit images for everyone');
        expect(row.textContent).toContain('blurs or blocks');
        expect((host.querySelector('[aria-label="Explicit images for everyone: on or off"]') as HTMLElement).textContent).toContain('Off');
        expect((host.querySelector('[aria-label="Explicit images for everyone: show settings"]') as HTMLButtonElement).disabled).toBe(true);
        expect(button(/^Save$/)!.disabled).toBe(true);
    });

    it('turning it On and saving publishes media.explicit_blur a member’s engine ACCEPTS, with no media field when it was never touched', async () => {
        await mount();
        await goTo(/^Filters/);
        await pick('Block invite links', 'Block');
        await act(async () => { button(/^Save$/)!.click(); });
        await flush();
        expect('media' in puts[0].doc).toBe(false);          // an untouched server's document is unchanged

        puts.length = 0;
        await goTo(/^Filters/);
        await act(async () => { (host.querySelector('[aria-label="Explicit images for everyone: on or off"]') as HTMLElement).click(); });
        const on = [...document.body.querySelectorAll('[role="option"]')].find(o => (o.textContent ?? '').startsWith('On')) as HTMLElement;
        await act(async () => { on.click(); });
        expect(button(/^Save$/)!.disabled).toBe(false);
        await act(async () => { (host.querySelector('[aria-label="Explicit images for everyone: show settings"]') as HTMLElement).click(); });
        expect(host.querySelector('[data-testid="rule-explicit_blur"]')!.textContent).toContain('an image looks explicit to a member');
        expect(host.textContent).toContain('A comfort filter, not moderation');
        await act(async () => { button(/^Save$/)!.click(); });
        await flush();
        expect(puts).toHaveLength(1);
        expect((puts[0].doc as { media?: unknown }).media).toEqual({ explicit_blur: 'required' });
        const engine = await loadRulesEngine();
        const set = engine.load(puts[0].doc as never, { expected_server_id: SID, signers: [kit.signerOf(mod)], cached: null });
        expect(set.info.engine_too_old).toBe(false);
        set.dispose();
        expect(host.textContent).toContain('Saved.');
    });

    it('choosing Block publishes media.explicit_action beside explicit_blur, which stays "required" so an older app still blurs', async () => {
        await mount();
        await goTo(/^Filters/);
        await act(async () => { (host.querySelector('[aria-label="Explicit images for everyone: on or off"]') as HTMLElement).click(); });
        const on = [...document.body.querySelectorAll('[role="option"]')].find(o => (o.textContent ?? '').startsWith('On')) as HTMLElement;
        await act(async () => { on.click(); });
        await act(async () => { (host.querySelector('[aria-label="Explicit images for everyone: show settings"]') as HTMLElement).click(); });
        const group = host.querySelector('[data-testid="rule-explicit_action"]')!;
        expect(group.textContent).toContain('Blur');
        expect(group.textContent).toContain('Block');
        const blockBtn = [...group.querySelectorAll('button')].find(b => (b.textContent ?? '').trim() === 'Block') as HTMLElement;
        await act(async () => { blockBtn.click(); });
        expect(host.querySelector('[data-testid="rule-explicit_blur"]')!.textContent).toContain('no Show button');
        await act(async () => { button(/^Save$/)!.click(); });
        await flush();
        expect((puts[puts.length - 1].doc as { media?: unknown }).media).toEqual({ explicit_blur: 'required', explicit_action: 'block' });
        const engine = await loadRulesEngine();
        const set = engine.load(puts[puts.length - 1].doc as never, { expected_server_id: SID, signers: [kit.signerOf(mod)], cached: null });
        expect(set.info.engine_too_old).toBe(false);
        set.dispose();
    });

    it('the slur filter is available and says nothing about its contents', async () => {
        await mount();
        await goTo(/^Filters/);
        const row = host.querySelector('[data-preset="slurs"]')!;
        expect(row.textContent).not.toMatch(/bundled/);
        expect((host.querySelector('[aria-label="Block slurs: what happens"]') as HTMLButtonElement).disabled).toBe(false);
        expect(row.textContent).toContain('The list isn’t shown');
    });

    it('a server that never published rules and runs Balanced opens with Block slurs ON as an unsaved suggestion, and says so', async () => {
        safetyLevel = 'balanced';
        await mount();
        await goTo(/^Filters/);
        expect((host.querySelector('[aria-label="Block slurs: what happens"]') as HTMLElement).textContent).toContain('Block');
        expect(host.querySelector('[data-testid="slurs-suggested"]')!.textContent).toMatch(/Balanced\s+protection level suggests/);
        expect(button(/^Save$/)!.disabled).toBe(false); // nothing is published until the owner presses Save
        expect(puts).toHaveLength(0);
    });

    it('Strict suggests it too; Relaxed and an unknown level do not', async () => {
        safetyLevel = 'strict';
        await mount(); await goTo(/^Filters/);
        expect(host.querySelector('[data-testid="slurs-suggested"]')).not.toBeNull();
        act(() => root.unmount()); root = createRoot(host);
        for (const lv of ['relaxed', undefined]) {
            safetyLevel = lv;
            await mount(); await goTo(/^Filters/);
            expect(host.querySelector('[data-testid="slurs-suggested"]')).toBeNull();
            expect((host.querySelector('[aria-label="Block slurs: what happens"]') as HTMLElement).textContent).toContain('Off');
            expect(button(/^Save$/)!.disabled).toBe(true);
            act(() => root.unmount()); root = createRoot(host);
        }
    });

    it('Save with the suggestion publishes: the slur words go ONLY into the encrypted policy message, the signed document carries just the list hash', async () => {
        safetyLevel = 'balanced';
        await mount(); await goTo(/^Filters/);
        await act(async () => { button(/^Save$/)!.click(); });
        await flush();
        expect(puts).toHaveLength(1);
        const { SLUR_SEED } = await import('../../utils/rules/slurList');
        const doc = JSON.stringify(puts[0].doc);
        const leaked = SLUR_SEED.map((w, i) => (doc.toLowerCase().includes(w) ? i : -1)).filter(i => i >= 0);
        expect(leaked).toEqual([]); // indexes, never the words
        const lists = (puts[0].doc as { lists: Array<{ id: string; source: string; content_hash?: string }> }).lists;
        expect(lists).toEqual([expect.objectContaining({ id: 'preset.slurs', source: 'client_part', content_hash: expect.stringMatching(/^[0-9a-f]{64}$/) })]);
        expect(policyMessages.size).toBe(1);
        const plain = JSON.parse(encrypted[0]) as { lists: Record<string, string[]> };
        expect(plain.lists['preset.slurs']).toEqual([...SLUR_SEED]);
    });

    it('"What happens" explains each choice, and file filters only offer what makes sense for a file', async () => {
        await mount();
        await goTo(/^Filters/);
        await act(async () => { (host.querySelector('[aria-label="Block risky files: what happens"]') as HTMLElement).click(); });
        const opts = [...document.body.querySelectorAll('[role="option"]')].map(o => o.textContent ?? '');
        expect(opts).toHaveLength(3);
        expect(opts[0]).toMatch(/^Block/);
        expect(opts[0]).toContain('stops the message before it is sent');
        expect(opts[1]).toMatch(/^Test only/);
        expect(opts[2]).toMatch(/^Off/);
    });

    it('switching a filter to Block and saving publishes a version-1 document that a member’s engine ACCEPTS', async () => {
        await mount();
        await goTo(/^Filters/);
        await pick('Block invite links', 'Block');
        const save = button(/^Save$/)!;
        expect(save.disabled).toBe(false);
        await act(async () => { save.click(); });
        await flush();
        expect(puts).toHaveLength(1);
        const doc = puts[0].doc as never;
        const engine = await loadRulesEngine();
        const set = engine.load(doc, { expected_server_id: SID, signers: [kit.signerOf(mod)], cached: null });
        expect(set.info.version).toBe(1);
        expect(set.evaluate({ channel_id: 'c1', now: 1 }, { text: 'https://discord.gg/abc' }, 'pre_send').outcome).toBe('block');
        set.dispose();
        expect(host.textContent).toContain('Saved.');
        expect(headVersion).toBe(1);
    });

    it('"Block risky files" published: a member’s engine stops an .exe and lets a .png through', async () => {
        await mount();
        await goTo(/^Filters/);
        await pick('Block risky files', 'Block');
        await act(async () => { button(/^Save$/)!.click(); });
        await flush();
        const engine = await loadRulesEngine();
        const set = engine.load(puts[0].doc as never, { expected_server_id: SID, signers: [kit.signerOf(mod)], cached: null });
        const at = (name: string) => set.evaluate({ channel_id: 'c1', now: 1 }, { text: '', attachments: [{ name, mime: '', size: 10 }] }, 'pre_send').outcome;
        expect(at('Setup.EXE')).toBe('block');
        expect(at('photo.png')).toBe('allow');
        set.dispose();
    });

    it('a number changed inside the sentence is published (mentions: at most 3)', async () => {
        await mount();
        await goTo(/^Filters/);
        await pick('Limit mentions', 'Block');
        await act(async () => { (host.querySelector('[aria-label="Limit mentions: show settings"]') as HTMLElement).click(); });
        await act(async () => { setValue(host.querySelector('input[aria-label="Limit mentions: most mentions"]') as HTMLInputElement, '3'); });
        expect(host.querySelector('[data-preset="mention_spam"]')!.textContent).toContain('at most 3');
        await act(async () => { button(/^Save$/)!.click(); });
        await flush();
        const rule = (puts[0].doc as { rules: Array<{ id: string; params: { max: number } }> }).rules.find(r => r.id === 'preset.mention_spam')!;
        expect(rule.params.max).toBe(3);
    });

    it('custom words: the PLAINTEXT goes only into the encrypted policy message, never into the signed document', async () => {
        await mount();
        await goTo(/Word & link lists/);
        await act(async () => { setValue(host.querySelector('input[aria-label="Add a word or phrase"]') as HTMLInputElement, 'secretword'); });
        await act(async () => { button(/^Add$/)!.click(); });
        expect(host.textContent).toContain('secretword'); // shown as a chip
        await act(async () => { button(/^Turn it on$/)!.click(); });
        await act(async () => { button(/^Save$/)!.click(); });
        await flush();
        expect(puts).toHaveLength(1);
        expect(JSON.stringify(puts[0].doc)).not.toContain('secretword');
        expect((puts[0].doc as { client_part?: { channel_id: string } }).client_part?.channel_id).toBe('policy-1');
        expect(policyMessages.size).toBe(1);
    });

    it('the lists page shows the starter scam list read-only with its count, and the slur list as a count only (the words are never shown)', async () => {
        await mount();
        await goTo(/Word & link lists/);
        const scam = host.querySelector('[aria-label="Known scam sites"]')!;
        expect(scam.textContent).toMatch(/\d+ sites/);
        expect(scam.querySelector('button[aria-label^="Remove"]')).toBeNull();
        const slurs = host.querySelector('section[aria-label="Slurs"]')!;
        const { SLUR_SEED } = await import('../../utils/rules/slurList');
        expect(slurs.querySelector('[data-testid="slur-count"]')!.textContent).toBe(`${SLUR_SEED.length} entries`);
        expect(slurs.textContent).toMatch(/aren.t shown here on purpose/);
        expect(slurs.querySelectorAll('li, button').length).toBe(0); // no chips: nothing to read, nothing to remove
        const shown = SLUR_SEED.map((w, i) => (host.textContent!.toLowerCase().includes(w) ? i : -1)).filter(i => i >= 0);
        expect(shown).toEqual([]);
    });

    it('a 409 shows the plain "Another moderator changed the rules" message and keeps the edits', async () => {
        await mount();
        await goTo(/^Filters/);
        await pick('Block invite links', 'Block');
        putStatus = 409;
        await act(async () => { button(/^Save$/)!.click(); });
        await flush();
        expect(host.textContent).toContain('Another moderator changed the rules. Review and save again.');
        expect((host.querySelector('[aria-label="Block invite links: what happens"]') as HTMLElement).textContent).toContain('Block');
    });

    it('"Test a message" runs the DRAFT (nothing published), underlines the match and names the filter that fired', async () => {
        await mount();
        await goTo(/^Filters/);
        await pick('Block invite links', 'Block');
        await goTo(/Test a message/);
        await typeSample('join https://discord.gg/abc');
        expect(host.textContent).toContain('Would be stopped before sending.');
        expect(host.textContent).toContain('Others’ apps would hide it.');
        expect(host.textContent).toContain('Runs on this device only');
        expect(host.querySelector('.mr-fired')!.textContent).toContain('Block invite links');
        expect(puts).toHaveLength(0);
    });

    it('"Test only" filters never block, and the test says what they WOULD have caught', async () => {
        await mount();
        await goTo(/^Filters/);
        await pick('Block invite links', 'Test only');
        await goTo(/Test a message/);
        await typeSample('https://discord.gg/abc');
        expect(host.textContent).toContain('Would go through.');
        expect(host.textContent).toContain('would have caught this once');
    });

    it('a pretend file name tries "Block risky files"', async () => {
        await mount();
        await goTo(/^Filters/);
        await pick('Block risky files', 'Block');
        await goTo(/Test a message/);
        await act(async () => { setValue(host.querySelector('input[aria-label="File name to test"]') as HTMLInputElement, 'setup.exe'); });
        await vi.waitFor(async () => { await flush(1); expect(host.textContent).toContain('Would be stopped before sending.'); }, { timeout: 5000, interval: 40 });
    });

    it('with every filter off the test page says so instead of a silent pass', async () => {
        await mount();
        await goTo(/Test a message/);
        expect(host.textContent).toContain('No filter is on yet');
    });

    // LAST on purpose: it leaves a trusted version-1 document in this file's (module-level) secure store mock.
    it('once rules exist, the protection level never overrides them (slurs stays Off if the owner left it off)', async () => {
        safetyLevel = 'strict';
        const engine = await loadRulesEngine();
        existingDoc = kit.signDoc(engine, kit.bodyOf(1, null, mod, [kit.BLOCK_INVITES] as never, { server_id: SID, created_at: 1_700_000_000 }), mod) as unknown as Record<string, unknown>;
        // (signers come from the same fake as everywhere else in this file)
        await mount(); await goTo(/^Filters/);
        expect(host.querySelector('[data-testid="slurs-suggested"]')).toBeNull();
        expect((host.querySelector('[aria-label="Block slurs: what happens"]') as HTMLElement).textContent).toContain('Off');
    });

    it('opened from "Recommended: turn on the slur filter" on a server whose published rules lack it: Block slurs starts ON, unsaved, with the note', async () => {
        safetyLevel = 'strict';
        const engine = await loadRulesEngine();
        existingDoc = kit.signDoc(engine, kit.bodyOf(1, null, mod, [kit.BLOCK_INVITES] as never, { server_id: SID, created_at: 1_700_000_000 }), mod) as unknown as Record<string, unknown>;
        await mount({ preselectSlurs: true }); await goTo(/^Filters/);
        expect((host.querySelector('[aria-label="Block slurs: what happens"]') as HTMLElement).textContent).toContain('Block');
        expect(host.querySelector('[data-testid="slurs-suggested"]')!.textContent).toMatch(/Strict\s+protection level suggests/);
        expect(button(/^Save$/)!.disabled).toBe(false);
        expect(puts).toHaveLength(0); // nothing is published until the owner presses Save
    });

    it('the preselect never turns off or changes a slur rule the owner already has (and adds nothing else)', async () => {
        safetyLevel = 'strict';
        const engine = await loadRulesEngine();
        const slurs = { id: 'preset.slurs', name: 'Block slurs', category: 'protect', kind: 'keywords', mode: 'test', params: { lists: ['preset.slurs'], leet: true, whole_word: true, norm: ['stretch', 'spaced'] }, actions: [{ type: 'flag' }] };
        existingDoc = kit.signDoc(engine, kit.bodyOf(1, null, mod, [slurs] as never, { server_id: SID2, created_at: 1_700_000_000 }), mod) as unknown as Record<string, unknown>;
        await mount({ preselectSlurs: true, sid: SID2 }); await goTo(/^Filters/);
        expect(host.querySelector('[data-testid="slurs-suggested"]')).toBeNull();
        expect(button(/^Save$/)!.disabled).toBe(true);
    });

    describe('inside the Server Settings unsaved-changes guard', () => {
        let closed = 0;
        const Shell = () => {
            const unsaved = useUnsavedChangesGuard('Your server changes');
            return React.createElement(UnsavedChangesContext.Provider, { value: unsaved.context },
                React.createElement(ServerRulesTab, { server: { server_id: SID2 }, token: 't', userId: 'me' }),
                React.createElement('button', { type: 'button', 'data-testid': 'shell-close', onClick: () => unsaved.guard(() => { closed++; }) }, 'Close'),
                unsaved.dialog);
        };
        const mountShell = async () => {
            closed = 0;
            act(() => root.render(React.createElement(Shell)));
            await vi.waitFor(async () => { await flush(1); expect(host.textContent).not.toContain('Loading rules'); }, { timeout: 5000, interval: 25 });
        };
        const prompt = () => [...document.body.querySelectorAll('[role="dialog"]')].find(d => /unsaved changes/i.test(d.textContent ?? '')) as HTMLElement | undefined;
        const promptButton = (label: string) => [...(prompt()?.querySelectorAll('button') ?? [])].find(b => (b.textContent ?? '').trim() === label) as HTMLButtonElement | undefined;
        const close = async () => { await act(async () => { (host.querySelector('[data-testid="shell-close"]') as HTMLElement).click(); }); await flush(2); };

        it('the prompt offers Save; it saves the rules text AND publishes the filters, then continues', async () => {
            await mountShell();
            await act(async () => { setValue(host.querySelector('input[aria-label="Rule 1 title"]') as HTMLInputElement, 'Be kind, always'); });
            await goTo(/^Filters/);
            await pick('Block invite links', 'Block');
            await close();
            expect(prompt()?.textContent).toContain('Rules and filters');
            expect(promptButton('Save')).toBeTruthy();
            await act(async () => { promptButton('Save')!.click(); });
            await vi.waitFor(async () => { await flush(1); expect(closed).toBe(1); }, { timeout: 5000, interval: 25 });
            expect(safetyPuts).toHaveLength(1);
            expect((safetyPuts[0] as { rules: Array<{ title: string }> }).rules[0].title).toBe('Be kind, always');
            expect(puts).toHaveLength(1);
            expect(prompt()).toBeUndefined();
        });

        it('a failed publish keeps the person editing: no close, the prompt says it did not save, and the screen shows why', async () => {
            await mountShell();
            await goTo(/^Filters/);
            await pick('Block invite links', 'Block');
            putStatus = 409;
            await close();
            await act(async () => { promptButton('Save')!.click(); });
            await flush();
            expect(closed).toBe(0);
            expect(prompt()?.textContent).toMatch(/did not save/);
            expect(host.textContent).toContain('Another moderator changed the rules. Review and save again.');
            await act(async () => { promptButton('Keep editing')!.click(); });
            expect((host.querySelector('[aria-label="Block invite links: what happens"]') as HTMLElement).textContent).toContain('Block');
        });

        it('a failed rules-text save stops before publishing anything', async () => {
            await mountShell();
            await act(async () => { setValue(host.querySelector('input[aria-label="Rule 1 title"]') as HTMLInputElement, 'Be kind, always'); });
            await goTo(/^Filters/);
            await pick('Block invite links', 'Block');
            safetyPutFails = true;
            await close();
            await act(async () => { promptButton('Save')!.click(); });
            await flush();
            expect(closed).toBe(0);
            expect(puts).toHaveLength(0);
            expect(prompt()?.textContent).toMatch(/did not save/);
        });
    });
});
