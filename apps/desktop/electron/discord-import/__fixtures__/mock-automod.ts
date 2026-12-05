/**
 * MOCK Discord AutoMod rules (GET /guilds/:id/auto-moderation/rules), hand-built in the shape of Discord's documented responses. Nothing
 * here came from a real server; the "bad words" are made-up placeholders (blorp, snarf, ...), never real list entries.
 * Ids line up with mock-guild.ts (`sf(n)` = 800000000000000000 + n).
 */
const sf = (n: number) => String(800000000000000000n + BigInt(n));

/** trigger_type: 1 KEYWORD, 3 SPAM, 4 KEYWORD_PRESET, 5 MENTION_SPAM, 6 MEMBER_PROFILE. action type: 1 BLOCK_MESSAGE, 2 SEND_ALERT_MESSAGE, 3 TIMEOUT, 4 BLOCK_MEMBER_INTERACTION. */
export const mockAutomodRules = () => [
    // A word rule with wildcards, a regex, an allow list, a custom message, an alert in #mod-chat, a timeout, exempt role + channel.
    {
        id: sf(900001), guild_id: sf(0), name: 'Friendly chat', creator_id: sf(900), event_type: 1, trigger_type: 1, enabled: true,
        trigger_metadata: { keyword_filter: ['blorp', '*snarf*', 'ball*', 'two words', 'bad*mid', '*'], regex_patterns: ['b[l1]orp+\\d{2,}'], allow_list: ['blorpington', 'snarfle'], presets: [] },
        actions: [
            { type: 1, metadata: { custom_message: 'Please keep it friendly here.' } },
            { type: 2, metadata: { channel_id: sf(14) } },
            { type: 3, metadata: { duration_seconds: 600 } },
        ],
        exempt_roles: [sf(3)], exempt_channels: [sf(18)],
    },
    // The slur preset plus profanity: only slurs can map.
    {
        id: sf(900002), guild_id: sf(0), name: 'Presets', creator_id: sf(900), event_type: 1, trigger_type: 4, enabled: true,
        trigger_metadata: { presets: [1, 2, 3], allow_list: ['classic'] },
        actions: [{ type: 1 }],
        exempt_roles: [], exempt_channels: [],
    },
    // Mention spam with raid protection, switched OFF in Discord.
    {
        id: sf(900003), guild_id: sf(0), name: 'Mention limit', creator_id: sf(900), event_type: 1, trigger_type: 5, enabled: false,
        trigger_metadata: { mention_total_limit: 8, mention_raid_protection_enabled: true },
        actions: [{ type: 1 }, { type: 2, metadata: { channel_id: sf(14) } }],
        exempt_roles: [sf(5)], exempt_channels: [], // sf(5) is the bot role: not in the snapshot
    },
    // Discord's ML spam detector.
    {
        id: sf(900004), guild_id: sf(0), name: 'Spam', creator_id: sf(900), event_type: 1, trigger_type: 3, enabled: true,
        trigger_metadata: {}, actions: [{ type: 1 }], exempt_roles: [], exempt_channels: [],
    },
    // Member profile: names and bios (event 2).
    {
        id: sf(900005), guild_id: sf(0), name: 'Bad names', creator_id: sf(900), event_type: 2, trigger_type: 6, enabled: true,
        trigger_metadata: { keyword_filter: ['blorp'], regex_patterns: [] },
        actions: [{ type: 4 }], exempt_roles: [], exempt_channels: [],
    },
    // A trigger type this version does not know.
    {
        id: sf(900006), guild_id: sf(0), name: 'Future thing', creator_id: sf(900), event_type: 1, trigger_type: 9, enabled: true,
        trigger_metadata: {}, actions: [{ type: 1 }], exempt_roles: [], exempt_channels: [],
    },
    'not an object',
];

/** Guild fields the moderation read uses (merge into mockGuild()). */
export const mockModerationGuildFields = () => ({
    verification_level: 4, explicit_content_filter: 2, mfa_level: 1,
    features: ['COMMUNITY', 'WELCOME_SCREEN_ENABLED', 'INVITES_DISABLED', 'RAID_ALERTS_DISABLED', 'MEMBER_VERIFICATION_GATE_ENABLED'],
    safety_alerts_channel_id: sf(14),
});
