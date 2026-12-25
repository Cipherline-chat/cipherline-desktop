/* eslint-disable -- harness, not shipped */
/**
 * The invite dialog and the live room card (contract §19.4), with made-up people, some with pictures, long names and
 * 300 channels. REAL: InviteDialog, MiniappCardView, RoomInviteCard, AppLinkChip and everything they call. Faked: REST
 * (axios adapter), the platform host's open, avatar decryption.
 *
 *   ?scene=invite|cards   ?theme=dark|light   ?broken=1 (the overflow check's control)
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import { Miniapps, Permissions } from '@cipherline/shared';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import { applyTheme } from '../src/theme/engine';
import { resolveTheme } from '../src/theme/themes';
import { ToastProvider } from '../src/contexts/ToastContext';
import { setMiniappsHostForTests } from '../src/miniapps/host';
import { setMiniappsIdentity } from '../src/miniapps/runtime/records';
import { registerMentionsLinks } from '../src/miniapps/mentions/host';
import { registerMiniappCardSender } from '../src/miniapps/cards/sendCard';
import { InviteDialogHost } from '../src/miniapps/cards/InviteDialog';
import { openCardDialog, rememberChannel } from '../src/miniapps/cards/postDialogState';
import { MiniappCardView } from '../src/miniapps/cards/MiniappCardView';
import { AppLinkChip } from '../src/miniapps/cards/AppLinkChip';

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'invite';
applyTheme(resolveTheme(q.get('theme') === 'light' ? 'light' : 'dark'));
document.body.style.background = 'var(--cl-abyss)';
if (q.get('broken') === '1') {
    const st = document.createElement('style');
    st.textContent = '.mapp-invite-row{min-width:900px!important} .mapp-room{min-width:900px!important;max-width:none!important}';
    document.head.appendChild(st);
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVER = U(1), CH = U(2), INSTALL = U(3), ME = U(7), DEVICE = U(8), OTHER = U(9);
const person = (i: number) => U(100 + i);
const NAMES = ['Robin', 'Sam', 'Priyanka Venkataraghavan-Oyelaran the Second of Her Name', 'Kai', 'Mo', 'Lee', 'Alex', 'Jordan', 'Noor', 'Ines'];
const friends = Array.from({ length: 40 }, (_, i) => ({ userId: person(i), name: i < NAMES.length ? NAMES[i] : `friend_${i}`, avatarId: i % 3 === 0 ? null : `pic-${i}` }));
const see = String(Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES);
const chan = (server: string, n: number, name: string) => ({ channel_id: U(1000 + n), server_id: server, kind: 'text', name, topic: null, position: n, parent_category_id: null, my_permissions: see });
const mine = [chan(SERVER, 0, 'general'), chan(SERVER, 1, 'movie-nights'), chan(SERVER, 2, 'a-very-long-channel-name-that-goes-on-and-on-about-weekend-tournament-planning-and-signups'),
    ...Array.from({ length: 297 }, (_, i) => chan(SERVER, 3 + i, `channel-${i + 1}`))];
const theirs = [chan(OTHER, 500, 'lounge'), chan(OTHER, 501, 'off-topic')];
rememberChannel(SERVER, mine[1].channel_id);

const sent: string[] = [];
registerMentionsLinks({
    channels: (s) => (s === SERVER ? mine : s === OTHER ? theirs : []) as any,
    openChannel: () => true,
    openProfile: () => undefined,
    findApp: (id) => (id === INSTALL ? { serverId: SERVER, serverName: 'Friday Film Club', channelId: CH, appId: 'cl.watchparty', name: 'Watch Party' } : null),
    servers: () => [{ serverId: SERVER, name: 'Friday Film Club' }, { serverId: OTHER, name: 'The Extremely Long Named Speedrunning Community (official, EU and NA)' }],
    friends: () => friends,
    conversations: () => [
        { id: U(2000), title: 'Robin', group: false, otherUserId: person(0), avatarId: null },
        { id: U(2001), title: 'Sam', group: false, otherUserId: person(1), avatarId: 'pic-1' },
        { id: U(2002), title: 'Weekend crew', group: true, avatarId: 'pic-group' },
        { id: U(2003), title: 'Book club and also the people who only come for the snacks', group: true, avatarId: null },
    ],
    ensureDm: async () => U(2100),
    sendToConversation: async (id) => {
        if (id === U(2002)) return new Promise<boolean>(() => {}); // stays "sending"
        sent.push(id);
        return id !== U(2003); // the long group fails
    },
    makeInvite: async () => 'abc123',
});
registerMiniappCardSender({ token: 't', userId: ME, deviceId: DEVICE, onSent: () => {} });
setMiniappsIdentity({ userId: ME, deviceId: DEVICE });
(window as any).electronAPI = { encryptChannelMessage: async () => ({ epoch: 1, nonce_b64: 'bg==', ciphertext_b64: 'Yw==', signature_b64: 'cw==' }), getLatestChannelEpoch: async () => 1 };
setMiniappsHostForTests({ open: async (_c: unknown, s: { ciphertext_b64: string }) => ({ type: 'cl.room', body: JSON.parse(decodeURIComponent(escape(atob(s.ciphertext_b64)))) }) } as any);

// ── rooms ───────────────────────────────────────────────────────────────────
const code = 'abcdefghijklmnopqrstuv';
const sealed = (body: unknown) => ({ author_user_id: person(0), author_device_id: U(50), client_event_id: U(60), epoch: 1, nonce: 'bg==', ct: btoa(unescape(encodeURIComponent(JSON.stringify(body)))), sig: JSON.stringify(body).length.toString(36) + btoa(unescape(encodeURIComponent(JSON.stringify(body)))).slice(0, 24) });
const row = (sid: string, over: Record<string, unknown>, card: unknown) => ({
    session_id: sid, install_id: INSTALL, created_by: person(0), join: 'open', max_members: 8, members: 5, here: 3, faces: [person(1), person(2), person(3), person(4), person(5)],
    me: 'none', can_manage: false, code: null, card: sealed(card), created_at: '2026-12-23T00:00:00Z', active_at: '2026-12-23T00:00:00Z', ...over,
});
const R = { live: U(3001), full: U(3002), mine: U(3003), over: U(3004), stale: U(3005), removed: U(3006), slow: U(3007) };
const rooms: Record<string, unknown> = {
    [R.live]: row(R.live, {}, { title: 'Movie night: the director’s cut of a film with a remarkably long title indeed', subtitle: 'Now playing: part two, with commentary from everybody at once' }),
    [R.full]: row(R.full, { max_members: 5 }, { title: 'Ranked five-stack', subtitle: 'Waiting on nobody' }),
    [R.mine]: row(R.mine, { me: 'member', join: 'invite', code, members: 12, here: 7 }, { title: 'Crew only rehearsal', subtitle: 'Scene 4' }),
    [R.over]: { session_id: R.over, install_id: INSTALL, ended: true },
    [R.removed]: row(R.removed, { join: 'invite' }, { title: 'Private table', subtitle: 'Chess' }),
};
const ok = (config: any, data: unknown, status = 200) => Promise.resolve({ data, status, statusText: '', headers: {}, config });
const fail = (config: any, status: number, error?: string) => Promise.reject(Object.assign(new Error('x'), { isAxiosError: true, config, response: { status, data: { message: error, code: error } } }));
axios.defaults.adapter = async (config: any) => {
    const url = String(config.url), method = config.method;
    let m;
    if ((m = url.match(/\/miniapps\/rooms\/([^/]+)\/join$/))) return fail(config, 403, 'MINIAPP_ROOM_CLOSED');
    if ((m = url.match(/\/miniapps\/rooms\/([^/?]+)$/))) {
        if (m[1] === R.slow) return new Promise(() => {});
        return rooms[m[1]] ? ok(config, rooms[m[1]]) : fail(config, 404);
    }
    if (url.includes('/identity_keys/batch')) return fail(config, 404);
    if (url.includes('/identity_keys')) return ok(config, [{ device_id: U(50), identity_key_pub_b64: 'cHVi' }]);
    if (url.includes('/members') && url.includes('/miniapps/')) {
        const ids = String(config.params?.ids ?? '').split(',').filter(Boolean);
        return ok(config, { members: ids.map((id, i) => ({ user_id: id, app_user_id: `aaaaaaaaaaaaaaaaaaaaaaaa${'bcdefghijk'[i % 10]}a`, name: 'x', avatar_url: `pic-${id.slice(-2)}` })) });
    }
    if (url.match(/\/servers\/[^/]+\/members\/page$/)) return fail(config, 404);
    if (url.match(/\/servers\/[^/]+\/members$/)) return ok(config, friends.slice(0, 30).map(f => ({ user_id: f.userId, username: f.name, nickname: null, avatar_url: f.avatarId, role_ids: [] })));
    if (url.match(/\/servers\/[^/]+\/roles$/)) return ok(config, []);
    if (url.match(/\/channels\/[^/]+\/messages$/)) return url.includes(mine[0].channel_id) || !url.includes(U(1005)) ? ok(config, { id: U(9000), created_at: new Date().toISOString() }) : fail(config, 403);
    if (url.includes('/releases/')) return ok(config, { release_id: U(70), app_id: 'cl.watchparty', manifest: { name: 'Watch Party', actions: [], capabilities: [] } });
    if (url.includes('/miniapps/installs/')) return ok(config, { install_id: INSTALL, app_id: 'cl.watchparty', release_id: U(70), channel_id: CH, capabilities: [], settings: {}, actions: [], can_manage: false });
    return fail(config, 404);
};

const card = (room: string | null, extra: Record<string, unknown> = {}) => ({
    type: 'miniapp_card', install_id: INSTALL, app_id: 'cl.watchparty', title: 'Join my watch party', body: 'Movie night',
    button: { label: 'Join', payload: room ? JSON.stringify(Miniapps.roomInvitePayload({ room, code })) : '{}' }, ...extra,
});
const link = Miniapps.buildAppLink(INSTALL, 'Crew only rehearsal', Miniapps.roomInvitePayload({ room: R.mine, code }));

const Msg: React.FC<{ who: string; children: React.ReactNode }> = ({ who, children }) => (
    <div style={{ padding: '6px 16px', minWidth: 0 }} data-msg={who}>
        <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--cl-muted)' }}>{who}</div>
        {children}
    </div>
);

createRoot(document.getElementById('root')!).render(
    <ToastProvider>
        <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', overflow: 'hidden' }}>
            <div style={{ width: 72, flexShrink: 0, background: 'var(--cl-abyss)' }} />
            <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep)', padding: 12, fontWeight: 800 }}>Friday Film Club</div>
            <div id="chat" style={{ flex: 1, minWidth: 0, overflowY: 'auto', overflowX: 'hidden', background: 'var(--cl-abyss)', paddingBottom: 24 }}>
                {scene === 'cards' && <>
                    <Msg who="live"><MiniappCardView content={card(R.live)} serverId={SERVER} /></Msg>
                    <Msg who="mine (link)"><AppLinkChip url={link} token="t" currentServerId={SERVER} /></Msg>
                    <Msg who="full"><MiniappCardView content={card(R.full)} serverId={SERVER} /></Msg>
                    <Msg who="removed"><MiniappCardView content={card(R.removed)} serverId={SERVER} /></Msg>
                    <Msg who="over"><MiniappCardView content={card(R.over)} serverId={SERVER} /></Msg>
                    <Msg who="stale"><MiniappCardView content={card(R.stale)} serverId={SERVER} /></Msg>
                    <Msg who="loading"><MiniappCardView content={card(R.slow)} serverId={SERVER} /></Msg>
                    <Msg who="outsider"><MiniappCardView content={card(R.live, { server_id: U(99), install_id: U(98) })} serverId={null} /></Msg>
                </>}
            </div>
            <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep)' }} />
        </div>
        <InviteDialogHost />
    </ToastProvider>,
);
(async () => {
    if (scene === 'invite') {
        const payload = Miniapps.roomInvitePayload({ room: R.live, code });
        await openCardDialog({
            serverId: SERVER, appChannelId: CH, appName: 'Watch Party', owner: {}, link: Miniapps.buildAppLink(INSTALL, 'Movie night', payload),
            card: { type: 'miniapp_card', install_id: INSTALL, app_id: 'cl.watchparty', title: 'Movie night: the director’s cut of a film with a remarkably long title indeed', body: 'Now playing: part two, with commentary from everybody at once', button: { label: 'Join', payload: JSON.stringify(payload) } } as any,
        });
    }
    (window as any).__ready = true;
})();
