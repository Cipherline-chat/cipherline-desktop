/* eslint-disable -- harness, not shipped */
/**
 * Bot platform T8 UI harness: the REAL apps components (AppMessageRow, AppChannelTail, the `/` palette + command form,
 * AppModal, Server settings → Apps) driven by the REAL apps store (utils/apps/appsClient). Only the REST module and the
 * Electron bridge are fakes. The page is shaped like Dashboard: rail + channel list + chat + member list, so at
 * 1000x720 the chat column is as narrow as it gets in the app.
 *   ?scene=chat|palette|modal|settings|eph|formsel   ?theme=dark|light   (eph / formsel: contract 9.5.d menus)   ?broken=1 (a deliberately too-wide embed, for the overflow check)
 *   ?scene=chat|palette|modal|settings|cmdperms   ?theme=dark|light   ?broken=1 (a deliberately too-wide embed, for the overflow check)
 *   ?broken=cperm (a deliberately too-wide Command permissions row)   ?saveFail=1 (every command-permissions save is refused)
 *   reactions scene: ?scene=reactions (contract 9.5.b), also ?scene=posts
 *   ?scene=chat|palette|modal|settings|profile   ?theme=dark|light   ?nopics=1 (no bot pictures: letter tiles)   ?broken=1 (a deliberately too-wide embed, for the overflow check)
 *   status line + bio (contract 9.5.f): ?scene=members (member list with bot rows) | botdm (a bot DM header)
 *   ?broken=status (a deliberately too-wide bot status line, for the overflow check)
 *   ?scene=chat|palette|modal|settings|dm|dmblocked   ?theme=dark|light   ?broken=1 (a deliberately too-wide embed, for the overflow check)
 */
import { createRoot } from 'react-dom/client';
import React, { useState } from 'react';
import axios from 'axios';
import { setBotImageLoader } from '../src/utils/apps/useBotImage';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/modstate.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { Bots } from '@cipherline/shared';
import * as client from '../src/utils/apps/appsClient';
import { appRowMessage } from '../src/utils/apps/appRowMessages';
import { AppMessageRow, AppChannelTail } from '../src/components/apps/AppMessageRow';
import { AppModal } from '../src/components/apps/AppModal';
import { useCommandComposer } from '../src/components/apps/CommandComposer';
import { ServerAppsTab } from '../src/components/apps/ServerAppsTab';
import { useAppsVersion } from '../src/components/apps/useApps';
import { publishPickerDirectory } from '../src/utils/apps/pickerDirectory';
// ── bot reactions (claude/bot-parity-reactions, contract 9.5.b): scene=reactions ──
import { ReactionPill } from '../src/components/ChatPane';
import { ReactorsTooltip, type ReactorsTip } from '../src/components/ReactorsTooltip';
import { botReactionsFor, botReactorName, mergeBotReactions, subscribeBotReactions, botReactionsVersion } from '../src/utils/apps/botReactions';
import { encryptAppImage } from '../src/utils/apps/appImageCore';
// ── bot status line + bio (claude/bot-parity-status, contract 9.5.f): scene=members | botdm ──
import { useServerBots } from '../src/components/apps/useApps';
import { AppAvatar, AppTag, BotIdentityHeader, BotStatusLine } from '../src/components/apps/AppIdentity';
import { AppProfilePopover } from '../src/components/apps/AppProfilePopover';
import type { ServerBot } from '../src/utils/apps/serverBots';
import { appIconSource } from '../src/components/apps/useAppImage';
import { AppDmList } from '../src/components/apps/AppDmList';
import { AppDmPane } from '../src/components/apps/AppDmPane';
import { openAppDm, sendAppDm, setActiveAppDm, refreshAppDms } from '../src/utils/apps/appDms';

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'chat';
applyTheme(THEMES[q.get('theme') === 'light' ? 'light' : 'dark']);
document.body.style.background = 'var(--cl-abyss, #070B14)';
document.body.style.margin = '0';
if (q.get('broken') === 'cperm') {
    const st = document.createElement('style');
    st.textContent = '.cperm-row-name{min-width:1400px!important;overflow:visible!important;white-space:nowrap!important}';
    document.head.appendChild(st);
}
if (q.get('broken') === 'status') {
    const st = document.createElement('style');
    st.textContent = '.app-member-status{width:900px!important;max-width:none!important;overflow:visible!important}';
    document.head.appendChild(st);
}
if (q.get('broken') === '1') {
    const st = document.createElement('style');
    st.textContent = '.app-embed{width:900px!important;max-width:none!important;min-width:900px!important}';
    document.head.appendChild(st);
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVER = U(1), CH = U(2), TICKET = U(10), POLL = U(11), ME = U(7);
// scene=obots: the seven official bots (Polls ... Tags), drawn from the REAL bodies the live run captured
// (harness/official-bots-fixture.json, written by official-bots/e2e/harness-fixture.e2e.test.ts). ?bot=<id>&view=post|settings|private|modal|palette|form
import obotsFixture from './official-bots-fixture.json';
const OBOT = q.get('bot') ?? 'polls';
const OVIEW = q.get('view') ?? 'post';
const OB_BOTS = (obotsFixture as any).bots as { id: string; name: string; summary: string; commands: any[] }[];
const OB_BODIES = (obotsFixture as any).bodies as Record<string, any>;
const obIndex = Math.max(0, OB_BOTS.findIndex((b) => b.id === OBOT));
const obApp = (id: string) => { const i = OB_BOTS.findIndex((b) => b.id === id); return { id: U(300 + i), name: OB_BOTS[i]?.name ?? id, avatar: null, verified: true, bot_user_id: U(320 + i) }; };
// Which captured bodies each view shows for each bot (what the live run produced; a bot with none says so).
const OB_CHANNEL: Record<string, string> = { polls: 'polls', giveaways: 'giveaways', suggestions: 'suggestions', reminders: 'reminders', birthdays: 'birthdays', tickets: 'tickets', tags: 'tags' };
const OB_VIEWS: Record<string, Record<string, string[]>> = {
    polls: { post: ['polls.post', 'polls.closed'], private: ['polls.private'] },
    giveaways: { post: ['giveaways.post', 'giveaways.winners'], settings: ['giveaways.settings'], private: ['giveaways.private'] },
    suggestions: { post: ['suggestions.post', 'suggestions.approved'], settings: ['suggestions.settings'], modal: ['suggestions.form'], private: ['suggestions.private'] },
    reminders: { post: ['reminders.delivered'], settings: ['reminders.timezone'], private: ['reminders.list'] },
    birthdays: { post: ['birthdays.post'], settings: ['birthdays.settings'], modal: ['birthdays.form'], private: ['birthdays.next'] },
    tickets: { post: ['tickets.panel', 'tickets.header'], settings: ['tickets.settings'], modal: ['tickets.form'], private: ['tickets.opened'] },
    tags: { post: ['tags.post'], settings: ['tags.settings'], modal: ['tags.form'], private: ['tags.private'] },
};
const obKeys = (): string[] => (OB_VIEWS[OBOT]?.[OVIEW] ?? []).filter((k) => OB_BODIES[k]);
const T = Bots.ApplicationCommandOptionType;

(window as any).__appsHarness = {
    access: { enabled: true, use: true, dm: true, install: true, develop: false, webhook: false },
    palette: { applications: [
        { id: TICKET, name: 'Ticketbot', avatar: null, verified: true, bot_user_id: U(20), commands: [
            { id: U(30), name: 'ticket', description: 'Support tickets', type: 1, options: [
                { type: T.SubCommand, name: 'open', description: 'Open a support ticket for the moderators', options: [
                    { type: T.String, name: 'topic', description: 'What it is about', required: true, max_length: 100 },
                    { type: T.String, name: 'priority', description: 'How urgent', choices: [{ name: 'Low', value: 'low' }, { name: 'Normal', value: 'normal' }, { name: 'Urgent', value: 'urgent' }] },
                    { type: T.User, name: 'about', description: 'A member this is about' },
                    { type: T.Boolean, name: 'private', description: 'Only moderators can read it' },
                ] },
                { type: T.SubCommand, name: 'close', description: 'Close your open ticket' },
            ] },
            { id: U(31), name: 'help', description: 'What Ticketbot can do', type: 1 },
        ] },
        { id: POLL, name: 'Quick Polls with a rather long application name', avatar: null, verified: false, bot_user_id: U(21), commands: [
            { id: U(32), name: 'poll', description: 'Start a poll in this channel with up to five answers and an optional end time', type: 1, options: [
                { type: T.String, name: 'question', description: 'The question', required: true },
            ] },
        ] },
    ] },
    dm: {
        blocked: scene === 'dmblocked',
        ids: { [TICKET]: U(200), [POLL]: U(201) },
        profiles: {
            [TICKET]: { name: 'Ticketbot', verified: true, bot: { id: U(20) } },
            [POLL]: { name: 'Quick Polls with a rather long application name', verified: false, bot: { id: U(21) } },
        },
        messages: {
            [U(200)]: [
                { id: U(210), direction: 'to_user', sender_device_id: U(99), envelope_b64: 'B1', created_at: '2026-12-11T09:50:00Z' },
                { id: U(211), direction: 'to_app', sender_device_id: U(9), envelope_b64: 'M1', created_at: '2026-12-11T09:52:00Z' },
                { id: U(212), direction: 'to_user', sender_device_id: U(99), envelope_b64: 'B2', created_at: '2026-12-11T09:53:00Z' },
                { id: U(213), direction: 'to_user', sender_device_id: U(99), envelope_b64: 'BAD', created_at: '2026-12-11T09:54:00Z' },
            ],
            [U(201)]: [{ id: U(220), direction: 'to_user', sender_device_id: U(99), envelope_b64: 'P1', created_at: '2026-12-11T08:00:00Z' }],
        },
    },
    installed: [
        { application_id: TICKET, bot_user_id: U(20), name: 'Ticketbot', verified: true, installed_at: '2026-12-01T10:00:00Z', quarantined: false,
          cl_status: { text: 'the support queue', type: 3 },
          description: 'Support tickets for your server: members open one with /ticket open, moderators answer in a private thread.\n\nType /help to see every command. Averyveryverylongwordwithoutanyspacesthatmustwrapinsidethecard.',
          permissions: String((1n << 17n) | (1n << 16n) | (1n << 35n)), requested_permissions: String((1n << 17n) | (1n << 16n) | (1n << 35n) | (1n << 4n) | (1n << 14n)),
          scopes: ['messages.shared'], requested_scopes: ['messages.shared', 'server.members'] },
        { application_id: POLL, bot_user_id: U(21), name: 'Quick Polls with a rather long application name', verified: false, installed_at: '2026-12-05T10:00:00Z', quarantined: true,
          cl_status: { text: 'Polls close automatically at midnight in your own time zone, so vote early and vote often', type: 4 },
          quarantine_reason: 'staff', permissions: String(1n << 17n), requested_permissions: String(1n << 17n), scopes: [], requested_scopes: [] },
    ],
};

if (scene === 'obots') {
    const h = (window as any).__appsHarness;
    h.palette.applications = OB_BOTS.map((b, i) => ({ ...obApp(b.id), commands: b.commands.map((c: any, k: number) => ({ id: U(500 + i * 10 + k), type: 1, application_id: U(300 + i), ...c })) }));
    h.installed = OB_BOTS.map((b, i) => ({ application_id: U(300 + i), bot_user_id: U(320 + i), name: b.name, verified: true, installed_at: '2026-12-15T10:00:00Z', quarantined: false, description: b.summary, permissions: '0', requested_permissions: '0', scopes: [], requested_scopes: [] }));
}
// Item 11: Command permissions (Server settings → Bots → Ticketbot → Command permissions).
const ROLE_MOD = U(82), ROLE_HELP = U(83), ROLE_LONG = U(84), CH_OFF = U(85), CH_STAFF = U(86);
Object.assign((window as any).__appsHarness, {
    saveFail: q.get('saveFail') === '1',
    roles: [
        { role_id: U(80), name: '@everyone', color: -1, position: 0, is_everyone: true },
        { role_id: ROLE_MOD, name: 'Moderator', color: 0x5865f2, position: 5 },
        { role_id: ROLE_HELP, name: 'Helpers', color: 0x22c55e, position: 4 },
        { role_id: ROLE_LONG, name: 'Community event organisers and long-time volunteers', color: 0xf59e0b, position: 3 },
    ],
    channels: [
        { channel_id: CH, name: 'support', kind: 'text' }, { channel_id: CH_OFF, name: 'off-topic', kind: 'text' },
        { channel_id: CH_STAFF, name: 'staff-room-for-moderators-and-helpers-only', kind: 'text' }, { channel_id: U(87), name: 'Lounge', kind: 'voice' },
    ],
    members: [{ user_id: ME, nickname: 'Dawn', username: 'dawn_k' }, { user_id: U(81), nickname: null, username: 'rook' }, { user_id: U(88), nickname: 'A member with a really quite long display name', username: 'longname' }],
    cmdPerms: {
        application_id: TICKET, guild_id: SERVER,
        commands: [
            { id: U(30), name: 'ticket', description: 'Support tickets', type: 1, application_id: TICKET, default_member_permissions: null, nsfw: false, version: 'v' },
            { id: U(31), name: 'help', description: 'What Ticketbot can do', type: 1, application_id: TICKET, default_member_permissions: null, nsfw: false, version: 'v' },
            { id: U(33), name: 'purge-closed-tickets-older-than', description: 'Delete closed tickets older than a number of days (moderators only)', type: 1, application_id: TICKET, default_member_permissions: '0', nsfw: false, version: 'v' },
        ],
        permissions: [
            { id: TICKET, application_id: TICKET, guild_id: SERVER, permissions: [{ id: '00000000-0000-0000-0000-000000000000', type: 3, permission: true }, { id: CH_OFF, type: 3, permission: false }] },
            { id: U(33), application_id: TICKET, guild_id: SERVER, permissions: [
                { id: SERVER, type: 1, permission: false }, { id: ROLE_MOD, type: 1, permission: true }, { id: ROLE_LONG, type: 1, permission: true },
                { id: U(81), type: 2, permission: false }, { id: U(88), type: 2, permission: true },
                { id: '00000000-0000-0000-0000-000000000000', type: 3, permission: false }, { id: CH_STAFF, type: 3, permission: true },
            ] },
        ],
    },
});
// The bot directory (scene=directory): 15 listed bots, one 18+ and one with a very long name.
const DIR_BOTS: [string, string, string[], boolean, boolean, string][] = [
    ['Ticketbot', 'Support tickets for your mods: members open one with /ticket, mods claim and close it.', ['moderation', 'community'], true, false, '1000+'],
    ['Musicbox', 'A shared music queue for calls. Add songs from your library; everyone can vote to skip.', ['music', 'fun'], false, false, '101-1000'],
    ['Quick Polls with a rather long bot name that keeps going', 'Polls with up to five answers and an end time. Results update live as people vote.', ['utility', 'social'], false, false, '11-100'],
    ['Warden', 'Spam and raid protection that works with Cipherline\'s own lockdown and join gates.', ['moderation'], true, false, '1000+'],
    ['Trivia Night', 'Hosted trivia rounds with a leaderboard per server. 40 categories, new questions weekly.', ['games', 'fun'], false, false, '101-1000'],
    ['Standup', 'Daily check-ins for teams: asks three questions in the morning and posts a summary.', ['productivity'], true, false, '101-1000'],
    ['Feedreader', 'Posts new items from RSS and Atom feeds you choose. No tracking links added.', ['news', 'utility'], false, false, '11-100'],
    ['Welcome Mat', 'Greets new members with your own card and hands out a starter role after they accept the rules.', ['community'], false, false, '1000+'],
    ['Deploy Bell', 'Tells a channel when your CI finishes. Works with GitHub, GitLab and plain webhooks.', ['developer'], false, false, '11-100'],
    ['Flashcards', 'Spaced repetition decks for study groups. Quiz yourself or the whole channel.', ['education'], false, false, '1-10'],
    ['Sketch Duel', 'Draw-and-guess rounds for up to 12 players, with prompts in nine languages.', ['art', 'games'], false, false, '101-1000'],
    ['Reminder', 'Set reminders for yourself or the channel in plain words: "tomorrow 9am stretch".', ['utility', 'productivity'], true, false, '1000+'],
    ['Birthday Cake', 'Remembers birthdays (only the day and month) and wishes members a happy one.', ['social', 'community'], false, false, '101-1000'],
    ['After Dark', 'Spicy truth-or-dare prompts for adult servers. Only answers in age-restricted channels.', ['fun', 'social'], false, true, '11-100'],
    ['Level Up', 'XP and levels from activity counts the server turned on. Never reads messages.', ['community', 'fun'], false, false, '1000+'],
];
// Pictures: some bots have an approved icon, Ticketbot also a banner (drawn here; real ones come encrypted from the API).
const dirPic = (sha: string) => ({ attachment_id: U(900), key_b64: 'k', nonce_b64: 'n', sha256: sha });
const WITH_ICON = new Set(['Ticketbot', 'Musicbox', 'Trivia Night', 'Reminder', 'Level Up']);
const dirBots = DIR_BOTS.map(([name, summary, categories, verified, adult, band], i) => ({ application_id: U(200 + i), name, rating: i % 3 === 2 ? undefined : { average: [4.6, 3.8, 0, 4.1, 4.9][i % 5] || 4.2, count: [128, 7, 0, 1, 2304][i % 5] || 12 }, icon: WITH_ICON.has(name as string) && q.get('nopics') !== '1' ? dirPic(`icon-${name}`) : null, summary, categories, verified, adult, server_count_band: band }));
setBotImageLoader(async (_appId, kind, image) => {
    const label = image.sha256.replace(/^(icon|banner)-/, '');
    let hue = 0; for (const ch of label) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
    const [w, h] = kind === 'banner' ? [960, 320] : [128, 128];
    const c = new OffscreenCanvas(w, h); const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, `hsl(${hue} 70% 45%)`); grad.addColorStop(1, `hsl(${(hue + 60) % 360} 75% 30%)`);
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.14)';
    for (let k = 0; k < (kind === 'banner' ? 9 : 3); k++) { g.beginPath(); g.arc((k * 137) % w, ((k * 71) % h) + 10, (kind === 'banner' ? 40 : 18) + (k % 3) * 22, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#fff'; g.font = `700 ${kind === 'banner' ? 64 : 64}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(kind === 'banner' ? 'Help desk for your server' : label[0], w / 2, h / 2 + 4);
    return c.convertToBlob({ type: 'image/png' });
});
(window as any).__appsHarness.directory = q.get('empty') === '1' ? [] : dirBots;
(window as any).__appsHarness.directoryFail = q.get('fail') === '1';
(window as any).__appsHarness.detail = (id: string) => {
    const b = dirBots.find((x) => x.application_id === id) ?? dirBots[0];
    return { ...b, bot_user_id: U(300), listed_at: '2026-12-01T00:00:00Z', banner: b.name === 'Ticketbot' && q.get('nopics') !== '1' ? dirPic('banner-Ticketbot') : null, developer_name: b.name === 'Ticketbot' ? 'Harbor Labs' : 'Indie developer',
        description: 'Ticketbot gives your members one calm place to ask the moderators for help.\n\nWhat it does:\n- /ticket open starts a private ticket only moderators and the member can read\n- Moderators claim, note and close tickets with buttons\n- Tickets close themselves after 7 days without a reply\n\nIt never reads your channels. It only sees what someone sends it through its commands. A long address like https://example.org/a/very/long/path/that/should/wrap/instead/of/pushing/the/dialog wraps.',
        languages: ['en', 'es', 'de'], website_url: 'https://example.org', support_url: 'https://example.org/help', privacy_policy_url: 'https://example.org/privacy', terms_of_service_url: null,
        commands: [{ name: 'ticket open', description: 'Open a support ticket for the moderators' }, { name: 'ticket close', description: 'Close your open ticket' }, { name: 'help', description: 'What Ticketbot can do' }],
        install: { permissions: String((1n << 17n) | (1n << 16n) | (1n << 4n) | (1n << 14n) | (1n << 19n)), scopes: ['bot', 'applications.commands'], cl_scopes: ['messages.shared', 'server.members'] } };
};
if (q.get('noinstall') === '1') (window as any).__appsHarness.access.install = false;
// Store reviews (S6): ?rv=none|mine|dev|soon|own  (default: you can write one)
const RV = q.get('rv') ?? '';
const LONG = 'It does exactly what it says. Our mods went from losing requests in #general to closing every ticket within a day. One thing I would love: a way to tag tickets by topic. Averyveryveryverylongwordwithoutanyspacesthatmustwrapinsteadofpushingthepagewider https://example.org/a/very/long/path/that/should/wrap';
const rv = (i: number, stars: number, body: string | null, over: Record<string, unknown> = {}) => ({ id: U(700 + i), stars, body, created_at: `2026-12-${String(12 - i).padStart(2, '0')}T10:00:00Z`, edited_at: i === 1 ? '2026-12-12T11:00:00Z' : null, author: { user_id: U(720 + i), username: ['mira', 'dev_ops_dan', 'kestrel', 'a_member_with_a_really_long_username_here', 'ollie'][i % 5], avatar_url: null }, helpful_count: [12, 3, 0, 1, 0][i % 5], helpful_by_me: i === 1, mine: false, reply: null, ...over });
(window as any).__appsHarness.reviews = () => {
    const items = RV === 'none' ? [] : [
        rv(0, 5, LONG, { reply: { body: 'Thanks Mira! Topic tags are on the list for January.', created_at: '2026-12-12T12:00:00Z', edited: false, developer_name: 'Harbor Labs' } }),
        rv(1, 4, 'Solid. The close button could be bigger on small screens.'),
        rv(2, 2, null),
        rv(3, 1, 'Did not answer /ticket in our server for an hour.'),
        rv(4, 5, 'Love it.'),
    ];
    const mine = RV === 'mine' ? rv(9, 4, 'Works well for our book club.', { mine: true, author: { user_id: 'me', username: 'you', avatar_url: null } }) : null;
    return {
        available: true,
        summary: RV === 'none' ? { average: null, count: 0, histogram: [0, 0, 0, 0, 0] } : { average: 4.1, count: 128, histogram: [9, 6, 10, 31, 72] },
        items: mine ? [mine, ...items] : items, next_cursor: RV === 'none' ? null : 'c1', mine,
        can_review: RV === 'soon' ? { ok: false, reason: 'too_soon', ready_at: new Date(Date.now() + 5 * 3600e3).toISOString() } : RV === 'own' || RV === 'dev' ? { ok: false, reason: 'own_listing', ready_at: null } : { ok: true, reason: null, ready_at: null },
        can_reply: RV === 'dev',
    };
};

// Fake install preview / authorize (Server settings → Bots → Add a bot).
axios.defaults.adapter = async (config) => {
    const url = String(config.url ?? '');
    const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
    if (url.includes('/oauth2/authorize/preview')) return ok({
        application: { cl_status: { text: 'lo-fi beats', type: 2 }, id: U(12), name: 'Musicbox', description: 'Plays music from your library in voice channels, with a queue everyone can add to. Long descriptions wrap without pushing the dialog wider than the window.', icon: (window as any).__appsHarness.preview?.icon ?? null, banner: (window as any).__appsHarness.preview?.banner ?? null, verified: false, privacy_policy_url: null, terms_of_service_url: null, server_count_band: '10-100' },
        scopes: ['bot', 'applications.commands'],
        permissions: String((1n << 17n) | (1n << 16n) | (1n << 3n) | (1n << 5n) | (1n << 14n)),
        dangerous_permissions: String((1n << 3n) | (1n << 5n)),
        cl_scopes: ['messages.shared', 'voice.state'],
        guilds: [{ id: SERVER, name: 'Fusion', grantable_permissions: String((1n << 17n) | (1n << 16n) | (1n << 3n) | (1n << 14n)), installed: false }],
    });
    return ok({});
};

// The fake main-process bridge: "opens" a post by looking its body up.
const posts: Record<string, unknown> = {
    // scene=posts: posts nobody asked for (contract 8.2 drop box): a welcome on join and a daily reminder.
    [U(55)]: { embeds: [{ title: 'Welcome, Rook!', description: 'Say hi in <#' + CH + '> and pick your roles in #roles. Read the pinned rules before you post.', color: 0x22c55e, footer: { text: 'Greeter · posted when someone joins' } }] },
    [U(56)]: { content: 'Daily reminder: the Friday voice event starts at **8 PM**. Questions go in <#' + CH + '>.' },
    [U(50)]: {
        content: 'Ticket **#142** is open. A moderator will answer here, usually within an hour. See https://example.org/support/a-very-long-path/that-should-wrap-instead-of-pushing-the-chat-wider',
        embeds: [{ title: 'Ticket #142: Can not join the Friday voice event', url: 'https://example.org/t/142', description: 'Opened by <@' + ME + '> in <#' + CH + '>.\nPriority: **Urgent**', color: 0x5865f2,
            fields: [{ name: 'Status', value: 'Open', inline: true }, { name: 'Assigned', value: 'Nobody yet', inline: true }, { name: 'Queue', value: '3 ahead of you', inline: true }, { name: 'Notes', value: 'Moderators see the full history of this ticket. Members only see their own.' }],
            footer: { text: 'Ticketbot · tickets close after 7 days without a reply' }, timestamp: '2026-12-11T10:00:00Z' }],
        components: [
            { type: 1, components: [
                { type: 2, style: 1, label: 'Claim', custom_id: 'claim' }, { type: 2, style: 2, label: 'Add a note', custom_id: 'note' },
                { type: 2, style: 3, label: 'Mark solved', custom_id: 'solve' }, { type: 2, style: 4, label: 'Close', custom_id: 'close' },
                { type: 2, style: 5, label: 'Open in browser', url: 'https://example.org/t/142' },
            ] },
            { type: 1, components: [{ type: 3, custom_id: 'move', placeholder: 'Move to another queue…', options: [{ label: 'General help', value: 'g' }, { label: 'Billing', value: 'b' }, { label: 'Reports', value: 'r', description: 'Rule breaks and safety' }] }] },
        ],
    },
    [U(51)]: { content: 'Deploy finished: **cipherline-docs** is live. 14 files changed, 0 warnings.' },
    [U(52)]: { content: 'Weekly reminder: the art contest closes **Sunday at 8 PM**. Post your entry in the contest channel.', cl_card_style: { v: 1, background: { type: 'linear', angle: 135, stops: [{ color: '#3b0764' }, { color: '#1e3a8a' }] }, text: '#ffffff', radius: 14 } },
    [U(53)]: { flags: Bots.MessageFlags.IsComponentsV2, components: [
        { type: 17, accent_color: 0x22c55e, components: [
            { type: 10, content: '### Poll: Which night works for the next movie?' },
            { type: 14 },
            { type: 9, components: [{ type: 10, content: 'Friday, 8 PM · **12 votes**' }], accessory: { type: 2, style: 2, label: 'Vote', custom_id: 'v1' } },
            { type: 9, components: [{ type: 10, content: 'Saturday, 7 PM · **9 votes**' }], accessory: { type: 2, style: 2, label: 'Vote', custom_id: 'v2' } },
        ] },
    ] },
};
// Bot pictures: one clean, one the SDK's check labelled 'explicit' (the harness picture itself is a harmless chart).
const pic = (n: number, filename: string, extra: Record<string, unknown> = {}) => ({
    id: U(n), filename, content_type: 'image/png', size: 2048, width: 480, height: 300,
    cl_blob_id: U(n), cl_file_key_b64: 'a2V5a2V5', cl_file_nonce_b64: 'bm9uY2U=', ...extra,
});
posts[U(55)] = { content: 'Here are this week\'s stats and the picture someone asked me to post.', attachments: [pic(90, 'weekly-stats.png'), pic(91, 'requested.png', { cl_explicit: 'explicit' })] };
// scene=reactions: Ticketbot's own reactions, as sealed marker rows (contract 9.5.b), on the poll post and a member message.
const MEMBER_MSG = U(99);
posts[U(57)] = { cl_reaction: { message_id: U(53), emoji: '🎉', action: 'add' } };
posts[U(58)] = { cl_reaction: { message_id: U(53), emoji: '👍', action: 'add' } };
posts[U(59)] = { cl_reaction: { message_id: MEMBER_MSG, emoji: '✅', action: 'add' } };
const replyQueue: unknown[] = [];
const DM_ENV: Record<string, { su: string; sd: string; dm: string; c: unknown; sp?: string }> = {
    B1: { su: U(20), sd: U(99), dm: U(200), c: { content: 'Hi Dawn! I am **Ticketbot**. Send me a message here to open a private ticket. Only you and the moderators see it.' } },
    M1: { su: ME, sd: U(9), dm: U(200), sp: 'OWN9', c: { content: 'My voice keeps dropping in the Friday event. Can a moderator look? Here is the log: https://example.org/logs/a-very-long-path/that-should-wrap-instead-of-pushing-the-pane-wider' } },
    B2: { su: U(20), sd: U(99), dm: U(200), c: { content: 'Ticket **#142** is open.', embeds: [{ title: 'Ticket #142', description: 'A moderator will answer here, usually within an hour.', color: 0x5865f2, fields: [{ name: 'Status', value: 'Open', inline: true }, { name: 'Queue', value: '3 ahead of you', inline: true }] }], components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Close ticket', custom_id: 'close' }] }] } },
    P1: { su: U(21), sd: U(99), dm: U(201), c: { content: 'Your poll "Movie night" closed: Friday won with 12 votes.' } },
};
(window as any).electronAPI = {
  decryptMessage: async (env: string) => {
    const e = DM_ENV[env];
    if (!e) throw new Error('[E2EE:DECRYPT_FAILED]');
    return { contentJson: JSON.stringify(e.c), senderPub: e.sp ?? 'BOTKEY', senderUserId: e.su, senderDeviceId: e.sd, usedOneTimePrekey: false, boundConversationId: e.dm };
  },
  encryptMessageV2: async () => ({ envelope_b64: 'X', wrapped_device_ids: [U(99)] }),
  apps: {
    certifiedDeviceKeys: async () => ({ keys: { [U(99)]: 'BOTKEY' } }),
    setEnabled: async () => true, isEnabled: async () => true,
    pinRoot: async () => ({ status: 'same', pinned_root_b64: 'r', fingerprint: 'f', offered_fingerprint: 'f' }),
    acceptRootChange: async () => ({ fingerprint: 'f' }), noteAppDevices: async () => undefined,
    sealInvocation: async () => ({ sealed: [{}], skipped: [], self_fanout: [], self_skipped: [], stripped: 0, pending_id: 'p' }),
    bindInteraction: async () => undefined, discardPending: async () => undefined,
    openReply: async () => ({ body: replyQueue.shift() ?? {}, iat: 1 }),
    makeInboxKey: async () => ({ channel_id: CH, scope: 'channel', epoch: 3, inbox_pub_b64: 'PUB', key_hash: 'FP' }),
    verifyInboxKey: async () => true,
    openPost: async (a: { message_id: string }) => {
        (window as any).__openPostCalls++;
        if (a.message_id === U(54)) throw new Error('[BOTP:BAD_SIGNATURE]');
        return { body: posts[a.message_id] ?? {}, franking: 'ok', signer: { kind: 'app', id: [U(55), U(56)].includes(a.message_id) ? U(23) : TICKET }, iat: 1, reconciled: { notify_user_ids: [], notify_role_ids: [], mentions_everyone: false, render_card_style: a.message_id === U(52) || a.message_id === ALLBOT_STYLE_ID, suppress_notifications: false, mismatches: [] } };
    },
} };

// ?ac=1: /ticket open's "topic" asks the bot for suggestions (a long list, so it has to scroll).
if (q.get('ac') === '1') {
    (window as any).__appsHarness.palette.applications[0].commands[0].options[0].options[0].autocomplete = true;
    (window as any).__acReply = (iid: string) => setTimeout(() => {
        replyQueue.push({ choices: ['Voice keeps dropping', 'Cannot upload a file', 'Someone is spamming the channel', 'Notifications are late', 'Screen share is black', 'Lost my recovery key', 'Billing question', 'Something else entirely'].map((name) => ({ name, value: name })) });
        void client.handleReply({ interaction_id: iid, application_id: TICKET, channel_id: CH, kind: 'autocomplete', sealed_reply: {} });
    }, 150);
}

const appRaw = (id: string, over: Record<string, unknown> = {}) => ({
    kind: 'app', message_id: id, channel_id: CH, server_id: SERVER, created_at: '2026-12-11T10:00:00.000Z', sealed_post: { epoch: 3 }, declared: {},
    app: { id: TICKET, name: 'Ticketbot', avatar: null, verified: true, bot_user_id: U(20) }, webhook_id: null, interaction_id: null, invoker_user_id: null,
    edited_at: null, deleted: false, franking_commitment_b64: null, edit_of: null, ...over,
});
const ROWS = [
    appRaw(U(50), { interaction_id: U(60), invoker_user_id: ME, declared: { interaction_metadata: { user_id: ME, name: 'ticket open' } } }),
    appRaw(U(51), { app: null, webhook_id: U(40), webhook: { id: U(40), name: 'GitHub deploys', avatar: null, cl_kind: 'plain', cl_delivered_through_cipherline: true } }),
    appRaw(U(52)),
    appRaw(U(53), { app: { id: POLL, name: 'Quick Polls with a rather long application name', avatar: null, verified: false, bot_user_id: U(21) } }),
    appRaw(U(54), { app: { id: POLL, name: 'Quick Polls with a rather long application name', avatar: null, verified: false, bot_user_id: U(21) } }),
    appRaw(U(55)),
];

const GREETER = { id: U(23), name: 'Greeter', avatar: null, verified: true, bot_user_id: U(24) };
const POST_ROWS = [
    appRaw(U(55), { app: GREETER }),
    appRaw(U(56), { app: GREETER }),
    ROWS[1],
];
const REACTION_ROWS = [
    ROWS[3],
    ROWS[1],
    appRaw(U(57), { created_at: '2026-12-11T10:01:00.000Z' }),
    appRaw(U(58), { created_at: '2026-12-11T10:01:01.000Z' }),
    appRaw(U(59), { created_at: '2026-12-11T10:01:02.000Z' }),
];
// scene=edit: one live status card (an uptime bot) that is edited in place, like a bot editing every ~30 s.
// window.__edit(n) sets version n (n = 0 is the original) and delivers it as `channel:app_message_update`.
const UP = U(70);
const upBody = (n: number) => ({
    content: `**Uptime** · checked ${n} time${n === 1 ? '' : 's'}`,
    embeds: [{ title: 'api.example.org', description: n % 2 ? 'All systems operational. Response times are normal across every region we watch, from the closest probe to the farthest.' : 'Slow responses from one probe in the last minute; we are watching it and will say more here if it lasts.', color: n % 2 ? 0x3ba55d : 0xfaa61a,
        fields: [{ name: 'Status', value: n % 2 ? 'Up' : 'Degraded', inline: true }, { name: 'Latency', value: `${40 + n * 3} ms`, inline: true }, { name: 'Last check', value: `${n * 30} s ago`, inline: true },
            ...(n >= 2 ? [{ name: 'Incidents (7 days)', value: 'None. https://status.example.org/history/a-very-long-path/that-should-wrap-instead-of-pushing-the-chat-wider' }] : [])] }],
    components: [{ type: 1, components: [{ type: 2, style: 2, label: 'Refresh', custom_id: 'refresh' }, { type: 2, style: 4, label: 'Mute alerts', custom_id: 'mute' }] }],
});
posts[UP] = upBody(0);
const upRow = (n: number) => appRaw(UP, { created_at: '2026-12-14T10:00:00.000Z', ...(n ? { edited_at: new Date(Date.parse('2026-12-14T10:00:00.000Z') + n * 30000).toISOString(), edit_of: UP } : {}) });
(window as any).__edit = (n: number) => { posts[UP] = upBody(n); client.handleAppRowEvent('channel:app_message_update', upRow(n)); };
(window as any).__editBurst = (from: number, to: number) => { for (let i = from; i <= to; i++) (window as any).__edit(i); };
(window as any).__openPostCalls = 0;
// scene=allbot: the REAL bodies Allbot (packages/bot-sdk/rig/allbot.ts) sends, dumped by its offline test, drawn by the real renderer.
import allbotBodies from './allbot-bodies.json';
const ALLBOT_KEYS = Object.keys(allbotBodies);
const ALLBOT_ROWS = ALLBOT_KEYS.map((k, i) => {
    posts[U(600 + i)] = (allbotBodies as Record<string, any>)[k];
    return appRaw(U(600 + i), { created_at: `2026-12-14T10:0${i}:00.000Z`, app: { id: TICKET, name: 'Allbot', avatar: null, verified: true, bot_user_id: U(20) } });
});
const ALLBOT_STYLE_ID = U(600 + ALLBOT_KEYS.indexOf('style'));
const OB_ROWS = scene !== 'obots' || OVIEW !== 'post' ? [] : obKeys().map((k, i) => {
    posts[U(700 + i)] = OB_BODIES[k];
    return appRaw(U(700 + i), { created_at: `2026-12-15T10:0${i}:00.000Z`, app: obApp(OBOT) });
});
const SHOWN = scene === 'obots' ? OB_ROWS : scene === 'allbot' ? ALLBOT_ROWS : scene === 'posts' ? POST_ROWS : scene === 'reactions' ? REACTION_ROWS : scene === 'edit' ? [upRow(0)] : ROWS;

// Contract 9.5.d: what this member's app shows of the server, for the bot's member / role / channel menus.
publishPickerDirectory(SERVER, {
    serverId: SERVER, loading: false,
    members: [
        { id: ME, username: 'dawn', nick: 'Dawn', roleIds: [U(82)] },
        { id: U(81), username: 'rook', nick: null, roleIds: [] },
        { id: U(83), username: 'maximilian_von_longname_the_third', nick: 'Maximilian, keeper of very long display names', roleIds: [U(82)] },
        ...Array.from({ length: 60 }, (_, i) => ({ id: U(400 + i), username: `member${i + 1}`, nick: null, roleIds: [] })),
    ],
    roles: [
        { id: U(82), name: 'Moderator', color: 0x5865f2, position: 3 },
        { id: U(84), name: 'Event crew', color: 0xf0b232, position: 2 },
        { id: U(85), name: 'Regular', color: null, position: 1 },
    ],
    channels: [
        { id: U(90), name: 'Community', type: 4, parentId: null, parentName: null, position: 0 },
        { id: U(91), name: 'general', type: 0, parentId: U(90), parentName: 'Community', position: 0 },
        { id: CH, name: 'support', type: 0, parentId: U(90), parentName: 'Community', position: 1 },
        { id: U(92), name: 'Friday event', type: 2, parentId: U(90), parentName: 'Community', position: 2 },
        { id: U(93), name: 'rules', type: 0, parentId: null, parentName: null, position: 0 },
    ],
});

// ── Bot pictures (contract 9.5.e): drawn here, encrypted with the real appImageCore, served by the api stub as blob: URLs,
// and decrypted + sha-checked by the real loader. ?nopics=1 leaves every bot on its letter tile.
async function drawPng(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void): Promise<Blob> {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    paint(c.getContext('2d')!);
    return new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
}
async function register(key: string, plain: Blob, n: number) {
    const enc = await encryptAppImage(plain);
    const url = URL.createObjectURL(new Blob([enc.cipher as BlobPart], { type: 'application/octet-stream' }));
    (window as any).__appsHarness.pictures[key] = { download_url: url, mime_type: 'image/png', sha256: enc.sha256, expires_in: 300 };
    return { attachment_id: U(n), key_b64: enc.key_b64, nonce_b64: enc.nonce_b64, sha256: enc.sha256 };
}
const ticketIcon = () => drawPng(128, 128, (g) => {
    g.fillStyle = '#0f766e'; g.fillRect(0, 0, 128, 128);
    g.fillStyle = '#ccfbf1'; g.beginPath(); g.roundRect(26, 38, 76, 52, 10); g.fill();
    g.fillStyle = '#0f766e'; g.beginPath(); g.arc(26, 64, 10, 0, Math.PI * 2); g.arc(102, 64, 10, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#0f766e'; g.setLineDash([5, 5]); g.lineWidth = 3; g.beginPath(); g.moveTo(64, 44); g.lineTo(64, 84); g.stroke();
});
const ticketBanner = () => drawPng(960, 320, (g) => {
    g.fillStyle = '#134e4a'; g.fillRect(0, 0, 960, 320);
    g.fillStyle = '#115e59'; for (let i = 0; i < 9; i++) { g.beginPath(); g.arc(80 + i * 110, 160 + (i % 2 ? 60 : -60), 70, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#5eead4'; g.font = '700 64px sans-serif'; g.fillText('Ticketbot', 60, 190);
});
async function seedPictures() {
    (window as any).__appsHarness.pictures = {};
    (window as any).__appsHarness.profiles = {};
    if (q.get('nopics') === '1') return;
    const icon = await register(`app:${TICKET}:icon`, await ticketIcon(), 95);
    const banner = await register(`app:${TICKET}:banner`, await ticketBanner(), 96);
    // Musicbox (install preview) reuses the same art under its own id.
    const mIcon = await register(`app:${U(12)}:icon`, await ticketIcon(), 98);
    const mBanner = await register(`app:${U(12)}:banner`, await ticketBanner(), 99);
    for (const r of ROWS as any[]) {
        if (r.app?.id === TICKET) r.app.icon = icon;
        // Webhook avatars follow the role-icon design (WebhookAvatar + useServerEmojiUrl, stubbed by the vite alias).
        if (r.webhook?.id === U(40)) Object.assign(r.webhook, { avatar: U(97), cl_avatar_key_b64: 'a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2U=', cl_avatar_nonce_b64: 'bm9uY2Vub25jZW5v' });
    }
    (window as any).__appsHarness.palette.applications[0].icon = icon;
    (window as any).__appsHarness.installed[0].icon = icon;
    (window as any).__appsHarness.profiles[TICKET] = { id: TICKET, name: 'Ticketbot', verified: true, icon, banner,
        bot: { id: U(20) }, cl_status: { text: 'the support queue', type: 3 },
        description: 'Support tickets for your server: members open one with /ticket open, moderators answer in a private thread. Long descriptions wrap inside the card.\n\nModerators: /ticket assign hands a ticket to someone, /ticket close ends it, /ticket log shows the history. Every ticket is kept for 30 days and then deleted. Ask in #support if something is missing, broken, or confusing, and a moderator will help.' };
    (window as any).__appsHarness.preview = { icon: mIcon, banner: mBanner };
}

async function seed() {
    await seedPictures();
    await client.startApps({ token: 'jwt', userId: ME, deviceId: U(8) });
    for (const r of SHOWN) appRowMessage(CH, r);
    if (scene === 'chat' || scene === 'profile') {
        const a = await client.invoke({ serverId: SERVER, channelId: CH, appId: TICKET, appName: 'Ticketbot', type: 2, data: { name: 'help' }, commandId: U(31), commandName: 'help', label: '/help' });
        if (a.ok) {
            replyQueue.push({ content: 'Only you can see this list. Use **/ticket open** to reach a moderator, **/ticket close** when you are done.', flags: 64 });
            await client.handleReply({ interaction_id: a.id, application_id: TICKET, channel_id: CH, kind: 'message', sealed_reply: {}, seq: 1 });
        }
        const b = await client.invoke({ serverId: SERVER, channelId: CH, appId: POLL, appName: 'Quick Polls with a rather long application name', type: 2, data: { name: 'poll' }, commandId: U(32), commandName: 'poll', label: '/poll' });
        if (b.ok) await client.handleReply({ interaction_id: b.id, application_id: POLL, channel_id: CH, kind: 'deferred', seq: 1 });
        client.recordFailure({ appId: TICKET, appName: 'Ticketbot', channelId: CH, type: 3, label: 'Claim', messageId: U(50) }, 'NO_DEVICES');
    }
    if (scene === 'eph') {
        // A private reply with working buttons and the four auto-filled menus (contract 9.5.d).
        const a = await client.invoke({ serverId: SERVER, channelId: CH, appId: TICKET, appName: 'Ticketbot', type: 2, data: { name: 'assign' }, commandId: U(33), commandName: 'assign', label: '/assign' });
        if (a.ok) {
            replyQueue.push({ flags: 64, content: 'Who should handle ticket **#142**, and where should the follow-up go?', components: [
                { type: 1, components: [{ type: 5, custom_id: 'who', placeholder: 'Choose up to 3 members', max_values: 3, default_values: [{ id: ME, type: 'user' }] }] },
                { type: 1, components: [{ type: 6, custom_id: 'role', placeholder: 'Notify a role' }] },
                { type: 1, components: [{ type: 7, custom_id: 'ping' }] },
                { type: 1, components: [{ type: 8, custom_id: 'where', placeholder: 'Follow-up channel', channel_types: [0] }] },
                { type: 1, components: [{ type: 2, style: 3, custom_id: 'ok', label: 'Assign' }, { type: 2, style: 2, custom_id: 'later', label: 'Later' }, { type: 2, style: 4, custom_id: 'close', label: 'Close ticket' }] },
            ] });
            await client.handleReply({ interaction_id: a.id, application_id: TICKET, channel_id: CH, guild_id: SERVER, kind: 'message', sealed_reply: {}, message_id: U(300), seq: 1 } as never);
        }
    }
    if (scene === 'obots' && (OVIEW === 'settings' || OVIEW === 'private')) {
        const app = obApp(OBOT);
        const cmd = OB_BOTS[obIndex]!.commands[0]!;
        for (const [n, k] of obKeys().entries()) {
            const a = await client.invoke({ serverId: SERVER, channelId: CH, appId: app.id, appName: app.name, type: 2, data: { name: cmd.name }, commandId: U(500 + obIndex * 10), commandName: cmd.name, label: `/${cmd.name}` });
            if (!a.ok) continue;
            replyQueue.push({ ...OB_BODIES[k], flags: 64 });
            await client.handleReply({ interaction_id: a.id, application_id: app.id, channel_id: CH, guild_id: SERVER, kind: 'message', sealed_reply: {}, message_id: U(800 + n), seq: 1 } as never);
        }
    }
    if (scene === 'obots' && OVIEW === 'modal' && obKeys().length) {
        const app = obApp(OBOT);
        const cmd = OB_BOTS[obIndex]!.commands[0]!;
        const a = await client.invoke({ serverId: SERVER, channelId: CH, appId: app.id, appName: app.name, type: 2, data: { name: cmd.name }, commandId: U(500 + obIndex * 10), commandName: cmd.name, label: `/${cmd.name}` });
        if (a.ok) {
            replyQueue.push(OB_BODIES[obKeys()[0]!]);
            await client.handleReply({ interaction_id: a.id, application_id: app.id, channel_id: CH, kind: 'modal', sealed_reply: {}, seq: 1 });
        }
    }
    if (scene === 'formsel') {
        replyQueue.push({ custom_id: 'assign', title: 'Assign ticket #142', components: [
            { type: 18, label: 'Assignees', description: 'One or two people', component: { type: 5, custom_id: 'who', max_values: 2 } },
            { type: 18, label: 'Notify', component: { type: 6, custom_id: 'role', required: false } },
            { type: 18, label: 'Follow-up channel', component: { type: 8, custom_id: 'where', channel_types: [0] } },
            { type: 18, label: 'Priority', component: { type: 3, custom_id: 'prio', options: [{ label: 'Low', value: 'low' }, { label: 'Normal', value: 'normal', default: true }, { label: 'Urgent', value: 'urgent', description: 'Pings the on-call moderator' }] } },
            { type: 18, label: 'Note', component: { type: 4, custom_id: 'note', style: 2, required: false } },
        ] });
        await client.handleReply({ interaction_id: U(71), application_id: TICKET, channel_id: CH, guild_id: SERVER, kind: 'modal', sealed_reply: {}, seq: 1 } as never);
    }
    if (scene === 'dm' || scene === 'dmblocked') {
        await refreshAppDms();
        setActiveAppDm(TICKET);
        await openAppDm(TICKET);
        if (scene === 'dm') await sendAppDm(TICKET, 'Thanks! I will wait here.');
    }
    if (scene === 'modal') {
        replyQueue.push({ custom_id: 'note', title: 'Add a note to ticket #142', components: [
            { type: 18, label: 'Note', description: 'Moderators see this. Do not paste passwords.', component: { type: 4, custom_id: 'note', style: 2, min_length: 5, max_length: 1000, placeholder: 'What happened?' } },
            { type: 1, components: [{ type: 4, custom_id: 'link', label: 'Link (optional)', style: 1, required: false }] },
        ] });
        await client.handleReply({ interaction_id: U(70), application_id: TICKET, channel_id: CH, kind: 'modal', sealed_reply: {}, seq: 1 });
    }
}

const names = { user: (id: string) => (id === ME ? 'Dawn' : undefined), channel: (id: string) => (id === CH ? 'support' : undefined), role: () => undefined };
const cardCtx = { user: 'styled', server: null, reducedMotion: true } as any;
const timeLabel = () => 'Today at 10:00';

const Composer: React.FC = () => {
    const [text, setText] = useState(scene === 'palette' || (scene === 'obots' && (OVIEW === 'palette' || OVIEW === 'form')) ? '/' : '');
    const [el, setEl] = useState<HTMLElement | null>(null);
    const cmd = useCommandComposer({
        serverId: SERVER, channelId: CH, text, clearText: () => setText(''), setText, lastOwnMessageId: () => null, anchorEl: el,
        focusInput: () => (document.querySelector('[data-testid=composer]') as HTMLElement | null)?.focus(),
        lists: { members: [{ id: ME, name: 'Dawn' }, { id: U(81), name: 'Rook' }], roles: [{ id: U(82), name: 'Moderator' }], channels: [{ id: CH, name: 'support' }] },
    });
    return (
        <div style={{ padding: '0 16px 16px' }}>
            {cmd.element}
            <div ref={setEl} className="harness-composer" style={{ display: 'flex', alignItems: 'center', minHeight: 44, borderRadius: 14, padding: '0 14px', background: 'var(--cl-surface, #151b2e)', border: '1px solid var(--cl-border)' }}>
                <input data-testid="composer" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (cmd.handleKey(e)) return; }}
                    placeholder={scene === 'obots' ? `Message #${OB_CHANNEL[OBOT] ?? 'general'}` : 'Message #support'} style={{ flex: 1, minWidth: 0, background: 'transparent', border: 0, outline: 'none', color: 'var(--cl-text)', font: 'inherit', fontSize: 15 }} />
            </div>
        </div>
    );
};

const MemberMsg: React.FC<{ name: string; text: string }> = ({ name, text }) => (
    <div style={{ display: 'flex', gap: 12, padding: '6px 16px' }}>
        <div style={{ width: 40, height: 40, borderRadius: 999, background: 'var(--cl-lume-tint, #334)', flexShrink: 0 }} />
        <div style={{ minWidth: 0 }}><div style={{ fontWeight: 700, color: 'var(--cl-text)', fontSize: 15 }}>{name} <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--cl-muted)' }}>Today at 9:58</span></div>
            <div style={{ color: 'var(--cl-text)', fontSize: 15 }}>{text}</div></div>
    </div>
);

// Members' reactions (what the stored message carries), laid under the bots' ones exactly as ChatPane does.
const MEMBER_RX: Record<string, Record<string, string[]>> = {
    [U(53)]: { '👍': [ME, U(81), U(82)], '❤️': [U(81)], '🍿': [U(82), U(83)], '😂': [U(84)], '🔥': [U(85)], '🙌': [U(86)], [`<:movie:${U(88)}>`]: [U(87)] },
    [U(51)]: { '🚀': [U(81)] },
    [MEMBER_MSG]: { '👀': [U(81)] },
};
const NAMES: Record<string, string> = { [ME]: 'Dawn', [U(81)]: 'Rook', [U(82)]: 'Mara', [U(83)]: 'Ilse', [U(84)]: 'Tomas', [U(85)]: 'Priya', [U(86)]: 'Jun', [U(87)]: 'Ola' };
let tipShown = false;

// 9.5.f: a member list column shaped like ServerContextPanel's (avatar, name, tag, line under it), fed by the REAL
// serverBots store (useServerBots → appsApi.serverApps). Bots get the BOT tag + their status line, members their
// presence word; a bot opens its REAL profile popover.
const HUMANS = [{ id: ME, name: 'Dawn', line: 'Online' }, { id: U(81), name: 'rook', line: 'Idle' }];
const MembersCol: React.FC = () => {
    const bots = useServerBots(SERVER);
    const [card, setCard] = useState<{ bot: ServerBot; anchor: HTMLElement } | null>(null);
    const list = bots ? [...bots.values()] : [];
    React.useEffect(() => {
        if (scene !== 'memberprofile' || card || !list.length) return;
        const el = document.querySelector<HTMLElement>(`[data-member-bot="${list[0].botUserId}"]`);
        if (el) setCard({ bot: list[0], anchor: el });
    }, [list.length]);
    return (
        <div data-testid="members" style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: '16px 8px', overflowY: 'auto', overflowX: 'hidden' }}>
            <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase', opacity: .55, padding: '0 8px 6px' }}>Online — {HUMANS.length + list.length}</div>
            {HUMANS.map((m) => (
                <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', borderRadius: 6 }}>
                    <div style={{ width: 32, height: 32, borderRadius: '50%', background: '#6366f1', flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600 }}>{m.name}</div><div style={{ fontSize: 12, opacity: .5 }}>{m.line}</div></div>
                </div>
            ))}
            {bots === null && <div style={{ padding: '6px 8px', opacity: .5, fontSize: 12 }}>…</div>}
            {list.map((b) => (
                <div key={b.botUserId} role="button" tabIndex={0} data-member-bot={b.botUserId}
                    onClick={(e) => setCard({ bot: b, anchor: e.currentTarget })}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCard({ bot: b, anchor: e.currentTarget }); } }}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', borderRadius: 6, cursor: 'pointer', minWidth: 0 }}>
                    <AppAvatar id={b.appId} name={b.name} size={32} image={b.icon} source={b.icon ? appIconSource(b.appId) : null} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <span style={{ fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{b.name}</span>
                            <span className="shrink-0 inline-flex"><AppTag kind="app" verified={b.verified} /></span>
                        </div>
                        <BotStatusLine status={b.status} className="app-member-status" />
                    </div>
                </div>
            ))}
            {card && <AppProfilePopover appId={card.bot.appId} name={card.bot.name} verified={card.bot.verified} icon={card.bot.icon}
                status={card.bot.status} description={card.bot.bio} botUserId={card.bot.botUserId} anchor={card.anchor} onClose={() => setCard(null)} />}
        </div>
    );
};
const Chips: React.FC<{ msgId: string; onTip: (t: ReactorsTip) => void }> = ({ msgId, onTip }) => {
    React.useSyncExternalStore(subscribeBotReactions, botReactionsVersion, botReactionsVersion);
    const bots = botReactionsFor(CH, msgId);
    const rx = mergeBotReactions(MEMBER_RX[msgId] ?? {}, bots) as Record<string, string[]>;
    if (!Object.keys(rx).length) return null;
    const tip = (emoji: string, rect: DOMRect) => {
        const ids = rx[emoji]!;
        const isBot = ids.map((id) => !!bots[emoji]?.includes(id));
        onTip({ emoji, names: ids.map((id, i) => (isBot[i] ? botReactorName(id) ?? 'Bot' : NAMES[id] ?? 'Unknown')), bots: isBot, rect });
    };
    return (
        <div className="flex flex-wrap gap-1.5 mt-1.5">
            {Object.entries(rx).map(([emoji, ids]) => (
                <ReactionPill key={emoji} emoji={emoji} animKey={`${msgId}:${emoji}`} msgId={msgId} count={ids.length} hasMine={ids.includes(ME)} canReact
                    resolveEmoji={undefined} token="jwt" onClick={() => undefined} onHoverStart={(r) => tip(emoji, r)} onHoverEnd={() => undefined} onContextMenuShow={(r) => tip(emoji, r)} />
            ))}
        </div>
    );
};

// 9.5.f: the bot DM header (BotIdentityHeader). The desktop has no bot DM view yet; this is the header it will use.
const BotDmHead: React.FC = () => {
    const bots = useServerBots(SERVER);
    const b = bots?.get(U(20));
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    if (!b) return <span>…</span>;
    return (
        <>
            <BotIdentityHeader appId={b.appId} name={b.name} verified={b.verified} icon={b.icon} status={b.status} onOpenProfile={setAnchor} />
            {anchor && <AppProfilePopover appId={b.appId} name={b.name} verified={b.verified} icon={b.icon} status={b.status} description={b.bio} botUserId={b.botUserId} anchor={anchor} onClose={() => setAnchor(null)} />}
        </>
    );
};

const Chat: React.FC = () => {
    useAppsVersion();
    const [tip, setTip] = useState<ReactorsTip | null>(null);
    // Show the "who reacted" card on the 🎉 chip (Ticketbot's own reaction) once it is drawn.
    React.useEffect(() => {
        if (scene !== 'reactions' || tipShown) return;
        const id = setInterval(() => {
            const pill = [...document.querySelectorAll('[data-app-reactions] button')].find((b) => b.textContent?.includes('🎉'));
            if (!pill) return;
            tipShown = true;
            clearInterval(id);
            pill.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
        }, 100);
        return () => clearInterval(id);
    }, []);
    const m = client.currentModal();
    return (
        <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', overflow: 'hidden' }}>
            <div style={{ width: 72, flexShrink: 0, background: 'var(--cl-abyss)' }} />
            <div data-testid="channels" style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, fontWeight: 700, overflow: 'hidden' }}>{scene === 'obots' ? 'Bots Test Server' : 'Fusion'}<div style={{ marginTop: 16, fontWeight: 500, opacity: .7 }}>{scene === 'obots' ? ['general', 'polls', 'giveaways', 'tickets', 'suggestions', 'reminders', 'birthdays', 'tags', 'staff'].map((c) => <div key={c} style={{ padding: '2px 0', fontWeight: c === OB_CHANNEL[OBOT] ? 800 : 500, opacity: c === OB_CHANNEL[OBOT] ? 1 : .8 }}># {c}</div>) : <># general<br /># support</>}</div></div>
            <div data-testid="chat" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--cl-base, var(--cl-abyss))' }}>
                <div data-testid="chat-head" style={{ height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', padding: '0 16px', fontWeight: 700, borderBottom: '1px solid var(--cl-border)', minWidth: 0 }}>
                    {scene === 'botdm'
                        ? <BotDmHead />
                        : scene === 'obots' ? `# ${OB_CHANNEL[OBOT] ?? 'general'}` : '# support'}
                </div>
                <div data-testid="scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', paddingTop: 8 }}>
                    {scene === 'posts'
                        ? <MemberMsg name="Rook" text="hi all, just joined" />
                        : scene === 'reactions'
                            ? <div className="cl-msg-row"><MemberMsg name="Dawn" text="Movie night poll is up, vote below!" /><div style={{ padding: '0 16px 0 68px' }}><Chips msgId={MEMBER_MSG} onTip={setTip} /></div></div>
                            : scene === 'obots' ? null : <MemberMsg name="Dawn" text="My voice keeps dropping in the Friday event, opening a ticket." />}
                    {SHOWN.map((r) => (
                        <AppMessageRow key={r.message_id} channelId={CH} rowId={r.message_id} serverId={SERVER} cardCtx={cardCtx} names={names} timeLabel={timeLabel}
                            onReport={() => undefined}
                            onDelete={() => { (window as unknown as { __deleted?: string }).__deleted = r.message_id; }}
                            onOpenProfile={(id) => { (window as unknown as { __profile?: string }).__profile = id; }}
                            {...(scene === 'reactions' ? { reactions: <Chips msgId={r.message_id} onTip={setTip} />, onReact: () => undefined } : {})} />
                    ))}
                    {tip && <ReactorsTooltip tip={tip} glyph={tip.emoji} />}
                    <AppChannelTail channelId={CH} serverId={SERVER} names={names} />
                </div>
                <Composer />
            </div>
            {scene === 'members' || scene === 'memberprofile' || scene === 'report' || scene === 'obots'
                ? <MembersCol />
                : <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, opacity: .8 }}>Members</div>}
            {m && <AppModal req={m} />}
        </div>
    );
};

const Dm: React.FC = () => {
    useAppsVersion();
    return (
        <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', overflow: 'hidden' }}>
            <div style={{ width: 72, flexShrink: 0, background: 'var(--cl-abyss)' }} />
            <div data-testid="dmlist" style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: '12px 8px', overflowY: 'auto' }}>
                <div style={{ fontWeight: 700, padding: '4px 8px 12px' }}>Direct messages</div>
                <AppDmList />
                <div style={{ padding: '12px 8px 4px', fontSize: 12, fontWeight: 700, opacity: .6 }}>PEOPLE</div>
                {['Rook', 'Mara', 'Jules'].map((n) => <div key={n} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px' }}><div style={{ width: 32, height: 32, borderRadius: 999, background: 'var(--cl-lume-tint, #334)' }} />{n}</div>)}
            </div>
            <div data-testid="chat" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--cl-base, var(--cl-abyss))' }}>
                <AppDmPane appId={TICKET} onReport={() => undefined} timeLabel={() => 'Today at 10:00'} />
            </div>
            <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, opacity: .8 }}>Profile</div>
        </div>
    );
};

const Settings: React.FC = () => (
    <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', overflow: 'hidden' }}>
        <div style={{ width: 220, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, fontWeight: 700 }}>Server settings<div style={{ marginTop: 16, fontWeight: 500, opacity: .7 }}>Overview<br />Roles<br />Bots</div></div>
        <div data-testid="settings" style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: '24px 32px' }}>
            <h2 style={{ margin: '0 0 16px' }}>Bots</h2>
            <ServerAppsTab serverId={SERVER} token="jwt" />
        </div>
    </div>
);

void seed().then(() => {
    createRoot(document.getElementById('root')!).render(scene === 'settings' || scene === 'cmdperms' ? <Settings /> : scene === 'dm' || scene === 'dmblocked' ? <Dm /> : <Chat />);
    (window as any).__ready = true;
});
