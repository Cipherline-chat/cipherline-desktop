/* eslint-disable -- harness, not shipped */
/**
 * Every invite the desktop draws, in every state, with the REAL components: the server invite in chat
 * (ServerInviteEmbed), the app room invite and the generic app card (MiniappCardView / RoomInviteCard), the app card
 * in a DM for someone outside the server, the invite dialog (InviteDialog) and the join window (InvitePreviewModal).
 * All API answers are an in-page axios adapter; pictures are made here. Nothing leaves the page.
 *
 *   ?theme=dark|light|hc   ?w=<chat column px>   ?dir=rtl   ?density=compact
 *   ?only=server|room|card|five|data|dm   ?dialog=invite|join   ?offline=1
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/layout-drift.css';
import '../src/styles/readability.css';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { ToastProvider } from '../src/contexts/ToastContext';
import { ServerInviteEmbed } from '../src/components/server/ServerInviteEmbed';
import InvitePreviewModal from '../src/components/server/JoinServerModal';
import { encode } from '../../../packages/miniapps-builtin/partynight/src/ink/codec';
import { MiniappCardView } from '../src/miniapps/cards/MiniappCardView';
import { InviteDialogHost } from '../src/miniapps/cards/InviteDialog';
import { openCardDialog } from '../src/miniapps/cards/postDialogState';
import { registerMentionsLinks } from '../src/miniapps/mentions/host';
import { registerMiniappCardSender } from '../src/miniapps/cards/sendCard';
import { SAMPLE_GIF } from './a11y-motion-sample-gif';
import { setMiniappsHostForTests } from '../src/miniapps/host';
import secureLocalStore from '../src/utils/secureLocalStore';
import { consentKey } from '../src/miniapps/media/youtubeConsent';
import { setMiniappsIdentity } from '../src/miniapps/runtime/records';

const q = new URLSearchParams(location.search);
const theme = q.get('theme') ?? 'dark';
applyTheme((THEMES as any)[theme] ?? THEMES.dark);
document.body.style.background = 'var(--cl-abyss)';
if (q.get('dir') === 'rtl') document.documentElement.dir = 'rtl';
if (q.get('density') === 'compact') document.documentElement.setAttribute('data-a11y-density', 'compact');
if (q.get('offline') === '1') Object.defineProperty(navigator, 'onLine', { get: () => false });
const rtl = q.get('dir') === 'rtl';

// ── pictures ────────────────────────────────────────────────────────────────
function paint(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): string {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d')!); return c.toDataURL('image/png');
}
const face = (bg: string, l: string) => paint(64, 64, x => { x.fillStyle = bg; x.fillRect(0, 0, 64, 64); x.fillStyle = '#10131a'; x.font = '700 32px sans-serif'; x.textAlign = 'center'; x.fillText(l, 32, 43); });
const banner = paint(600, 240, x => {
    x.fillStyle = '#21405c'; x.fillRect(0, 0, 600, 240);
    for (let i = 0; i < 9; i++) { x.fillStyle = i % 2 ? '#2f6f7e' : '#e0a458'; x.beginPath(); x.arc(40 + i * 70, 190 - (i % 3) * 30, 34, 0, 7); x.fill(); }
    x.fillStyle = '#12263a'; x.fillRect(0, 180, 600, 60);
});
const owl = paint(128, 128, x => { x.fillStyle = '#17324d'; x.fillRect(0, 0, 128, 128); x.fillStyle = '#f4d9a0'; for (const cx of [44, 84]) { x.beginPath(); x.arc(cx, 58, 19, 0, 7); x.fill(); } x.fillStyle = '#17324d'; for (const cx of [44, 84]) { x.beginPath(); x.arc(cx, 58, 8, 0, 7); x.fill(); } x.fillStyle = '#e0a458'; x.beginPath(); x.moveTo(54, 80); x.lineTo(74, 80); x.lineTo(64, 96); x.fill(); });
const still = paint(128, 128, x => { x.fillStyle = '#3a2f63'; x.fillRect(0, 0, 128, 128); x.fillStyle = '#f2c14e'; x.beginPath(); x.arc(64, 64, 36, 0, 7); x.fill(); });
window.__art = { gif: SAMPLE_GIF, banner, still, owl, u1: face('#7bd3b2', 'M'), u2: face('#e8a0bf', 'J'), u3: face('#9db8f2', 'R'), u4: face('#e6c474', 'T') };

// The preview's quiet retries (2 s, 5 s, 12 s) pass at once, so "could not load" is there to be shot.
const later = window.setTimeout.bind(window);
(window as any).setTimeout = (fn: any, ms?: number, ...a: any[]) => later(fn, ms === 2000 || ms === 5000 || ms === 12000 ? 20 : ms, ...a);

// ── the party's picture: fetched like the app does (net:fetch-binary), painted here ──
setMiniappsHostForTests({} as any);
// The reader of these cards has turned videos on for this server, except with `?youtube=off`.
setMiniappsIdentity({ userId: 'me', deviceId: 'd' });
const stored = (secureLocalStore as any).getItem.bind(secureLocalStore);
(secureLocalStore as any).getItem = (k: string) => {
    if (k === 'cipherline_privacy_settings' && q.get('previews') === 'off') return '{"imageAutoLoad":"never"}';
    if (k === consentKey('me')) return JSON.stringify({ servers: q.get('youtube') === 'off' ? [] : ['s-mine'] });
    return stored(k);
};
const still16 = (bg: string, fg: string, label: string) => paint(480, 360, x => {
    x.fillStyle = '#000'; x.fillRect(0, 0, 480, 360); x.fillStyle = bg; x.fillRect(0, 45, 480, 270);
    x.fillStyle = fg; x.beginPath(); x.arc(150, 190, 70, 0, 7); x.fill(); x.fillStyle = '#fff'; x.font = '700 36px sans-serif'; x.fillText(label, 240, 120);
});
const THUMBS: Record<string, string> = { aqz000BunnY: still16('#5a9bd4', '#f4f1e8', 'Video one'), dQw000Sintel: still16('#7a3b5d', '#f2c14e', 'Video two'), Sintel00002: still16('#7a3b5d', '#f2c14e', 'Video two') };
(window as any).electronAPI = {
    fetchBinary: async (url: string) => {
        const data = THUMBS[/vi\/([^/]+)\//.exec(url)?.[1] ?? ''];
        if (!data) throw new Error('no picture');
        return { b64: data.split(',')[1], mimeType: 'image/png' };
    },
};
const partyCard = (youtube: string | null, subtitle: string) => ({ title: 'x', subtitle, ...(youtube ? { data: { video: { youtube } } } : {}) });
(window as any).__changeVideo = () => { ROOMS.live.card = { ...partyCard('Sintel00002', 'Sintel'), title: "Maya's movie night" }; };

// ── fake API ────────────────────────────────────────────────────────────────
const NEON = { server_id: 's-neon', server_name: rtl ? 'حديقة الأضواء' : 'Neon Garden', server_description: rtl ? 'أمسيات أفلام ولعب جماعي كل أسبوع.' : 'Weekly movie nights and co-op games.', server_icon: 'gif', server_icon_key_b64: 'k', server_icon_nonce_b64: 'n', server_banner: 'banner', server_banner_key_b64: 'k', server_banner_nonce_b64: 'n', member_count: 1284, expires_at: new Date(Date.now() + 6.5 * 86400000).toISOString(), uses: 1, max_uses: 25 };
const bare = { server_banner: null, server_banner_key_b64: null, server_banner_nonce_b64: null, server_icon: null, server_description: null, expires_at: null, max_uses: null };
const PREVIEWS: Record<string, any> = {
    LIVE: NEON,
    STILL: { ...NEON, ...bare, server_id: 's-still', server_name: 'Pixel Foundry', server_icon: 'still', server_description: 'Pixel art, feedback Fridays.', member_count: 214 },
    PLAIN: { ...NEON, ...bare, server_id: 's-plain', server_name: 'Book Club', member_count: 9 },
    LONG: { ...NEON, ...bare, server_id: 's-long', server_name: 'The Extraordinarily Long-Named Society for Late Night Speedrunning and Snacks', server_description: 'A very long description that goes on and on about everything we do here, including speedruns, snacks, and arguing about which route is faster.', member_count: 1234567 },
    JOINED: { ...NEON, server_id: 's-mine', server_name: 'Night Owls', server_icon: 'owl' },
    MINE: { ...NEON, ...bare, server_id: 's-mine', server_name: 'Night Owls', server_icon: 'owl', member_count: 42 },
};
const room = (over: any = {}) => ({ session_id: 'r', install_id: 'i1', created_by: 'u1', join: 'open', max_members: 8, members: 5, here: 3, faces: ['u1', 'u2', 'u3'], me: 'none', can_manage: false, code: null, card: null, ...over });
const ROOMS: Record<string, any> = {
    idle: room({ card: { title: 'Quiet corner', subtitle: '' } }),
    live: room({ card: { title: "Maya's movie night", subtitle: 'Big Buck Bunny', data: { video: { youtube: 'aqz000BunnY' } } } }), full: room({ members: 8, here: 8, faces: ['u1', 'u2', 'u3', 'u4', 'u1', 'u2'] }), mine: room({ me: 'member' }),
    empty: room({ members: 1, here: 0, faces: [] }), lock: room({ join: 'invite', max_members: 100, members: 12, here: 4 }),
    chessroom: room({ install_id: 'i2', max_members: 2, members: 1, here: 1, faces: ['u1'], card: { title: "Maya's chess table", subtitle: 'Waiting for one more', data: { g: 'chess' } } }),
    ended: { ended: true, session_id: 'ended' }, other: room({ install_id: 'zzz' }), long: room(), rtl: room(),
};
axios.defaults.adapter = async (cfg: any) => {
    const url = String(cfg.url);
    const ok = (data: any) => ({ data, status: 200, statusText: 'OK', headers: {}, config: cfg });
    const no = (status: number) => Promise.reject(Object.assign(new Error('http ' + status), { isAxiosError: true, config: cfg, response: { status, data: {}, headers: {} } }));
    let m = /\/invites\/([^/]+)\/preview/.exec(url);
    if (m) { if (m[1] === 'LOAD') return new Promise(() => {}); if (m[1] === 'DEAD') return no(404); if (m[1] === 'ERR') return no(500); return PREVIEWS[m[1]] ? ok(PREVIEWS[m[1]]) : no(404); }
    m = /\/miniapps\/rooms\/([^/]+)\/lookup/.exec(url);
    if (m) { m[1] = m[1].replace(/^room-|-0001$/g, ''); if (m[1] === 'loading') return new Promise(() => {}); if (m[1] === 'offline') return no(500); return ok(ROOMS[m[1]] ?? room()); }
    if (/\/accept/.test(url)) return new Promise(() => {});
    return no(404);
};

registerMiniappCardSender({ token: 't', userId: 'me', deviceId: 'd', onSent: () => {} });
const INSTALLS: Record<string, any> = { i1: { appId: 'cl.watchparty', name: 'Watch Party' }, i2: { appId: 'cl.boardnight', name: 'Board Night' } };
const icon = { attachmentId: 'owl', keyB64: 'k', nonceB64: 'n' };
const SERVERS = [
    { serverId: 's-mine', name: rtl ? 'بوم الليل' : 'Night Owls', icon },
    { serverId: 's-still', name: 'Pixel Foundry', icon: { attachmentId: 'still', keyB64: 'k', nonceB64: 'n' } },
    { serverId: 's-plain', name: 'Book Club', icon: null },
    { serverId: 's-long', name: 'The Extraordinarily Long-Named Society for Late Night Speedrunning', icon: null },
];
const CHANNELS = SERVERS.flatMap((s, i) => [i === 0 ? 'movie-night' : 'general', i === 3 ? 'where-we-argue-about-which-route-is-faster-every-single-week' : 'game-night', 'clips'].map((name, j) => (
    { channel_id: j === 0 && i === 0 ? 'c' : `${s.serverId}-${j}`, server_id: s.serverId, kind: 'text', name, position: j, my_permissions: undefined })));
registerMentionsLinks({
    channels: (sid: string) => CHANNELS.filter(c => c.server_id === sid), openChannel: () => true, openProfile: () => {},
    findApp: (id: string) => (INSTALLS[id] ? { serverId: 's-mine', serverName: rtl ? 'بوم الليل' : 'Night Owls', channelId: 'c', ...INSTALLS[id] } : null),
    servers: () => SERVERS,
    sendToConversation: async () => true,
    friends: () => ['u1', 'u2', 'u3', 'u4'].map(u => ({ userId: u, name: u, avatarId: u })),
    conversations: () => [{ id: 'c1', title: 'Maya', group: false, otherUserId: 'u1', avatarId: 'u1' }],
} as any);

const roomCard = (r: string, title: string, install = 'i1') => ({ type: 'miniapp_card', install_id: install, app_id: INSTALLS[install]?.appId ?? 'cl.watchparty', session_id: `room-${r}-0001`, title, body: 'Watching: Big Buck Bunny', button: { label: 'Join', payload: JSON.stringify({ $room: `room-${r}-0001`, c: 'ABCDEFGHJKMNPQRSTUVWXYZ234' }) }, server_id: 's-mine' });
const embed = (code: string, mine = false) => <ServerInviteEmbed code={code} token="t" mine={mine} servers={[{ server_id: 's-mine' } as any]} onJoin={() => {}} />;
const today = Math.floor((Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000);
const five = (ago: number, rows: string[], streak: number, lang = 'en') => ({ type: 'miniapp_card', install_id: 'i2', app_id: 'cl.wordnight', title: 'Daily word #11', body: 'Solved in 4 of 6, streak 4. Dec 24, English.', button: { label: "Play today's word", payload: '{"d":1}' }, server_id: 's-mine', data: { kind: 'five', day: today - ago, no: today - ago - 20800, lang, rows, streak } });
const who = (name = 'Robin', mine = false) => ({ player: { name, mine, avatar: <img src={(window as any).__art.owl} alt="" style={{ borderRadius: '50%' }} /> } });
const stroke = (colour: string, size: number, pts: Array<[number, number]>) => `s${colour}${size}${encode(pts, null)}`;
const ring = (cx: number, cy: number, r: number): Array<[number, number]> => Array.from({ length: 33 }, (_, i) => [Math.round(cx + r * Math.cos((i / 32) * Math.PI * 2)), Math.round(cy + r * Math.sin((i / 32) * Math.PI * 2))]);
const SKETCH = [
    stroke('a', 2, [[220, 500], [800, 500], [700, 640], [320, 640], [220, 500]]), `fc${encode([[500, 560]], null)}`,
    stroke('a', 2, [[500, 500], [500, 130]]), stroke('a', 2, [[512, 150], [760, 440], [512, 440], [512, 150]]), `fd${encode([[580, 380]], null)}`,
    stroke('f', 3, ring(180, 170, 70)), `ff${encode([[180, 170]], null)}`,
    stroke('j', 3, [[60, 690], [180, 660], [300, 700], [430, 660], [560, 700], [690, 660], [820, 700], [960, 665]]),
];
const card = (content: any, serverId: string | null = 's-mine', extra: any = {}) => <MiniappCardView {...extra} content={content} serverId={serverId} renderInvite={(code: string, app?: any) => <ServerInviteEmbed code={code} token="t" servers={[]} onJoin={() => {}} {...({ app } as any)} />} />;

const ROWS: Array<[string, string, React.ReactNode]> = [
    ['server', 'live, animated icon + banner', embed('LIVE')],
    ['server', 'still icon', embed('STILL')],
    ['server', 'no icon, no description', embed('PLAIN')],
    ['server', 'long name, huge server', embed('LONG')],
    ['server', 'already in it', embed('JOINED')],
    ['server', 'sent by me', embed('MINE', true)],
    ['server', 'loading', embed('LOAD')],
    ['server', 'expired', embed('DEAD')],
    ['server', 'could not load', embed('ERR')],
    ['room', 'live', card(roomCard('live', rtl ? 'أمسية الأفلام' : "Maya's movie night"))],
    ['room', 'already in it', card(roomCard('mine', 'Friday double feature'))],
    ['room', 'full', card(roomCard('full', 'Speedrun marathon'))],
    ['room', 'invite only, nobody here', card(roomCard('empty', 'Quiet corner'))],
    ['room', 'long title', card(roomCard('long', 'The one where we finally watch all nine of the extended editions back to back'))],
    ['room', 'nothing playing', card(roomCard('idle', 'Waiting for a video'))],
    ['room', 'loading', card(roomCard('loading', "Maya's movie night"))],
    ['room', 'closed', card(roomCard('ended', 'Last week'))],
    ['room', 'invite replaced', card(roomCard('other', 'Old link'))],
    ['room', 'could not reach it', card(roomCard('offline', 'Offline party'))],
    ['card', 'generic app card', card({ type: 'miniapp_card', install_id: 'i2', app_id: 'cl.boardnight', session_id: 'g1', title: 'Join my game in Board Night', body: 'Checkers. One seat open.', button: { label: 'Join game', payload: '{}' }, server_id: 's-mine' })],
    ['five', 'today, solved', card(five(0, ['00100', '01002', '20210', '22222'], 4), 's-mine', who())],
    ['five', 'one row', card(five(0, ['22222'], 1), 's-mine', who('Sam'))],
    ['five', 'six rows, not solved', card(five(0, ['00000', '01000', '00210', '20200', '22020', '22202'], 0), 's-mine', who('Somebody with a very long display name indeed'))],
    ['five', 'mine, played', card(five(0, ['00100', '22222'], 12), 's-mine', who('Maya', true))],
    ['five', 'yesterday', card(five(1, ['10010', '02200', '22222'], 3), 's-mine', who())],
    ['five', 'older, other language', card(five(9, ['00000', '22222'], 0, 'de'), 's-mine', who())],
    ['five', 'data a newer app wrote', card({ ...five(0, ['22222'], 1), data: { kind: 'six' } }, 's-mine', who())],
    ['five', 'a page with a picture', card({ type: 'miniapp_card', install_id: 'i2', app_id: 'cl.kiosk', title: 'Lunch menu, week 52', body: 'A page in this server\u2019s Kiosk.', image: 'file1', button: { label: 'Open page', payload: '{}' }, server_id: 's-mine' }, 's-mine', { picture: <img src={(window as any).__art.banner} alt="" style={{ display: 'block', width: '100%', aspectRatio: '16/9', objectFit: 'cover' }} /> })],
    ['five', 'a finished drawing', card({ type: 'miniapp_card', install_id: 'i2', app_id: 'cl.partynight', title: '\u201cboat\u201d by Robin', body: 'A drawing. Open it to see it.', button: { label: 'See the drawing', payload: '{}' }, server_id: 's-mine', data: { kind: 'drawing', word: 'boat', by: 'Robin', ops: SKETCH } })],
    ['dm', 'outside the server, with invite', card({ ...roomCard('live', "Maya's movie night", 'i9'), app_id: 'cl.watchparty', server_id: 's-neon', invite: 'LIVE' }, null)],
    ['dm', 'outside the server, no invite', card({ ...roomCard('live', "Maya's movie night", 'i9'), server_id: 's-neon' }, null)],
];

const app = (id: string, app_id: string, title: string, body: string, label: string, data?: unknown, more: object = {}) =>
    card({ type: 'miniapp_card', install_id: id, app_id, title, body, button: { label, payload: '{}' }, server_id: 's-mine', ...(data ? { data } : {}), ...more });
const table = (art: string, game: string, seats = 2) => app('x1', 'cl.boardnight', 'Maya is looking for a game', `${game[0].toUpperCase()}${game.slice(1)}. Whoever sits down first plays.`, 'Sit down', { kind: 'table', art, seats });
const won = (art: string, game: string, style: string, cells: string) => app('x1', 'cl.boardnight', `Robin won at ${game}`, 'Against Maya. 14 moves.', 'Watch it again', { kind: 'result', art, board: { style, cells } });
const soon = new Date(); soon.setDate(soon.getDate() + 3); soon.setHours(19, 0, 0, 0);
ROWS.push(
    ...['chess', 'checkers', 'four', 'reversi', 'ludo', 'eights', 'fog', 'draw', 'odd', 'quiz', 'votes', 'race', 'crack', 'sudoku', 'ask', 'rush', 'table'].map((a, i): [string, string, React.ReactNode] => [i < 7 ? 'data' : 'arts', `looking for a game: ${a}`, table(a, a)]),
    ['data', 'result, chess', won('chess', 'Chess', 'chess', 'r.bqkb.rpppp.Qpp..n..n......p.....B.P...........PPPP.PPPRNB.K.NR')],
    ['data', 'result, checkers', won('checkers', 'Checkers', 'checkers', 'b.b..b....A.....a.....a..a.aa..a')],
    ['data', 'result, four in a row', won('four', 'Four in a Row', 'four', '.'.repeat(21) + '...a......ab.....aba....abbb.'.slice(0, 21))],
    ['data', 'result, reversi', won('reversi', 'Reversi', 'reversi', 'aaaaaaaaabbbbbbaabaabbaaabbaabaaabababaaabbbabaaaabbbaaa...aaaaa')],
    ['data', 'result, ludo (no board)', app('x1', 'cl.boardnight', 'Robin won at Ludo', 'Against Maya. Pieces home: 2, 4.', 'Open the games', { kind: 'result', art: 'ludo' })],
    ['data', 'result, points', app('x2', 'cl.partynight', 'Speed Quiz: Maya and Jo win', '1. Maya  420\n1. Jo  420', 'Play with us', { kind: 'result', art: 'quiz', players: [{ name: 'Maya', points: 420 }, { name: 'Jo', points: 420 }, { name: 'Somebody with a very long display name indeed', points: 90 }] })],
    ['data', 'event', app('x3', 'cl.calendar', 'Movie night and pizza', 'Fri, 7:00 PM · The clubhouse', 'Are you going?', { kind: 'event', start: soon.getTime(), end: soon.getTime() + 7200000, where: 'The clubhouse, second floor' })],
    ['data', 'event, whole day', app('x3', 'cl.calendar', 'Server birthday', 'All day', 'Are you going?', { kind: 'event', date: '2026-12-31' })],
    ['data', 'form', app('x4', 'cl.forms', 'Moderator application', 'Tell us a bit about yourself and when you are around.', 'Fill in', { kind: 'form', questions: 9, closes: Date.now() + 5 * 86400000 })],
    ['data', 'form for some people', app('x4', 'cl.forms', 'A form', 'Only some people can open it.', 'Open', { kind: 'form', limited: true })],
    ['data', 'forum post', app('x5', 'cl.forum', 'Which route is fastest through the second level?', 'I have tried the left path twenty times and the right one only twice, but the right one still wins. Am I missing a skip?', 'Read post', { kind: 'post', replies: 14 })],
    ['data', 'forum reply', app('x5', 'cl.forum', 'Which route is fastest?', 'Robin: Jump off the second ledge.', 'Read reply', { kind: 'post', replies: 1, by: 'Robin' })],
    ['data', 'verification', app('x6', 'cl.verification', 'Welcome to Night Owls', 'Answer two short questions to get in.', 'Get started', { kind: 'door' })],
    ['data', 'website with its picture', app('x7', 'cl.kiosk', 'Lunch menu', 'A page in this server\u2019s Kiosk.', 'Open page', undefined, { site: 'en.wikipedia.org', picture: { attachment_id: '0a1b2c3d-0000-4000-8000-000000000001', key: 'aw==', nonce: 'bg==', mime_type: 'image/jpeg', w: 1280, h: 720, size: 1000 } })],
    ['data', 'website, no picture', app('x7', 'cl.kiosk', 'Lunch menu', 'A page in this server\u2019s Kiosk.', 'Open page', undefined, { site: 'menu.example.org' })],
    ['data', 'game room', card(roomCard('chessroom', "Maya's chess table", 'i2'))],
);

const only = q.get('only');
const width = Number(q.get('w') ?? 720);
const dialog = q.get('dialog');
if (dialog === 'invite') {
    const c = roomCard('live', "Maya's movie night");
    void openCardDialog({ serverId: 's-mine', appChannelId: 'c', appName: 'Watch Party', card: c as any, link: 'https://cipherline.chat/app/i1#x', owner: {} });
}

createRoot(document.getElementById('root')!).render(
    <ToastProvider>
        {dialog === 'invite' ? <InviteDialogHost /> : dialog === 'join' ? (
            <InvitePreviewModal code="LIVE" token="t" servers={[]} onJoin={() => {}} onClose={() => {}} />
        ) : (
            <div id="chat" className="text-cl-text" style={{ width, maxWidth: '100%', background: 'var(--cl-deep)', padding: '8px 16px 24px', boxSizing: 'border-box', minHeight: '100vh' }}>
                {ROWS.filter(r => !only || only.split(',').includes(r[0])).map(([kind, label, node]) => (
                    <div className="cl-msg-row" key={kind + label} style={{ display: 'flex', gap: 12, marginTop: 12 }} data-scene={label}>
                        <div className="cl-msg-av" style={{ width: 40, height: 40, borderRadius: '50%', flex: 'none', overflow: 'hidden' }}><img src={window.__art!.u1} alt="" width="100%" /></div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 13, fontWeight: 700 }}>Maya <span style={{ color: 'var(--cl-faint)', fontWeight: 600, fontSize: 11 }}>{label}</span></div>
                            {node}
                        </div>
                    </div>
                ))}
            </div>
        )}
    </ToastProvider>,
);
