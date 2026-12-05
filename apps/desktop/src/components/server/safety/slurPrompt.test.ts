// @vitest-environment jsdom
/**
 * "Recommended: turn on the slur filter": when it applies (level x published rules), who sees it, that it can be dismissed per server
 * and that the dismissal persists, the one-click open, and the nav badge count it feeds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

let level: string | undefined = 'balanced';
let doc: { rules: Array<{ id: string }> } | null = null;
let safetyStatus = 200;
let rulesetFails = false;
const gets: string[] = [];
vi.mock('axios', () => ({
    default: {
        get: async (url: string) => {
            gets.push(url);
            if (/\/safety$/.test(url)) {
                if (safetyStatus !== 200) throw Object.assign(new Error('x'), { response: { status: safetyStatus } });
                return { data: { ...(level ? { level } : {}) } };
            }
            if (/\/ruleset$/.test(url)) {
                if (rulesetFails) throw new Error('down');
                return { data: doc ? { version: 1, doc } : { version: 0 } };
            }
            throw new Error(`unmocked ${url}`);
        },
    },
}));
const kv = new Map<string, string>();
vi.mock('../../../utils/secureLocalStore', () => {
    const o = { getItem: (k: string) => kv.get(k) ?? null, setItem: (k: string, v: string) => { kv.set(k, v); }, removeItem: (k: string) => { kv.delete(k); } };
    return { default: o, secureLocalStore: o };
});

const { slurFilterRecommended, slurPromptDismissKey, SLUR_PROMPT } = await import('../../../utils/rules/slurRecommendation');
const { useSlurPrompt } = await import('../../../hooks/useSlurPrompt');
const { attentionRows } = await import('./safetyLogic');
const { NeedsAttentionCard } = await import('./HomeParts');

describe('slurFilterRecommended: level x published rules', () => {
    const slursRule = (mode: string) => ({ id: 'preset.slurs', mode });
    it.each([
        ['balanced', null, true], ['strict', null, true],
        ['balanced', { rules: [] }, true], ['strict', { rules: [{ id: 'preset.invite_links' }] }, true],
        ['relaxed', null, false], ['off', null, false], ['lockdown', null, false], [undefined, null, false], [null, null, false],
        ['balanced', { rules: [slursRule('on')] }, false],
        // any state of the slur rule counts as handled: the owner chose how it behaves
        ['strict', { rules: [slursRule('test')] }, false],
        ['strict', { rules: [{ id: 'preset.custom_words' }] }, true], // a custom word list is not the slur list
        ['balanced', { rules: [{ id: 'someone.elses.slurs' }] }, true],
    ] as const)('%s with %j -> %s', (lv, d, want) => {
        expect(slurFilterRecommended(lv, d as never)).toBe(want);
    });
    it('a malformed document never throws and never nags on a guess about the rule', () => {
        expect(slurFilterRecommended('balanced', { rules: [null as never, { id: 5 as never }, { id: 'preset.slurs' }] })).toBe(false);
        expect(slurFilterRecommended('balanced', {} as never)).toBe(true);
    });
    it('the dismissal key is per account and server', () => {
        expect(slurPromptDismissKey('u1', 's1')).toBe('cipherline_slur_prompt_dismissed_u1_s1');
        expect(slurPromptDismissKey('u1', 's1')).not.toBe(slurPromptDismissKey('u1', 's2'));
        expect(slurPromptDismissKey('u1', 's1')).not.toBe(slurPromptDismissKey('u2', 's1'));
    });
});

describe('the Needs attention row', () => {
    const opts = { canOpenInbox: true, fullAccess: true };
    it('is added for a manager when the prompt applies, last, dismissible, one click to the slur filter', () => {
        const rows = attentionRows({ pending_join_requests: 2 }, [], { ...opts, slurPrompt: true });
        const row = rows[rows.length - 1];
        expect(rows.map(r => r.id)).toEqual(['joins', SLUR_PROMPT.id]);
        expect(row).toMatchObject({ title: 'Recommended: turn on the slur filter', fix: 'Turn on', go: { kind: 'slurFilter' }, dismissible: true });
    });
    it('is absent when the prompt does not apply, and for a limited moderator', () => {
        expect(attentionRows(null, [], { ...opts, slurPrompt: false })).toEqual([]);
        expect(attentionRows(null, [], opts)).toEqual([]);
        expect(attentionRows(null, [], { canOpenInbox: true, fullAccess: false, slurPrompt: true })).toEqual([]);
    });
    it('names no slur and promises no automatic change', () => {
        expect(SLUR_PROMPT.cause).toMatch(/you press Save/);
    });
});

let root: Root; let host: HTMLDivElement;
beforeEach(() => {
    level = 'balanced'; doc = null; safetyStatus = 200; rulesetFails = false; gets.length = 0; kv.clear();
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };

function Probe(props: { enabled?: boolean; userId?: string | null; refreshKey?: string; serverId?: string }) {
    const p = useSlurPrompt({ serverId: props.serverId ?? 'S1', token: 't', userId: props.userId === undefined ? 'U1' : props.userId, enabled: props.enabled ?? true, refreshKey: props.refreshKey });
    const rows = attentionRows(null, [], { canOpenInbox: false, fullAccess: true, slurPrompt: p.show });
    return React.createElement('div', null,
        React.createElement('span', { 'data-testid': 'badge' }, String(rows.length)),
        React.createElement(NeedsAttentionCard, { rows, loading: false, error: false, onRetry: () => {}, onGo: g => { (window as unknown as { __go: unknown }).__go = g; }, onDismiss: id => { if (id === SLUR_PROMPT.id) p.dismiss(); } }));
}
const render = async (props: React.ComponentProps<typeof Probe> = {}) => { act(() => root.render(React.createElement(Probe, props))); await settle(); };
const badge = () => host.querySelector('[data-testid="badge"]')!.textContent;
const btn = (re: RegExp) => [...host.querySelectorAll('button')].find(b => re.test(b.textContent ?? '')) as HTMLButtonElement | undefined;

describe('useSlurPrompt + the card', () => {
    it('shows for a manager at Balanced with no published rules: row visible, badge counts 1', async () => {
        await render();
        expect(badge()).toBe('1');
        expect(host.textContent).toContain('Recommended: turn on the slur filter');
        expect(btn(/^Turn on$/)).toBeTruthy();
        expect(btn(/^Not now$/)).toBeTruthy();
    });
    it('also when the published rules have the slur list off, but not when it is in them', async () => {
        doc = { rules: [{ id: 'preset.invite_links' }] };
        await render(); expect(badge()).toBe('1');
        act(() => root.unmount()); root = createRoot(host);
        doc = { rules: [{ id: 'preset.slurs' }] };
        await render(); expect(badge()).toBe('0');
    });
    it('not at Relaxed, and nothing is asked of the server for someone who cannot manage rules', async () => {
        level = 'relaxed';
        await render(); expect(badge()).toBe('0');
        act(() => root.unmount()); root = createRoot(host); gets.length = 0;
        level = 'strict';
        await render({ enabled: false });
        expect(badge()).toBe('0');
        expect(gets).toEqual([]);
    });
    it('a 403 from Safety (not a manager after all) or a failed read shows nothing', async () => {
        safetyStatus = 403;
        await render(); expect(badge()).toBe('0');
        act(() => root.unmount()); root = createRoot(host);
        safetyStatus = 200; rulesetFails = true;
        await render(); expect(badge()).toBe('0');
    });
    it('"Turn on" hands the host the slurFilter destination', async () => {
        await render();
        await act(async () => { btn(/^Turn on$/)!.click(); });
        expect((window as unknown as { __go: unknown }).__go).toEqual({ kind: 'slurFilter' });
    });
    it('"Not now" hides it, drops the badge and persists per server; another server still shows it', async () => {
        await render();
        await act(async () => { btn(/^Not now$/)!.click(); });
        await settle();
        expect(badge()).toBe('0');
        expect(kv.get(slurPromptDismissKey('U1', 'S1'))).toBe('1');
        // a fresh mount (reopening Settings) stays dismissed
        act(() => root.unmount()); root = createRoot(host);
        await render(); expect(badge()).toBe('0');
        // a different server is its own decision
        act(() => root.unmount()); root = createRoot(host);
        await render({ serverId: 'S2' }); expect(badge()).toBe('1');
        // and a different account on the same server
        act(() => root.unmount()); root = createRoot(host);
        await render({ userId: 'U2' }); expect(badge()).toBe('1');
    });
    it('re-reads when the host says so (leaving Rules & filters after Save clears the prompt)', async () => {
        await render({ refreshKey: 'rules' }); expect(badge()).toBe('1');
        doc = { rules: [{ id: 'preset.slurs' }] }; // the owner saved with it on
        await render({ refreshKey: 'safety' }); expect(badge()).toBe('0');
    });
    it('without a user id it still works for the session and never throws on dismiss', async () => {
        await render({ userId: null }); expect(badge()).toBe('1');
        await act(async () => { btn(/^Not now$/)!.click(); }); await settle();
        expect(badge()).toBe('0');
        expect([...kv.keys()]).toEqual([]);
    });
});

describe('wiring (source): the one instance feeds the badge and the row, and the click opens Rules with the draft preselected', () => {
    const read = async (p: string) => (await import('node:fs')).readFileSync(new URL(p, import.meta.url), 'utf8');
    it('the modal counts it in the Safety badge, gates it on the Rules tab permission and passes the preselect to the Rules tab', async () => {
        const src = await read('../ServerSettingsModal.tsx');
        expect(src).toMatch(/useSlurPrompt\(\{[^}]*enabled: tabVisibility\.rules/);
        expect(src).toMatch(/\(slurPrompt\.show \? 1 : 0\)/);
        expect(src).toMatch(/<ServerRulesTab[^>]*preselectSlurs=\{rulesPreselect\}/);
        expect(src).toMatch(/slurPrompt=\{\{ show: slurPrompt\.show, dismiss: slurPrompt\.dismiss, open:/);
    });
    it('the rules editor only preselects the slur rule, and only for a published set that lacks it', async () => {
        const src = await read('../../../hooks/useRulesEditor.ts');
        expect(src).toMatch(/preselectSlurs && !read\.state\.enabled\.slurs \? \{ slurs: true \} : \{\}/);
    });
});
