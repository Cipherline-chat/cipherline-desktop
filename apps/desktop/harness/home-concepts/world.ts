/* eslint-disable -- visual harness, not shipped */
// One fake world for every home (current + concepts), so the comparison is fair.
// Saturday 12 December, mid-afternoon. Only data this client already holds today:
// presence + games/music friends share, unread/mention COUNTS (never content), calls
// in servers you are in, public Discover listings, your own backup/onboarding state.
export const ME = 'me';
export const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
export const ago = (m: number) => NOW - m * MIN;
export const iso = (ms: number) => new Date(ms).toISOString();

export interface Friend {
    user_id: string; username: string; display_name: string; avatar_url: string | null;
    status: 'online' | 'away' | 'dnd' | 'offline'; on_mobile?: boolean;
    game?: string; listening?: { track: string; artist: string }; say?: { emoji: string; text: string };
    friends_since?: string;
}
export const FRIENDS: Friend[] = [
    { user_id: 'u-mira', username: 'mira', display_name: 'Mira', avatar_url: 'img-mira', status: 'online', friends_since: iso(NOW - 30 * 24 * HOUR) },
    { user_id: 'u-jun', username: 'jun', display_name: 'Jun', avatar_url: 'img-jun', status: 'online' },
    { user_id: 'u-priya', username: 'priya', display_name: 'Priya', avatar_url: 'img-priya', status: 'online', game: 'Hollow Knight: Silksong' },
    { user_id: 'u-theo', username: 'theo', display_name: 'Theo', avatar_url: 'img-theo', status: 'away', listening: { track: 'Texas Sun', artist: 'Khruangbin' } },
    { user_id: 'u-sam', username: 'sam', display_name: 'Sam', avatar_url: 'img-sam', status: 'dnd', say: { emoji: '🎧', text: 'heads down till 5' } },
    { user_id: 'u-ava', username: 'ava', display_name: 'Ava', avatar_url: 'img-ava', status: 'online', on_mobile: true },
    { user_id: 'u-leo', username: 'leo', display_name: 'Leo', avatar_url: 'img-leo', status: 'offline' },
    { user_id: 'u-noor', username: 'noor', display_name: 'Noor', avatar_url: 'img-noor', status: 'offline' },
];

export interface Conv { conversation_id: string; type: 'dm' | 'group'; title: string; other_user_id?: string; avatar_url: string | null; last: number; unread: number; mentions: number }
export const CONVS: Conv[] = [
    { conversation_id: 'c-mira', type: 'dm', title: 'Mira', other_user_id: 'u-mira', avatar_url: 'img-mira', last: ago(4), unread: 3, mentions: 1 },
    { conversation_id: 'c-crew', type: 'group', title: 'Weekend crew', avatar_url: 'img-crew', last: ago(26), unread: 5, mentions: 0 },
    { conversation_id: 'c-priya', type: 'dm', title: 'Priya', other_user_id: 'u-priya', avatar_url: 'img-priya', last: ago(70), unread: 0, mentions: 0 },
    { conversation_id: 'c-jun', type: 'dm', title: 'Jun', other_user_id: 'u-jun', avatar_url: 'img-jun', last: ago(5 * 60), unread: 0, mentions: 0 },
    { conversation_id: 'c-theo', type: 'dm', title: 'Theo', other_user_id: 'u-theo', avatar_url: 'img-theo', last: ago(26 * 60), unread: 0, mentions: 0 },
];

export interface Server {
    server_id: string; name: string; role: string; icon: string | null; banner: string | null;
    unread: number; mentions: number; last: number; members: number; online: number;
}
export const SERVERS: Server[] = [
    { server_id: 'S-neon', name: 'Neon Guild', role: 'owner', icon: 'ico-neon', banner: 'ban-neon', unread: 12, mentions: 0, last: ago(8), members: 48, online: 11 },
    { server_id: 'S-design', name: 'Design Team', role: 'member', icon: 'ico-design', banner: 'ban-design', unread: 4, mentions: 1, last: ago(15), members: 9, online: 5 },
    { server_id: 'S-maker', name: 'Maker Collective', role: 'member', icon: 'ico-maker', banner: 'ban-maker', unread: 0, mentions: 0, last: ago(3 * 60), members: 212, online: 37 },
    { server_id: 'S-owls', name: 'Night Owls Book Club', role: 'mod', icon: 'ico-owls', banner: 'ban-owls', unread: 2, mentions: 0, last: ago(9 * 60), members: 31, online: 3 },
    { server_id: 'S-official', name: 'Cipherline Official', role: 'member', icon: 'ico-official', banner: 'ban-official', unread: 0, mentions: 0, last: ago(2 * 24 * 60), members: 4180, online: 612 },
];

export interface Call { id: string; kind: 'voice' | 'huddle'; server_id: string; channel_id: string; name: string; people: string[]; startedMin: number; sharing?: boolean; camera?: boolean }
export const CALLS: Call[] = [
    { id: 'call-lounge', kind: 'voice', server_id: 'S-neon', channel_id: 'ch-lounge', name: 'Lounge', people: ['u-mira', 'u-jun', 'p-kit', 'p-quinn'], startedMin: 38, sharing: true },
    { id: 'call-standup', kind: 'huddle', server_id: 'S-design', channel_id: 'ch-calls', name: 'Standup', people: ['p-rae', 'p-ola', 'p-bo'], startedMin: 6 },
];
export const OTHER_NAMES: Record<string, string> = { 'p-kit': 'Kit', 'p-quinn': 'Quinn', 'p-rae': 'Rae', 'p-ola': 'Ola', 'p-bo': 'Bo' };
export const nameOf = (id: string): string => friendById.get(id)?.display_name ?? OTHER_NAMES[id] ?? 'Someone';

export interface Listing { server_id: string; slug: string; name: string; tagline: string; category: string; tags: string[]; members: number; members_label: string; icon: { attachment_id: string; key_b64: string; nonce_b64: string }; banner: { attachment_id: string; key_b64: string; nonce_b64: string }; language?: string; featured?: boolean }
export const LISTINGS: Listing[] = [
    { server_id: 'L-lofi', slug: 'lofi-coders', name: 'Lofi Coders', tagline: 'Co-working calls, quiet beats and code review swaps.', category: 'technology', tags: ['coding', 'cowork'], members: 1240, members_label: '1.2k', icon: { attachment_id: 'ico-lofi', key_b64: 'k', nonce_b64: 'n' }, banner: { attachment_id: 'ban-lofi', key_b64: 'k', nonce_b64: 'n' } },
    { server_id: 'L-indie', slug: 'indie-devs', name: 'Indie Game Devs', tagline: 'Show your build every Friday. Jams monthly.', category: 'gaming', tags: ['gamedev', 'jams'], members: 860, members_label: '860', icon: { attachment_id: 'ico-indie', key_b64: 'k', nonce_b64: 'n' }, banner: { attachment_id: 'ban-indie', key_b64: 'k', nonce_b64: 'n' } },
    { server_id: 'L-film', slug: 'film-nerds', name: 'Film Nerds', tagline: 'Weekly watch party and spoiler-tagged threads.', category: 'entertainment', tags: ['movies'], members: 430, members_label: '430', icon: { attachment_id: 'ico-film', key_b64: 'k', nonce_b64: 'n' }, banner: { attachment_id: 'ban-film', key_b64: 'k', nonce_b64: 'n' } },
    { server_id: 'L-board', slug: 'board-game-night', name: 'Board Game Night', tagline: 'Find a table. Tabletop Simulator on Thursdays.', category: 'gaming', tags: ['tabletop'], members: 318, members_label: '318', icon: { attachment_id: 'ico-board', key_b64: 'k', nonce_b64: 'n' }, banner: { attachment_id: 'ban-board', key_b64: 'k', nonce_b64: 'n' } },
    { server_id: 'L-trail', slug: 'trail-runners', name: 'Trail Runners', tagline: 'Weekend routes, gear swaps and race-day calls.', category: 'sports', tags: ['running'], members: 210, members_label: '210', icon: { attachment_id: 'ico-trail', key_b64: 'k', nonce_b64: 'n' }, banner: { attachment_id: 'ban-trail', key_b64: 'k', nonce_b64: 'n' } },
    { server_id: 'L-synth', slug: 'synth-makers', name: 'Synth Makers', tagline: 'Patches, DIY modules and Sunday jam calls.', category: 'music', tags: ['synth'], members: 1530, members_label: '1.5k', icon: { attachment_id: 'ico-synth', key_b64: 'k', nonce_b64: 'n' }, banner: { attachment_id: 'ban-synth', key_b64: 'k', nonce_b64: 'n' } },
    { server_id: 'L-pixel', slug: 'pixel-art', name: 'Pixel Art Club', tagline: 'Daily prompts, palette swaps, friendly critique.', category: 'art', tags: ['art'], members: 975, members_label: '975', icon: { attachment_id: 'ico-pixel', key_b64: 'k', nonce_b64: 'n' }, banner: { attachment_id: 'ban-pixel', key_b64: 'k', nonce_b64: 'n' } },
    { server_id: 'L-study', slug: 'study-together', name: 'Study Together', tagline: 'Silent focus calls with a timer. Cameras optional.', category: 'education', tags: ['focus'], members: 2210, members_label: '2.2k', icon: { attachment_id: 'ico-study', key_b64: 'k', nonce_b64: 'n' }, banner: { attachment_id: 'ban-study', key_b64: 'k', nonce_b64: 'n' } },
];


// ── States (2026-12-12 round 2): ?state=normal|quiet|busy|fresh|official ──────────────
//   quiet     nobody in a call, nothing new (friends partly online, no activity worth a ping)
//   busy      many unreads and mentions, six calls across five servers, most friends doing something
//   fresh     brand-new account: no friends, servers or chats
//   official  joined only Cipherline Official, one friend, one chat
const q = new URLSearchParams(location.search);
export const STATE = (q.get('fresh') === '1' ? 'fresh' : q.get('state') ?? 'normal') as 'normal' | 'quiet' | 'busy' | 'fresh' | 'official';
export const FRESH = STATE === 'fresh';
/** Onboarding shows while the account is still new: no friends, or no server beyond the official one. */
export const ONBOARDING = STATE === 'fresh' || STATE === 'official';

const EXTRA_FRIENDS: Friend[] = [
    { user_id: 'u-kai', username: 'kai', display_name: 'Kai', avatar_url: 'img-kai', status: 'online', game: 'Valorant' },
    { user_id: 'u-zoe', username: 'zoe', display_name: 'Zoe', avatar_url: 'img-zoe', status: 'online' },
    { user_id: 'u-eli', username: 'eli', display_name: 'Eli', avatar_url: 'img-eli', status: 'online', listening: { track: 'Midnight City', artist: 'M83' } },
    { user_id: 'u-rin', username: 'rin', display_name: 'Rin', avatar_url: 'img-rin', status: 'away' },
    { user_id: 'u-omar', username: 'omar', display_name: 'Omar', avatar_url: 'img-omar', status: 'online', game: 'Baldur\'s Gate 3' },
    { user_id: 'u-bea', username: 'bea', display_name: 'Bea', avatar_url: 'img-bea', status: 'online', on_mobile: true },
];
const EXTRA_SERVERS: Server[] = [
    { server_id: 'S-synth', name: 'Synthwave Lab', role: 'member', icon: 'ico-synth', banner: 'ban-synth', unread: 31, mentions: 2, last: ago(1), members: 640, online: 88 },
    { server_id: 'S-board', name: 'Tabletop Tuesdays', role: 'member', icon: 'ico-board', banner: 'ban-board', unread: 9, mentions: 0, last: ago(6), members: 57, online: 14 },
];
const EXTRA_CONVS: Conv[] = [
    { conversation_id: 'c-kai', type: 'dm', title: 'Kai', other_user_id: 'u-kai', avatar_url: 'img-kai', last: ago(2), unread: 7, mentions: 0 },
    { conversation_id: 'c-raid', type: 'group', title: 'Raid squad', avatar_url: 'img-crew', last: ago(3), unread: 18, mentions: 2 },
    { conversation_id: 'c-zoe', type: 'dm', title: 'Zoe', other_user_id: 'u-zoe', avatar_url: 'img-zoe', last: ago(9), unread: 2, mentions: 1 },
    { conversation_id: 'c-eli', type: 'dm', title: 'Eli', other_user_id: 'u-eli', avatar_url: 'img-eli', last: ago(40), unread: 1, mentions: 0 },
];
const BUSY_CALLS: Call[] = [
    { id: 'call-lounge', kind: 'voice', server_id: 'S-neon', channel_id: 'ch-lounge', name: 'Lounge', people: ['u-mira', 'u-jun', 'u-zoe', 'p-kit', 'p-quinn', 'p-ash'], startedMin: 52, sharing: true },
    { id: 'call-raid', kind: 'voice', server_id: 'S-synth', channel_id: 'ch-raid', name: 'Jam Room', people: ['u-kai', 'u-omar', 'p-vex', 'p-lou', 'p-ty', 'p-mo', 'p-pip', 'p-ren'], startedMin: 24, camera: true },
    { id: 'call-standup', kind: 'huddle', server_id: 'S-design', channel_id: 'ch-calls', name: 'Standup', people: ['p-rae', 'p-ola', 'p-bo', 'p-cy'], startedMin: 6 },
    { id: 'call-board', kind: 'voice', server_id: 'S-board', channel_id: 'ch-table', name: 'Table 2', people: ['u-bea', 'p-gus', 'p-ivy'], startedMin: 71 },
    { id: 'call-maker', kind: 'huddle', server_id: 'S-maker', channel_id: 'ch-mk', name: 'Show and tell', people: ['p-dex', 'p-fay'], startedMin: 3, sharing: true },
    { id: 'call-town', kind: 'voice', server_id: 'S-official', channel_id: 'ch-town', name: 'Town Hall', people: ['p-host', 'p-a1', 'p-a2', 'p-a3', 'p-a4', 'p-a5', 'p-a6', 'p-a7', 'p-a8', 'p-a9', 'p-a10', 'p-a11'], startedMin: 18 },
];
Object.assign(OTHER_NAMES, { 'p-ash': 'Ash', 'p-vex': 'Vex', 'p-lou': 'Lou', 'p-ty': 'Ty', 'p-mo': 'Mo', 'p-pip': 'Pip', 'p-ren': 'Ren', 'p-cy': 'Cy', 'p-gus': 'Gus', 'p-ivy': 'Ivy', 'p-dex': 'Dex', 'p-fay': 'Fay', 'p-host': 'Cipherline team' });
const quietServers = SERVERS.map(s => ({ ...s, unread: 0, mentions: 0 }));
const quietConvs = CONVS.map(c => ({ ...c, unread: 0, mentions: 0 }));
const quietFriends = FRIENDS.map(f => ['u-mira', 'u-ava'].includes(f.user_id) ? { ...f, game: undefined, listening: undefined, say: undefined, status: f.user_id === 'u-ava' ? 'away' as const : 'online' as const } : { ...f, status: 'offline' as const, game: undefined, listening: undefined, say: undefined });
const busyServers = [...SERVERS.map(s => s.server_id === 'S-neon' ? { ...s, unread: 44, mentions: 3 } : s.server_id === 'S-official' ? { ...s, unread: 120, mentions: 0 } : s.server_id === 'S-maker' ? { ...s, unread: 6 } : s), ...EXTRA_SERVERS];
const busyConvs = [...CONVS.map(c => c.conversation_id === 'c-priya' ? { ...c, unread: 4, mentions: 0 } : c.conversation_id === 'c-jun' ? { ...c, unread: 2, mentions: 1, last: ago(12) } : c), ...EXTRA_CONVS];
const busyFriends = [...FRIENDS.map(f => ['u-leo', 'u-noor'].includes(f.user_id) ? { ...f, status: 'online' as const } : f), ...EXTRA_FRIENDS];
const OFFICIAL = SERVERS.filter(s => s.server_id === 'S-official').map(s => ({ ...s, unread: 3 }));

export const world =
    STATE === 'fresh' ? { friends: [] as Friend[], convs: [] as Conv[], servers: [] as Server[], calls: [] as Call[] }
    : STATE === 'official' ? { friends: [{ ...FRIENDS[0] }], convs: [{ ...CONVS[0], unread: 1, mentions: 0 }], servers: OFFICIAL, calls: [] as Call[] }
    : STATE === 'quiet' ? { friends: quietFriends, convs: quietConvs, servers: quietServers, calls: [] as Call[] }
    : STATE === 'busy' ? { friends: busyFriends, convs: busyConvs, servers: busyServers, calls: BUSY_CALLS }
    : { friends: FRIENDS, convs: CONVS, servers: SERVERS, calls: CALLS };
export const friendById = new Map([...FRIENDS, ...EXTRA_FRIENDS].map(f => [f.user_id, world.friends.find(w => w.user_id === f.user_id) ?? f]));
export const serverById = new Map([...SERVERS, ...EXTRA_SERVERS].map(s => [s.server_id, world.servers.find(w => w.server_id === s.server_id) ?? s]));
