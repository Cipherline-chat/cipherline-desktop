import { describe, it, expect } from 'vitest';
import { DiscordClient, type FetchLike } from './discord-client';
import { buildAutomod, buildModeration, fetchAutomodRules } from './automod';
import { buildSnapshot, fetchGuildSnapshot } from './snapshot';
import { MOCK_GUILD_ID, mockBans, mockChannels, mockGuild, mockMembers } from './__fixtures__/mock-guild';
import { mockAutomodRules, mockModerationGuildFields } from './__fixtures__/mock-automod';

const TOKEN = ['MTIzNDU2Nzg5MDEyMzQ1Njc4', 'GabcDE', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('.');
const sf = (n: number) => String(800000000000000000n + BigInt(n));

// Snapshot numbers for the mock guild: channels run in snowflake order from 0 (sf(10) = 0 ... sf(18) = 8); roles from 1 (Farmhand 1, Moderator 2, Owner 3).
const ROLE = { farmhand: 1, moderator: 2, owner: 3 };
const CHAN = { rules: 1, modChat: 4, general: 8 };

const snap = (automod: unknown, guildOver: Record<string, unknown> = {}) =>
    buildSnapshot({ ...mockGuild(), ...guildOver } as never, mockChannels() as never, { members: mockMembers() as never, bans: mockBans() as never, automod: automod as never }).snapshot;

describe('buildAutomod: Discord AutoMod rules -> sanitised facts with snapshot numbers', () => {
    const s = snap(mockAutomodRules(), mockModerationGuildFields());
    const am = s.automod!;
    const byName = (n: string) => am.rules.find(r => r.name === n)!;

    it('reads the rules the bot may see; a non-object is counted, not carried', () => {
        expect(am.status).toBe('read');
        expect(am.rules.map(r => r.name)).toEqual(['Friendly chat', 'Presets', 'Mention limit', 'Spam', 'Bad names', 'Future thing']);
        expect(am.unreadable).toBe(1);
        expect(s.notMapped.some(n => /1 AutoMod rule/.test(n.item))).toBe(true);
    });

    it('keyword rule: words, patterns, allow list, custom message, alert channel, timeout, exemptions by snapshot number', () => {
        const r = byName('Friendly chat');
        expect(r).toMatchObject({ trigger: 'keyword', enabled: true, onProfile: false, block: true, blockMessage: 'Please keep it friendly here.', alert: true, alertChannel: CHAN.modChat, timeoutSecs: 600 });
        expect(r.keywords).toEqual(['blorp', '*snarf*', 'ball*', 'two words', 'bad*mid', '*']);
        expect(r.regex).toEqual(['b[l1]orp+\\d{2,}']);
        expect(r.allow).toEqual(['blorpington', 'snarfle']);
        expect(r.exemptRoles).toEqual([ROLE.moderator]);
        expect(r.exemptChannels).toEqual([CHAN.general]);
        expect(r.exemptDropped).toBe(0);
    });

    it('presets map to names; mention limit and raid protection are kept; a bot-role exemption is counted as dropped', () => {
        expect(byName('Presets')).toMatchObject({ trigger: 'preset', presets: ['profanity', 'sexual_content', 'slurs'], allow: ['classic'] });
        const m = byName('Mention limit');
        expect(m).toMatchObject({ trigger: 'mentions', enabled: false, mentionLimit: 8, mentionRaid: true, exemptRoles: [], exemptDropped: 1 });
    });

    it('spam, member-profile and unknown triggers are named; the profile rule is flagged as not about messages', () => {
        expect(byName('Spam').trigger).toBe('spam');
        expect(byName('Bad names')).toMatchObject({ trigger: 'profile', onProfile: true, blockInteraction: true, block: false });
        expect(byName('Future thing')).toMatchObject({ trigger: 'other', otherType: 9 });
    });

    it('no Discord id (a 15+ digit number) leaves main inside the AutoMod facts', () => {
        expect(JSON.stringify(am)).not.toMatch(/\d{15,}/);
    });

    it('limits and hygiene: duplicates folded, over-long entries cut and counted, mention limit capped at 50', () => {
        const long = 'x'.repeat(101);
        const out = buildAutomod([{
            name: ' r ', enabled: true, trigger_type: 1, event_type: 1,
            trigger_metadata: { keyword_filter: ['Dup', 'dup', ' spaced ', long, 5, ''], regex_patterns: ['y'.repeat(301), 'ok'], allow_list: [] },
            actions: [{ type: 1, metadata: { custom_message: 'm'.repeat(400) } }],
        }, { name: 'M', enabled: true, trigger_type: 5, trigger_metadata: { mention_total_limit: 9999 }, actions: [{ type: 1 }] }] as never,
        { roleNums: new Map(), channelNums: new Map() });
        const r = out.rules[0];
        expect(r.name).toBe('r');
        expect(r.keywords).toEqual(['Dup', 'spaced']);
        expect(r.regex).toEqual(['ok']);
        expect(r.entriesCut).toBe(2);
        expect(r.blockMessage).toHaveLength(150);
        expect(out.rules[1].mentionLimit).toBe(50);
    });

    it('a timeout is capped at Discord\'s own 4 weeks; an alert channel that did not come over is flagged', () => {
        const out = buildAutomod([{ name: 'T', enabled: true, trigger_type: 1, trigger_metadata: { keyword_filter: ['a'] },
            actions: [{ type: 3, metadata: { duration_seconds: 99_999_999 } }, { type: 2, metadata: { channel_id: sf(999) } }] }] as never,
        { roleNums: new Map(), channelNums: new Map() });
        expect(out.rules[0].timeoutSecs).toBe(28 * 86_400);
        expect(out.rules[0]).toMatchObject({ alert: true, alertChannelLost: true });
        expect(out.rules[0].alertChannel).toBeUndefined();
    });
});

describe('buildModeration: guild-level facts', () => {
    it('reads verification, explicit filter, 2FA, the feature flags, and renumbers the alerts channel', () => {
        const s = snap([], mockModerationGuildFields());
        expect(s.moderation).toEqual({
            verificationLevel: 4, explicitContentFilter: 2, mfaLevel: 1, invitesDisabled: true, raidAlertsDisabled: true, membershipScreening: true,
            safetyAlertsChannel: CHAN.modChat, rulesChannel: CHAN.rules,
        });
    });
    it('absent fields read as off, and out-of-range numbers are clamped', () => {
        expect(buildModeration({ verification_level: 99, mfa_level: -3 }, new Map())).toMatchObject({ verificationLevel: 4, mfaLevel: 0, explicitContentFilter: 0, invitesDisabled: false });
    });
});

describe('the stale "AutoMod is not copied" line is gone; what could not be READ is said with how to fix it', () => {
    it('read ok: no blanket "never scans messages" line', () => {
        const s = snap(mockAutomodRules());
        expect(s.notMapped.some(n => /never scans/.test(n.reason))).toBe(false);
    });
    it('forbidden: says to give the bot Manage Server, and the import goes on', () => {
        const s = snap('forbidden');
        expect(s.automod).toEqual({ status: 'forbidden', rules: [], unreadable: 0 });
        const n = s.notMapped.find(x => x.item === 'AutoMod rules')!;
        expect(n.reason).toMatch(/Manage Server/);
    });
    it('failed (Discord did not answer): says so', () => {
        const s = snap(null);
        expect(s.automod?.status).toBe('failed');
        expect(s.notMapped.some(x => x.item === 'AutoMod rules' && /did not answer/.test(x.reason))).toBe(true);
    });
    it('an older call that passes no automod: nothing is claimed either way', () => {
        const s = buildSnapshot(mockGuild() as never, mockChannels() as never).snapshot;
        expect(s.automod).toBeUndefined();
        expect(s.notMapped.some(x => x.item === 'AutoMod rules')).toBe(false);
    });
});

describe('fetchAutomodRules / fetchGuildSnapshot', () => {
    const res = (status: number, body: unknown) => ({ status, headers: { get: () => null }, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
    const routed = (map: Record<string, unknown>, automod: { status: number; body: unknown }, log: string[] = []): FetchLike => async (url, init) => {
        log.push(`${init.method ?? 'GET'} ${url.replace('https://discord.com/api/v10', '')}`);
        const path = url.replace('https://discord.com/api/v10', '');
        if (path.endsWith('/auto-moderation/rules')) return res(automod.status, automod.body) as never;
        return (path in map ? res(200, map[path]) : res(404, { message: 'x', code: 0 })) as never;
    };
    const base = {
        [`/guilds/${MOCK_GUILD_ID}`]: mockGuild(), [`/guilds/${MOCK_GUILD_ID}/channels`]: mockChannels(),
        [`/guilds/${MOCK_GUILD_ID}/members?limit=1000&after=0`]: mockMembers(), [`/guilds/${MOCK_GUILD_ID}/bans?limit=1000&after=0`]: mockBans(),
    };

    it('asks for the rules with GET only, bot-authorised, and carries them into the snapshot', async () => {
        const log: string[] = [];
        const client = new DiscordClient({ token: TOKEN, sleep: async () => undefined, fetchFn: routed(base, { status: 200, body: mockAutomodRules() }, log) });
        const { snapshot } = await fetchGuildSnapshot(client, MOCK_GUILD_ID);
        expect(log).toContain(`GET /guilds/${MOCK_GUILD_ID}/auto-moderation/rules`);
        expect(log.every(l => l.startsWith('GET '))).toBe(true);
        expect(snapshot.automod?.rules).toHaveLength(6);
    });

    it('403 (the bot lacks Manage Server): the rest of the import still comes, AutoMod is reported', async () => {
        const client = new DiscordClient({ token: TOKEN, sleep: async () => undefined, fetchFn: routed(base, { status: 403, body: { message: 'Missing Permissions', code: 50013 } }) });
        const { snapshot } = await fetchGuildSnapshot(client, MOCK_GUILD_ID);
        expect(snapshot.counts.channels).toBe(7);
        expect(snapshot.counts.members).toBe(4);
        expect(snapshot.automod?.status).toBe('forbidden');
        expect(snapshot.notMapped.some(n => n.item === 'AutoMod rules' && /Manage Server/.test(n.reason))).toBe(true);
    });

    it('a non-list answer or a Discord outage is "failed", never fatal', async () => {
        const c1 = new DiscordClient({ token: TOKEN, sleep: async () => undefined, fetchFn: routed(base, { status: 200, body: { nope: true } }) });
        expect(await fetchAutomodRules(c1, MOCK_GUILD_ID)).toBeNull();
        const c2 = new DiscordClient({ token: TOKEN, sleep: async () => undefined, maxRetries: 0, fetchFn: routed(base, { status: 500, body: {} }) });
        expect(await fetchAutomodRules(c2, MOCK_GUILD_ID)).toBeNull();
    });

    it('a dead token is not swallowed (it would be the same answer for every route)', async () => {
        const client = new DiscordClient({ token: TOKEN, sleep: async () => undefined, fetchFn: routed(base, { status: 401, body: { message: '401: Unauthorized', code: 0 } }) });
        await expect(fetchAutomodRules(client, MOCK_GUILD_ID)).rejects.toMatchObject({ kind: 'invalid_token' });
    });
});
