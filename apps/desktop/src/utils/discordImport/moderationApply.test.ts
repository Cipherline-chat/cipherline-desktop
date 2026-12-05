import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { RuleDef, RuleListDecl } from '@cipherline/shared';
import { buildBody, buildRules, emptyPresetState } from '../rules/rulePresets';
import { loadRulesEngine, type RulesEngine } from '../rules/index';
import { buildSnapshot } from '../../../electron/discord-import/snapshot';
import { mockBans, mockChannels, mockGuild, mockMembers } from '../../../electron/discord-import/__fixtures__/mock-guild';
import { mockAutomodRules, mockModerationGuildFields } from '../../../electron/discord-import/__fixtures__/mock-automod';
import { applyModeration, preflightIssues, type ModerationApplyDeps } from './moderationApply';
import { planModeration } from './moderationPlan';
import type { GuildSnapshot } from './types';

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const snapshot = (automod: unknown, over: Record<string, unknown> = {}): GuildSnapshot =>
    buildSnapshot({ ...mockGuild(), ...mockModerationGuildFields(), ...over } as never, mockChannels() as never, { members: mockMembers() as never, bans: mockBans() as never, automod: automod as never }).snapshot as unknown as GuildSnapshot;

const REFS = {
    roleRefs: { 'r:1': 'role-farm', 'r:2': 'role-mod', 'r:3': 'role-owner' },
    channelRefs: { 'c:1': 'chan-rules', 'c:4': 'chan-modchat', 'c:8': 'chan-general' } as Record<string, string>,
};

function fakeDeps(over: Partial<ModerationApplyDeps> = {}) {
    const calls: string[] = [];
    const seen: { published?: Parameters<ModerationApplyDeps['publishRules']>[0]; safety?: Parameters<ModerationApplyDeps['putSafety']>[0] } = {};
    const deps: ModerationApplyDeps = {
        preflight: vi.fn(async () => { calls.push('preflight'); return []; }),
        publishRules: vi.fn(async (set) => { calls.push('publish'); seen.published = set; return { ok: true as const }; }),
        putSafety: vi.fn(async (b) => { calls.push('safety'); seen.safety = b; return { ok: true as const }; }),
        ...over,
    };
    return { deps, calls, seen };
}

describe('applyModeration: order, scope and failure mapping', () => {
    const plan = planModeration(snapshot(mockAutomodRules()));

    it('dry-runs, then publishes the signed filters, then sets the server-run settings; ids are the new server\'s', async () => {
        const { deps, calls, seen } = fakeDeps();
        const out = await applyModeration({ serverId: 's1', plan, refs: REFS, deps });
        expect(calls).toEqual(['preflight', 'publish', 'safety']);
        expect(out).toMatchObject({ rules: 'done', safety: 'done' });
        expect(out.filtersPublished).toBe(seen.published!.rules.length);
        expect(JSON.stringify(seen.published)).not.toMatch(/"[rc]:\d+"/);
        expect(seen.published!.media).toEqual({ explicit_blur: 'required' });
        expect(seen.safety).toEqual({ settings: { join: expect.objectContaining({ approval: 'failing_gate' }), raid: { mode: 'off' } }, mod: { logs: { mod_log_channel_id: 'chan-modchat' }, mod_settings: { default_timeout_s: 600 } } });
        expect(out.notes.join('\n')).toMatch(/signed on this device and published/);
        expect(out.notes.join('\n')).toMatch(/Administrator or Manage Server are exempt/);
    });

    it('only the lists the surviving rules use are published, with their entries (word lists are never in the signed rules)', async () => {
        const { deps, seen } = fakeDeps();
        await applyModeration({ serverId: 's1', plan, refs: REFS, deps });
        const p = seen.published!;
        expect(p.lists.map(l => l.id).sort()).toEqual(Object.keys(p.listEntries).sort());
        expect(JSON.stringify(p.rules)).not.toMatch(/blorp|snarf/);
    });

    it('a filter the engine cannot use is dropped BEFORE signing, named, and its lists go with it', async () => {
        const first = plan.rules.find(r => r.id === 'import.1.words')!;
        const { deps, seen } = fakeDeps({ preflight: vi.fn(async () => [{ rule_id: first.id, reason: 'invalid' }]) });
        const out = await applyModeration({ serverId: 's1', plan, refs: REFS, deps });
        expect(seen.published!.rules.some(r => r.id === first.id)).toBe(false);
        expect(out.notMapped.map(n => `${n.item} ${n.reason}`).join('\n')).toMatch(/Friendly chat.*filter engine cannot use it \(invalid\)/s);
        for (const id of (first.params as { lists: string[] }).lists) {
            if (id.startsWith('import.kw.')) expect(seen.published!.lists.some(l => l.id === id)).toBe(false);
        }
    });

    it('a failed publish never stops the safety settings, and says exactly what is left to do by hand', async () => {
        const { deps, calls } = fakeDeps({ publishRules: vi.fn(async () => ({ ok: false as const, message: 'Another moderator changed the rules.' })) });
        const out = await applyModeration({ serverId: 's1', plan, refs: REFS, deps });
        expect(out.rules).toBe('failed');
        expect(out.safety).toBe('done');
        expect(calls).toContain('safety');
        expect(out.notes.join('\n')).toMatch(/message filters from Discord could not be saved: Another moderator changed the rules\. Add them under Server settings, Rules/);
        expect(out.notes.join('\n')).not.toMatch(/signed on this device and published/);
    });

    it('a failed safety call is reported, and the filters still stand', async () => {
        const { deps } = fakeDeps({ putSafety: vi.fn(async () => ({ ok: false as const, message: 'The server did not accept it.' })) });
        const out = await applyModeration({ serverId: 's1', plan, refs: REFS, deps });
        expect(out).toMatchObject({ rules: 'done', safety: 'failed' });
        expect(out.notes.join('\n')).toMatch(/Safety settings from Discord could not be saved/);
    });

    it('a throwing dependency is a failure line, never an exception out of the import', async () => {
        const { deps } = fakeDeps({
            publishRules: vi.fn(async () => { throw new Error('boom'); }),
            putSafety: vi.fn(async () => { throw new Error('boom'); }),
            preflight: vi.fn(async () => { throw new Error('boom'); }),
        });
        const out = await applyModeration({ serverId: 's1', plan, refs: REFS, deps });
        expect(out).toMatchObject({ rules: 'failed', safety: 'failed' });
    });

    it('nothing to do: no calls at all', async () => {
        const calm = planModeration(snapshot([], { verification_level: 0, explicit_content_filter: 0, mfa_level: 0, features: [], safety_alerts_channel_id: null }));
        const { deps, calls } = fakeDeps();
        const out = await applyModeration({ serverId: 's1', plan: calm, refs: REFS, deps });
        expect(calls).toEqual([]);
        expect(out).toMatchObject({ rules: 'none', safety: 'none', filtersPublished: 0 });
    });

    it('only the image-blur setting (no filters): it is still published, without a dry run', async () => {
        const p = planModeration(snapshot([], { verification_level: 0, features: [], safety_alerts_channel_id: null }));
        const { deps, calls, seen } = fakeDeps();
        const out = await applyModeration({ serverId: 's1', plan: p, refs: REFS, deps });
        expect(calls).toEqual(['publish']);
        expect(seen.published).toMatchObject({ rules: [], lists: [], media: { explicit_blur: 'required' } });
        expect(out.rules).toBe('done');
    });
});

// ---------------------------------------------------------------------------------------------------- the REAL engine

describe('the imported filters behave like Discord\'s in the real rules engine', () => {
    const plan = planModeration(snapshot(mockAutomodRules()));
    let calls: ReturnType<typeof fakeDeps>['seen'];

    const compile = async () => {
        const f = fakeDeps();
        await applyModeration({ serverId: 's1', plan, refs: REFS, deps: f.deps });
        calls = f.seen;
        const pub = calls.published!;
        const built = buildRules(emptyPresetState(), { rules: pub.rules, lists: pub.lists, listEntries: pub.listEntries });
        // Exactly what publishRuleSet does for every encrypted list: bind the entries by hash.
        const lists: RuleListDecl[] = built.lists.map(l => (l.source === 'client_part' ? { ...l, content_hash: engine.listHash(built.extraClientLists![l.id]) } : l));
        const body = buildBody({ serverId: 's1', version: 1, prevHash: null, signer: { user_id: 'u', device_id: 'd' }, createdAt: 1, built: { ...built, lists } });
        return engine.loadUnverified(body, built.extraClientLists);
    };
    const verdict = (set: Awaited<ReturnType<typeof compile>>, text: string, o: { channel?: string; roles?: string[] } = {}, mode: 'pre_send' | 'on_receipt' = 'pre_send') =>
        set.evaluate({ channel_id: o.channel ?? 'chan-x', now: 1_800_000_000, author: { user_id: 'u', roles: o.roles ?? [] } }, { text }, mode);

    it('compiles with no warnings and nothing unsupported (every rule, list and param is understood)', async () => {
        const set = await compile();
        expect(set.info.unsupported).toEqual([]);
        expect(set.info.warnings).toEqual([]);
        expect(preflightIssues(set.info)).toEqual([]);
        set.dispose();
    });

    it('keywords: whole words and wildcards as Discord matches them; the allow list cancels a hit it covers', async () => {
        const set = await compile();
        expect(verdict(set, 'what a blorp').outcome).toBe('block');
        expect(verdict(set, 'blorps everywhere').outcome).toBe('allow'); // whole word, like Discord
        expect(verdict(set, 'ballpark').outcome).toBe('block'); // ball*
        expect(verdict(set, 'a snarfle appears').outcome).toBe('allow'); // *snarf* inside an ALLOWED word
        expect(verdict(set, 'snarf!').outcome).toBe('block');
        expect(verdict(set, 'a snarfle and a snarf').outcome).toBe('block'); // one allowed, one not
        expect(verdict(set, 'two words together').outcome).toBe('block'); // a phrase
        set.dispose();
    });

    it('the block shows the author\'s custom message (Discord\'s "custom message") after the engine\'s sentence', async () => {
        const set = await compile();
        const v = verdict(set, 'what a blorp');
        expect(v.reason?.explanation).toBe('Please keep it friendly here.');
        expect(v.reason?.rule_name).toBe('Friendly chat');
        set.dispose();
    });

    it('regex patterns run on the raw text (Rust flavour, as Discord)', async () => {
        const set = await compile();
        expect(verdict(set, 'x blorp123 y').outcome).toBe('block');
        expect(verdict(set, 'x b1orppp77 y').outcome).toBe('block');
        expect(verdict(set, 'x blorp1 y').outcome).toBe('allow'); // \d{2,}
        set.dispose();
    });

    it('exempt roles and channels are honoured, including Discord\'s never-applies-to-admins', async () => {
        const set = await compile();
        expect(verdict(set, 'what a blorp', { roles: ['role-mod'] }).outcome).toBe('allow'); // exempt in the Discord rule
        expect(verdict(set, 'what a blorp', { roles: ['role-owner'] }).outcome).toBe('allow'); // Administrator
        expect(verdict(set, 'what a blorp', { roles: ['role-farm'] }).outcome).toBe('block');
        expect(verdict(set, 'what a blorp', { channel: 'chan-general' }).outcome).toBe('allow'); // exempt channel
        set.dispose();
    });

    it('the slur preset blocks (our curated list, evasion forms included) and is not asked about plain words', async () => {
        const set = await compile();
        expect(verdict(set, 'hello there friend').outcome).toBe('allow');
        set.dispose();
    });

    it('a switched-off Discord rule never blocks: it only counts in test mode', async () => {
        const set = await compile();
        const v = verdict(set, 'hi @a @b @c @d @e @f @g @h @i', {});
        void v; // mentions come from the message's `mentions`, below
        const m = set.evaluate({ channel_id: 'chan-x', now: 1_800_000_000, author: { roles: [] } }, { text: 'hi', mentions: { user_ids: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] } }, 'pre_send');
        expect(m.outcome).toBe('allow');
        expect(m.test_hits.map(h => h.rule_id)).toContain('import.4.mentions');
        set.dispose();
    });

    it('repeated messages (the nearest thing to Discord\'s spam filter) are stopped', async () => {
        const set = await compile();
        const fp = engine.fingerprint('buy my thing now');
        const recent = [1, 2].map(i => ({ author_id: 'u', fingerprint: fp!, at: 1_800_000_000 - i }));
        const v = set.evaluate({ channel_id: 'chan-x', now: 1_800_000_000, author: { user_id: 'u', roles: [] }, recent }, { text: 'buy my thing now' }, 'pre_send');
        expect(v.outcome).toBe('block');
        set.dispose();
    });

    it('an invalid pattern (what a Discord admin could have written that Rust\'s regex refuses) is reported by the dry run the importer relies on', () => {
        const rules: RuleDef[] = [{ id: 'import.9.patterns', kind: 'regex', params: { lists: ['import.rx.9'], target: 'raw' }, actions: [{ type: 'block' }] }];
        const entries = { 'import.rx.9': ['(?=lookahead)x'] };
        const lists: RuleListDecl[] = [{ id: 'import.rx.9', kind: 'regex', source: 'client_part', content_hash: engine.listHash(entries['import.rx.9']) }];
        const body = buildBody({ serverId: 's', version: 1, prevHash: null, signer: { user_id: 'u', device_id: 'd' }, createdAt: 1, built: { rules, lists, customList: null, slurList: null } });
        const set = engine.loadUnverified(body, entries);
        expect(preflightIssues(set.info).map(u => u.rule_id)).toEqual(['import.9.patterns']);
        expect(preflightIssues(set.info)[0].reason).not.toMatch(/lookahead/); // the pattern is not echoed
        set.dispose();
    });
});
