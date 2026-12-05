import { describe, it, expect } from 'vitest';
import { RULES_LIMITS } from '@cipherline/shared';
import { buildSnapshot } from '../../../electron/discord-import/snapshot';
import { mockBans, mockChannels, mockGuild, mockMembers } from '../../../electron/discord-import/__fixtures__/mock-guild';
import { mockAutomodRules, mockModerationGuildFields } from '../../../electron/discord-import/__fixtures__/mock-automod';
import { SLUR_SEED } from '../rules/presetLists';
import { PROFANITY_SEED, SEXUAL_SEED } from '../rules/wordPresetLists';
import { bindModerationPlan, IMPORT_SLUR_LIST_ID, planModeration } from './moderationPlan';
import type { GuildSnapshot } from './types';

// The mock guild's snapshot numbers: channels from 0 in snowflake order (rules 1, mod-chat 4, general 8), roles Farmhand 1, Moderator 2, Owner 3 (Administrator).
const snapshot = (automod: unknown, guildOver: Record<string, unknown> = {}): GuildSnapshot =>
    buildSnapshot({ ...mockGuild(), ...mockModerationGuildFields(), ...guildOver } as never, mockChannels() as never, { members: mockMembers() as never, bans: mockBans() as never, automod: automod as never }).snapshot as unknown as GuildSnapshot;

const items = (p: { notMapped: Array<{ item: string; reason: string }> }) => p.notMapped.map(n => `${n.item}: ${n.reason}`).join('\n');

describe('planModeration: the Discord -> Cipherline mapping for AutoMod rules', () => {
    // The member-profile rule has its own describe below (it needs its own lists, and the fixture already uses most of the list budget).
    const plan = planModeration(snapshot(mockAutomodRules().filter(r => (r as { name?: string }).name !== 'Bad names')));
    const rule = (re: RegExp) => plan.rules.find(r => re.test(r.id))!;

    it('a keyword rule becomes a keywords rule over an ENCRYPTED list (entries are never in the signed document), with wildcards kept', () => {
        const r = rule(/\.words$/);
        const listId = (r.params as { lists: string[] }).lists[0];
        const decl = plan.lists.find(l => l.id === listId)!;
        expect(decl).toMatchObject({ kind: 'keywords', source: 'client_part' });
        expect(decl.entries).toBeUndefined();
        // `bad*mid` (a * inside) and a lone `*` cannot be matched; the rest travel as written.
        expect(plan.listEntries[listId]).toEqual(['blorp', '*snarf*', 'ball*', 'two words']);
        expect(JSON.stringify(plan.rules)).not.toContain('blorp');
        expect(r.params).toMatchObject({ whole_word: true, leet: false });
    });

    it('the allow list becomes an encrypted allow list on the same rule (engine params.allow_lists)', () => {
        const r = rule(/^import\.1\.words$/);
        const allowId = (r.params as { allow_lists: string[] }).allow_lists[0];
        expect(plan.lists.find(l => l.id === allowId)).toMatchObject({ kind: 'keywords', source: 'client_part' });
        expect(plan.listEntries[allowId]).toEqual(['blorpington', 'snarfle']);
    });

    it('regex patterns become a regex rule over an encrypted regex list, matched on the raw text', () => {
        const r = rule(/\.patterns$/);
        const listId = (r.params as { lists: string[] }).lists[0];
        expect(plan.lists.find(l => l.id === listId)).toMatchObject({ kind: 'regex', source: 'client_part' });
        expect(plan.listEntries[listId]).toEqual(['b[l1]orp+\\d{2,}']);
        expect(r.kind).toBe('regex');
        expect(r.params).toMatchObject({ target: 'raw' });
    });

    it('actions: block message + alert = block and flag; the custom message becomes the explanation members see', () => {
        const r = rule(/^import\.1\.words$/);
        expect(r.actions).toEqual([{ type: 'block' }, { type: 'flag' }]);
        expect(r.explanation).toBe('Please keep it friendly here.');
        expect(r.category).toBe('protect');
    });

    it('exempt roles keep their placeholder, plus the roles Discord never applies AutoMod to (Administrator / Manage Server); exempt channels become an exclude scope', () => {
        const r = rule(/^import\.1\.words$/);
        expect(r.exempt_roles).toEqual(['r:2', 'r:3']); // Moderator (exempt in Discord's rule) + Owner (Administrator)
        expect(r.scope).toEqual({ channels: 'exclude', channel_ids: ['c:8'] });
    });

    it('the slur, profanity and sexual-content presets each map to our own curated list (one rule, three encrypted lists); Discord\'s longer lists are said to be longer', () => {
        const r = plan.rules.find(x => x.name === 'Presets')!;
        expect(r.params).toMatchObject({ lists: ['import.profanity', 'import.sexual', IMPORT_SLUR_LIST_ID], leet: true, whole_word: true });
        expect(plan.listEntries[IMPORT_SLUR_LIST_ID]).toEqual([...SLUR_SEED]);
        expect(plan.listEntries['import.profanity']).toEqual([...PROFANITY_SEED]);
        expect(plan.listEntries['import.sexual']).toEqual([...SEXUAL_SEED]);
        expect(r.actions).toEqual([{ type: 'block' }]);
        expect(items(plan)).toMatch(/Discord.s word lists.*far longer than Cipherline.s own short lists/s);
    });

    it('only the presets Discord had on are imported (slurs alone: no profanity list, no note)', () => {
        const p = planModeration(snapshot([{ name: 'S', enabled: true, trigger_type: 4, trigger_metadata: { presets: [3] }, actions: [{ type: 1 }] }]));
        expect(p.rules[0].params).toMatchObject({ lists: [IMPORT_SLUR_LIST_ID] });
        expect(Object.keys(p.listEntries)).toEqual([IMPORT_SLUR_LIST_ID]);
        expect(items(p)).not.toMatch(/word lists/);
    });

    it('the preset rule\'s allow list rides along as an allow list', () => {
        const r = plan.rules.find(x => x.name === 'Presets')!;
        const allowId = (r.params as { allow_lists: string[] }).allow_lists[0];
        expect(plan.listEntries[allowId]).toEqual(['classic']);
    });

    it('mention spam: unique mentions limit, @everyone not counted (as in Discord); switched-off rules come over in try-out mode, never enforcing', () => {
        const r = rule(/\.mentions$/);
        expect(r.kind).toBe('mentions');
        expect(r.params).toMatchObject({ max: 8, count_everyone: false });
        expect(r.mode).toBe('test');
        expect(r.actions).toEqual([{ type: 'block' }, { type: 'flag' }]);
        expect(items(plan)).toMatch(/Mention limit.*switched off in Discord.*try-out mode/s);
    });

    it('mention-raid protection becomes a per-member mention window across messages (2x the limit in a minute), and says what it does not detect', () => {
        const r = rule(/\.mentions$/);
        expect(r.params).toEqual({ max: 8, count_everyone: false, window_secs: 60, window_max: 16 });
        expect(items(plan)).toMatch(/Mention-raid protection.*more than 16 people across messages in a minute.*many accounts together are not detected/s);
    });

    it('Discord\'s ML spam detector becomes the repeated-message filter, and says it is only an approximation', () => {
        const r = rule(/\.spam$/);
        expect(r).toMatchObject({ kind: 'duplicate', params: { count: 3, window_secs: 60, min_chars: 4 } });
        expect(items(plan)).toMatch(/spam detection.*machine-learning/s);
    });

    it('an unknown trigger type is said, not guessed at', () => {
        expect(items(plan)).toMatch(/Future thing.*type 9/s);
    });

    it('a timeout action cannot be done by a filter (no verifier yet): said; the message is still blocked and flagged, and the moderators\' DEFAULT timeout becomes Discord\'s length', () => {
        expect(items(plan)).toMatch(/timing the member out for 10 minutes.*do not time a member out by themselves.*still blocked and flagged.*default timeout was set to 10 minutes/s);
        expect(JSON.stringify(plan.rules)).not.toContain('"timeout"');
        expect(plan.defaultTimeoutSecs).toBe(600);
        expect(bindModerationPlan(plan, {}).defaultTimeoutSecs).toBe(600);
    });

    it('with several timeouts the longest is the default; none means no default is touched', () => {
        const mk = (secs: number) => ({ name: `T${secs}`, enabled: true, trigger_type: 1, trigger_metadata: { keyword_filter: [`w${secs}`] }, actions: [{ type: 1 }, { type: 3, metadata: { duration_seconds: secs } }] });
        expect(planModeration(snapshot([mk(60), mk(3600)])).defaultTimeoutSecs).toBe(3600);
        expect(planModeration(snapshot([{ name: 'N', enabled: true, trigger_type: 1, trigger_metadata: { keyword_filter: ['x1'] }, actions: [{ type: 1 }] }])).defaultTimeoutSecs).toBeUndefined();
    });

    it('words Cipherline cannot match are counted, not dropped silently', () => {
        expect(items(plan)).toMatch(/2 words in .Friendly chat.*\* inside the word/s);
    });

    it('what is shown to the user (and kept in the report) never contains a word, pattern or exception from the lists', () => {
        const shown = items(plan) + JSON.stringify(plan.carried) + JSON.stringify(plan.carriedFilters);
        for (const secret of ['blorp', 'snarf', 'ball*', 'two words', 'bad*mid', 'blorpington', 'snarfle', 'classic', '\\d{2,}']) {
            expect(shown.toLowerCase().includes(secret.toLowerCase()), secret).toBe(false);
        }
    });

    it('exempt roles that did not come over (a bot role) are counted', () => {
        expect(items(plan)).toMatch(/1 exemption in .Mention limit/);
    });

    it('every rule is a protect-category rule with a stable, import-prefixed id, and ids are unique', () => {
        expect(plan.rules.length).toBeGreaterThan(0);
        const ids = plan.rules.map(r => r.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const r of plan.rules) { expect(r.id.startsWith('import.')).toBe(true); expect(r.category).toBe('protect'); }
        for (const l of plan.lists) expect(l.id.startsWith('import.')).toBe(true);
    });

    it('stays inside the engine\'s limits so the signed set is accepted', () => {
        expect(plan.rules.length).toBeLessThanOrEqual(RULES_LIMITS.maxRules - 12);
        expect(plan.lists.length).toBeLessThanOrEqual(RULES_LIMITS.maxLists - 3);
        for (const e of Object.values(plan.listEntries)) expect(e.length).toBeLessThanOrEqual(RULES_LIMITS.maxListEntries);
    });
});

describe('planModeration: member-profile (name) rules become name filters', () => {
    const plan = planModeration(snapshot(mockAutomodRules().filter(r => (r as { name?: string }).name === 'Bad names')));
    const rule = plan.rules[0];

    it('one flag-only rule that applies to NAMES, not messages (`applies: [profile]` is run on no message path), over an encrypted list', () => {
        expect(plan.rules).toHaveLength(1);
        expect(rule).toMatchObject({ kind: 'keywords', applies: ['profile'], actions: [{ type: 'flag' }], category: 'protect' });
        expect(rule.explanation).toBeUndefined();
        expect(rule.scope).toBeUndefined();
        const listId = (rule.params as { lists: string[] }).lists[0];
        expect(plan.lists.find(l => l.id === listId)).toMatchObject({ source: 'client_part' });
        expect(plan.listEntries[listId]).toEqual(['blorp']);
    });

    it('says how it works and what it cannot do (flags only, on a moderator\'s device, not automatic)', () => {
        expect(items(plan)).toMatch(/Bad names.*member names.*moderator.s device.*not automatic when someone joins.*Cipherline cannot refuse a name/s);
        expect(items(plan)).toMatch(/Block member interaction.*no equivalent/s);
    });
});

describe('planModeration: guild-level settings', () => {
    const plan = planModeration(snapshot(mockAutomodRules()));

    it('explicit content filter -> every member\'s app blurs explicit images (media.explicit_blur), and says it blurs rather than deletes', () => {
        expect(plan.media).toEqual({ explicit_blur: 'required' });
        expect(items(plan)).toMatch(/Explicit image filter.*never scans images on a server.*blurs explicit images itself/s);
    });

    it('explicit filter off -> no media field', () => {
        expect(planModeration(snapshot([], { explicit_content_filter: 0 })).media).toBeUndefined();
    });

    it('verification: very high (phone) -> the strict join checks; high -> default checks plus a note; low/medium -> covered by the default', () => {
        expect(plan.safetySettings).toMatchObject({ join: { min_account_age_hours: 168, require_verified_email: true, pow_difficulty: 14, approval: 'failing_gate' } });
        expect(items(plan)).toMatch(/Verified phone number.*no phone verification/s);
        const high = planModeration(snapshot([], { verification_level: 3, features: [] }));
        expect(high.safetySettings).toBeUndefined();
        expect(items(high)).toMatch(/member for 10 minutes/);
        const low = planModeration(snapshot([], { verification_level: 1, features: [] }));
        expect(low.carried.join(' ')).toMatch(/low verification is covered/);
        const none = planModeration(snapshot([], { verification_level: 0, features: [] }));
        expect(none.safetySettings).toBeUndefined();
        expect(none.notMapped.some(n => /erification/.test(n.item))).toBe(false);
    });

    it('raid alerts off in Discord -> raid detection off; invites paused is NOT imported (a temporary raid response that would block moving people in), and says so', () => {
        expect(plan.safetySettings).toMatchObject({ raid: { mode: 'off' } });
        expect(plan.safetySettings).not.toHaveProperty('invites');
        expect(items(plan)).toMatch(/Invites paused.*stay open/s);
    });

    it('moderator 2FA has no equivalent yet: said, with what to do', () => {
        expect(items(plan)).toMatch(/Two-factor sign-in for moderators.*cannot require that yet/s);
    });

    it('membership screening: said (the rules text is unreadable), with the exact switch to flip', () => {
        expect(items(plan)).toMatch(/Membership screening.*Members must accept the rules/s);
    });

    it('the alerts channel becomes the mod log when it is private, and the other alert routing is explained', () => {
        expect(plan.modLogChannelRef).toBe('c:4');
        expect(items(plan)).toMatch(/Alert channels.*Moderator inbox.*#mod-chat was set as the mod log/s);
    });

    it('a PUBLIC alerts channel is never made the mod log (it would show moderator actions to everyone)', () => {
        const pub = planModeration(snapshot(mockAutomodRules(), { safety_alerts_channel_id: '800000000000000018' }));
        expect(pub.modLogChannelRef).toBeUndefined();
        expect(items(pub)).toMatch(/can be seen by every member.*not made the mod log/s);
    });

    it('nothing at all on a guild with no moderation setup and AutoMod read as empty', () => {
        const calm = planModeration(snapshot([], { verification_level: 0, explicit_content_filter: 0, mfa_level: 0, features: [], safety_alerts_channel_id: null }));
        expect(calm).toMatchObject({ rules: [], lists: [], notMapped: [], carried: [], carriedFilters: [] });
        expect(calm.media).toBeUndefined();
        expect(calm.safetySettings).toBeUndefined();
        expect(calm.modLogChannelRef).toBeUndefined();
    });
});

describe('planModeration: what the bot could not read', () => {
    it('AutoMod forbidden / failed: no filters invented; the guild-level settings still come over', () => {
        const plan = planModeration(snapshot('forbidden'));
        expect(plan.rules).toEqual([]);
        expect(plan.media).toEqual({ explicit_blur: 'required' });
    });
    it('an older main process (no moderation facts at all) plans nothing', () => {
        const old = { guild: { id: '1', name: 'x', description: null, hasIcon: false, hasBanner: false }, body: {}, emojis: [], counts: { roles: 0, categories: 0, channels: 0, emojis: 0 }, notMapped: [] } as GuildSnapshot;
        expect(planModeration(old)).toMatchObject({ rules: [], lists: [], notMapped: [] });
    });
});

describe('planModeration: limits are respected and reported, never exceeded', () => {
    const kw = (i: number, extra: Record<string, unknown> = {}) => ({
        name: `Rule ${i}`, enabled: true, trigger_type: 1, event_type: 1, trigger_metadata: { keyword_filter: [`word${i}`], ...extra }, actions: [{ type: 1 }],
    });
    it('regexes: only 20 in total reach the engine; patterns over 256 characters are said', () => {
        const rules = [
            { name: 'R1', enabled: true, trigger_type: 1, trigger_metadata: { regex_patterns: Array.from({ length: 12 }, (_, i) => `a${i}`) }, actions: [{ type: 1 }] },
            { name: 'R2', enabled: true, trigger_type: 1, trigger_metadata: { regex_patterns: [...Array.from({ length: 12 }, (_, i) => `b${i}`), 'c'.repeat(260)] }, actions: [{ type: 1 }] },
        ];
        const plan = planModeration(snapshot(rules));
        const total = Object.entries(plan.listEntries).filter(([id]) => id.startsWith('import.rx.')).reduce((n, [, e]) => n + e.length, 0);
        expect(total).toBe(RULES_LIMITS.maxRegexes);
        expect(items(plan)).toMatch(/4 patterns in .R2.*Over the 20 patterns/s);
        expect(items(plan)).toMatch(/1 pattern in .R2.*Longer than the 256/s);
    });
    it('more word rules than lists fit: allow lists are merged into one shared list and the merge is said', () => {
        const rules = Array.from({ length: 6 }, (_, i) => kw(i, { allow_list: [`ok${i}`] }));
        const plan = planModeration(snapshot(rules));
        expect(plan.lists.length).toBeLessThanOrEqual(RULES_LIMITS.maxLists - 3);
        expect(plan.listEntries['import.allow'].sort()).toEqual(['ok0', 'ok1', 'ok2', 'ok3', 'ok4', 'ok5']);
        expect(items(plan)).toMatch(/merged into one list/);
        for (const r of plan.rules) expect((r.params as { allow_lists: string[] }).allow_lists).toEqual(['import.allow']);
    });
    it('more filters than a server can hold: the rest are said, by name', () => {
        const rules = Array.from({ length: 45 }, (_, i) => ({ name: `Mentions ${i}`, enabled: true, trigger_type: 5, trigger_metadata: { mention_total_limit: 5 }, actions: [{ type: 1 }] }));
        const plan = planModeration(snapshot(rules));
        expect(plan.rules.length).toBe(RULES_LIMITS.maxRules - 12);
        expect(items(plan)).toMatch(/Mentions 44.*Over the number of filters/s);
    });
    it('a mention rule with no limit, and an empty keyword rule, say there was nothing to copy', () => {
        const plan = planModeration(snapshot([
            { name: 'NoLimit', enabled: true, trigger_type: 5, trigger_metadata: {}, actions: [{ type: 1 }] },
            { name: 'Empty', enabled: true, trigger_type: 1, trigger_metadata: { keyword_filter: [] }, actions: [{ type: 1 }] },
        ]));
        expect(items(plan)).toMatch(/NoLimit.*no mention limit/s);
        expect(items(plan)).toMatch(/Empty.*no words or patterns/s);
    });
    it('an alert-only rule (no block) flags instead of blocking; a rule whose only action is a timeout alerts the moderators', () => {
        const plan = planModeration(snapshot([
            { name: 'AlertOnly', enabled: true, trigger_type: 1, trigger_metadata: { keyword_filter: ['a1'] }, actions: [{ type: 2, metadata: { channel_id: '800000000000000014' } }] },
            { name: 'TimeoutOnly', enabled: true, trigger_type: 1, trigger_metadata: { keyword_filter: ['b1'] }, actions: [{ type: 3, metadata: { duration_seconds: 3600 } }] },
        ]));
        expect(plan.rules.map(r => r.actions)).toEqual([[{ type: 'flag' }], [{ type: 'flag' }]]);
        expect(items(plan)).toMatch(/1 hour.*Moderators are alerted instead/s);
    });
});

describe('bindModerationPlan: placeholders become the new server\'s ids', () => {
    const plan = planModeration(snapshot(mockAutomodRules()));
    const R = { 'r:2': 'role-mod', 'r:3': 'role-owner' };
    const C = { 'c:8': 'chan-general', 'c:4': 'chan-modchat' };

    it('swaps in real ids and the mod log channel', () => {
        const b = bindModerationPlan(plan, { roleRefs: R, channelRefs: C });
        const r = b.rules.find(x => x.id === 'import.1.words')!;
        expect(r.exempt_roles).toEqual(['role-mod', 'role-owner']);
        expect(r.scope).toEqual({ channels: 'exclude', channel_ids: ['chan-general'] });
        expect(b.modLogChannelId).toBe('chan-modchat');
        expect(JSON.stringify(b.rules)).not.toMatch(/"[rc]:\d+"/);
        expect(b.notes).toEqual([]);
    });

    it('a role or channel that was not created is dropped and said: never a placeholder sent to the server', () => {
        const b = bindModerationPlan(plan, { roleRefs: { 'r:3': 'role-owner' }, channelRefs: {} });
        const r = b.rules.find(x => x.id === 'import.1.words')!;
        expect(r.exempt_roles).toEqual(['role-owner']);
        expect(r.scope).toBeUndefined();
        expect(b.modLogChannelId).toBeUndefined();
        expect(b.notes.map(n => n.item).join(' ')).toMatch(/role exemption/);
        expect(b.notes.map(n => n.item).join(' ')).toMatch(/channel exemption/);
        expect(JSON.stringify(b.rules)).not.toMatch(/"[rc]:\d+"/);
    });
});
