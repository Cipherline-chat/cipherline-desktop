/* eslint-disable react-refresh/only-export-components -- small helpers live beside the components they serve; hot reload of this file is not needed */
// In-chat apps harness (P5). The REAL miniapps UI (APPS rows, AppHeader, MiniappChannelView layouts, the right-panel
// claim, full screen, stopped notice, consent sheets, Server Settings → Built-in apps, a card in chat) inside a
// stand-in desktop shell, against a fake API (axios adapter) and a fake platform host that serves a stub app page.
//   ?scene=phone-nochat|phone-chat|phone-cards|phone-install|phone-settings: desktop, phone or both (one app of each).
//   ?scene=center|split|right|full|stopped|install|member|settings|gate|gate-minor|blocked|link|unrev-settings (apps-store S5)   &theme=light   &broken=1 (overflow negative control)
import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import axios, { type AxiosAdapter } from 'axios';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { ToastProvider } from '../src/contexts/ToastContext';
import { setMiniappsHostForTests, type MiniappsPlatformHost } from '../src/miniapps/host';
import { miniappsStore, useMiniapps } from '../src/miniapps/store';
import { MiniappFrameLayer } from '../src/miniapps/FrameLayer';
import { MiniappChannelView } from '../src/miniapps/ui/MiniappChannelView';
import { MiniappPanelChat, MiniappRightPanel } from '../src/miniapps/ui/MiniappRightPanel';
import { stagePlacement } from '../src/miniapps/stage';
import { AppChannelRow } from '../src/miniapps/ui/AppChannelRow';
import { ServerAppsPage as BuiltinAppsSection } from '../src/miniapps/ui/ServerAppsPage';
import { InstallConsentSheet, MemberConsentSheet } from '../src/miniapps/ui/consent';
import { AddFromLinkDialog } from '../src/miniapps/ui/unreviewed';
import { MiniappCardView, registerMiniappNavigator } from '../src/miniapps/cards/MiniappCardView';
import { setMiniappsIdentity } from '../src/miniapps/runtime/records';
import type { MiniappManifest } from '../src/miniapps/contract';
import { registerMentionsLinks, type MentionsLinks } from '../src/miniapps/mentions/host';
import { registerMiniappCardSender } from '../src/miniapps/cards/sendCard';
import { RoomInviteCard } from '../src/miniapps/cards/RoomInviteCard';
import { publishAppChats } from '../src/miniapps/appChat';

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'center';
const broken = q.has('broken');
engine.applyTheme(themes.resolveTheme(q.get('theme') === 'light' ? 'light' : 'dark'));

const SERVER = '11111111-1111-4111-8111-111111111111';
const ME = '22222222-2222-4222-8222-222222222222';
const IDS = { board: 'a0000000-0000-4000-8000-00000000000b', cal: 'a0000000-0000-4000-8000-00000000000c', watch: 'a0000000-0000-4000-8000-00000000000d', sound: 'a0000000-0000-4000-8000-00000000000e' };
const long = broken ? 'x'.repeat(400) : '';

const mf = (id: string, name: string, extra: Partial<MiniappManifest>): MiniappManifest => ({
    manifest_version: 1, id, name, version: '1.0.0', description: '', icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1,
    entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: ['center'], capabilities: ['members.names'], actions: [], ...extra,
});
const MANIFESTS: Record<string, MiniappManifest> = {
    board: mf('cl.boardnight', 'Table Flip', {
        description: 'Chess and checkers with the people in this channel. Play a private game or a table everyone can watch.',
        sessions: { shared: true, private: { min: 2, max: 2, spectators: true } }, layouts: ['center', 'split'],
        capabilities: ['members.names', 'chat.post_card', 'ui.fullscreen'],
        actions: [{ id: 'games.start', label: 'Start a game', default: 'everyone' }, { id: 'games.end_any', label: 'End anyone\'s game', default: 'managers', risky: true }],
        settings: [{ id: 'allow_spectators', label: 'Let people watch games', type: 'switch', default: true }],
    }),
    cal: mf('cl.calendar', 'Event Calendar', {
        description: 'Plan game nights and meetups. People say if they are going; everyone sees the same calendar.',
        layouts: ['split', 'right_panel', 'center'], capabilities: ['members.names', 'chat.post_card'],
        actions: [{ id: 'events.create', label: 'Add events', default: 'everyone' }, { id: 'events.edit_any', label: 'Change anyone\'s events', default: 'managers' }],
        settings: [{ id: 'week_start', label: 'Week starts on', type: 'choice', default: 'mon', choices: [{ id: 'mon', label: 'Monday' }, { id: 'sun', label: 'Sunday' }] }],
    }),
    watch: mf('cl.watchparty', 'Watch Party', {
        description: 'Watch YouTube together, in step, while you talk.', layouts: ['split', 'center'],
        capabilities: ['members.names', 'media.youtube', 'chat.post_card'], actions: [{ id: 'party.control', label: 'Play, pause and skip', default: 'everyone' }],
    }),
    sound: mf('cl.soundboard', 'Soundboard', {
        description: 'Short sounds everyone in a call can play.', layouts: ['right_panel'], capabilities: ['files', 'call.sound'],
        files: { accept: ['audio'], max_bytes: 1024 * 1024, upload_action: 'sounds.add', delete_any_action: 'sounds.remove_any', play_action: 'sounds.play' },
        actions: [{ id: 'sounds.add', label: 'Add sounds', default: 'managers' }, { id: 'sounds.remove_any', label: 'Remove anyone\'s sounds', default: 'managers', risky: true }, { id: 'sounds.play', label: 'Play sounds', default: 'everyone' }],
    }),
};
// Desktop, phone or both: one app of each kind, the third one phone only (with a chat in one scene).
const PHONES = scene.startsWith('phone-');
if (PHONES) {
    MANIFESTS.board = { ...MANIFESTS.board, platforms: ['desktop', 'phone'] };
    MANIFESTS.watch = mf('acme.buzzer', 'Pocket Buzzer', { description: 'A buzzer for quiz nights: everyone presses on their own phone.', platforms: ['phone'], capabilities: ['members.names', 'chat.post_card'], ...(scene === 'phone-chat' ? { chat: true } : {}) } as Partial<MiniappManifest>);
}
const INSTALLED = ['board', 'cal', 'watch'] as const;
const S5 = ['gate', 'gate-minor', 'blocked', 'link', 'unrev-settings'].includes(scene);
const TRUST = {
    tier: 'unreviewed', developer_name: 'Lumen Games' + long, developer_key: 'k'.repeat(43), key_fingerprint: '7F3A 91C2 0B4E', kind: 'connected',
    approved_domains: ['api.quizbowl.example.org', 'cdn.quizbowl.example.org'], minors_can_open: false, age_rating: '13+', viewer_adult: scene !== 'gate-minor',
};
const trustOf = (k: string) => (S5 && k === 'watch' ? TRUST : { tier: 'cipherline', kind: 'on_device', approved_domains: [], minors_can_open: true });
const keyOf = (installId: string) => (Object.entries(IDS).find(([, v]) => v === installId)?.[0] ?? 'board') as keyof typeof IDS;
const channelOf = (k: string) => `c0000000-0000-4000-8000-00000000000${k[0] === 'b' ? 'b' : k[0] === 'c' ? 'c' : k[0] === 'w' ? 'd' : 'e'}`;

// ── fake API ───────────────────────────────────────────────────────────────
const json = (data: unknown, config: Parameters<AxiosAdapter>[0]) => Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config });
axios.defaults.adapter = (async (config) => {
    const url = new URL(config.url ?? '', 'http://x');
    const p = url.pathname.replace(/^.*?\/v1/, '').replace(/^\/api/, '');
    let m: RegExpMatchArray | null;
    if (p.endsWith('/miniapps/me')) return json({ enabled: true, can_install: true }, config);
    if (p.endsWith('/miniapps/catalog')) return json({ apps: Object.entries(MANIFESTS).map(([k, x]) => ({ app_id: x.id, name: x.name, release_id: `rel-${k}`, version: x.version, bundle_hash: 'f'.repeat(32), platforms: x.platforms, capabilities: x.capabilities, description: x.description })) }, config);
    if ((m = p.match(/\/miniapps\/releases\/rel-(\w+)/))) return json({ release_id: `rel-${m[1]}`, app_id: MANIFESTS[m[1]].id, version: '1.0.0', bundle_hash: 'f'.repeat(32), manifest: MANIFESTS[m[1]] }, config);
    if (p.match(/\/miniapps\/servers\/[^/]+\/installs$/)) return json({ installs: INSTALLED.map(k => ({
        install_id: IDS[k], channel_id: channelOf(k), app_id: MANIFESTS[k].id, release_id: `rel-${k}`, pending_release_id: null,
        capabilities: MANIFESTS[k].capabilities, settings: {}, storage_cap_bytes: k === 'board' ? 500 * 1024 * 1024 : null, stored_bytes: 3_400_000, created_at: '2026-12-12T00:00:00Z',
        trust: trustOf(k), can_use: true, can_manage: true,
    })) }, config);
    if (p.match(/\/miniapps\/rooms\/[^/]+(\/lookup)?$/)) return json({ session_id: 'b0000000-0000-4000-8000-000000000002', install_id: IDS.watch, created_by: ME, join: 'open', max_members: 12, members: 4, here: 3, faces: [], me: 'none', can_manage: false, code: null, card: null }, config);
    if (p.endsWith('/apps-updates')) return json({ auto_update: false, waiting_count: 0, apps: [] }, config);
    if (p.match(/\/apps-policy$/)) return json({ allow_unreviewed: true, is_owner: true }, config);
    if (p.match(/\/links\/[^/]+$/)) return json({
        app_id: 'dev.lumen.quizbowl', name: 'Quiz Bowl' + long, developer_name: TRUST.developer_name, key_fingerprint: TRUST.key_fingerprint, release_id: 'rel-quiz', version: '0.4.1',
        description: 'Trivia rounds with a live scoreboard. Questions come from the Quiz Bowl website.', kind: 'connected', domains: TRUST.approved_domains, age_rating: '13+',
        capabilities: ['members.names', 'chat.post_card'], platforms: ['desktop'], tier: 'unreviewed', can_add: true, refusal: null,
    }, config);
    if ((m = p.match(/\/miniapps\/installs\/([^/]+)\/grants$/))) return json({ actions: MANIFESTS[keyOf(m[1])].actions, grants: { 'games.start': ['r-everyone'], 'events.create': ['r-everyone'] } }, config);
    if ((m = p.match(/\/miniapps\/installs\/([^/]+)\/me$/))) {
        const k = keyOf(m[1]);
        if (scene === 'blocked' && k === 'watch') return Promise.reject(Object.assign(new Error('403'), { isAxiosError: true, response: { status: 403, data: { code: 'MINIAPP_ADULTS_ONLY', message: 'Members under 18 can not open this app here.' }, headers: {} } }));
        return json({ install_id: m[1], app_id: MANIFESTS[k].id, release_id: `rel-${k}`, pending_release_id: null, channel_id: channelOf(k), capabilities: MANIFESTS[k].capabilities, settings: {}, actions: MANIFESTS[k].actions.map(a => a.id), can_manage: true, app_user_id: 'meappuseridaaaaaaaaaaaaaa', storage: { stored_bytes: 0, cap_bytes: null }, trust: trustOf(k) }, config);
    }
    if ((m = p.match(/\/miniapps\/installs\/([^/]+)\/sessions$/))) return json({ sessions: [
        { session_id: m[1], install_id: m[1], mode: 'shared', created_by: ME, spectators: false, head_seq: 0, players: [] },
        { session_id: 'b0000000-0000-4000-8000-000000000001', install_id: m[1], mode: 'private', created_by: ME, spectators: true, head_seq: 4, players: [ME, '33333333-3333-4333-8333-333333333333'] },
    ] }, config);
    if (p.includes('/miniapps/installs/') && p.endsWith('/members')) return json({ members: [{ user_id: ME, app_user_id: 'meappuseridaaaaaaaaaaaaaa' }] }, config);
    if (p.endsWith('/events')) return json({ events: [], head_seq: 0 }, config);
    if (p.endsWith('/snapshot')) return json({ head_seq: 0, snapshot: null }, config);
    if (p.match(/\/servers\/[^/]+\/roles$/)) return json([{ role_id: 'r-everyone', name: '@everyone', position: 0 }, { role_id: 'r-mods', name: 'Moderators', position: 2 }, { role_id: 'r-regs', name: 'Regulars', position: 1 }], config);
    return json({}, config);
}) as AxiosAdapter;

// ── fake platform host: serves the stub app page as the frame ───────────────
let frames = 0;
const host: MiniappsPlatformHost = {
    prepare: async () => ({ frame_id: `f${++frames}`, frame_src: `${location.origin}/harness/miniapps-stub-frame.html${broken ? '?broken=1' : ''}` }),
    closeFrame: async () => undefined, setFrameVisible: async () => undefined, revoke: async () => undefined,
    seal: async () => ({ nonce_b64: '', ciphertext_b64: '', signature_b64: '' }), open: async () => { throw new Error('no'); },
    cacheUsage: async () => ({ used_bytes: 0, budget_bytes: 0 }), setCacheBudget: async () => undefined, clearCache: async () => undefined,
    onFrameStopped: () => () => undefined,
};
setMiniappsHostForTests(host);
setMiniappsIdentity({ userId: ME, deviceId: '44444444-4444-4444-8444-444444444444' });
miniappsStore.setAccount(ME);
registerMiniappNavigator(() => true);
if (PHONES) {
    registerMiniappCardSender({ token: 'harness-token' } as Parameters<typeof registerMiniappCardSender>[0]);
    registerMentionsLinks({
        channels: () => [], openChannel: () => true, openProfile: () => undefined,
        findApp: (installId) => { const k = keyOf(installId); return { serverId: SERVER, serverName: 'Raid Night', channelId: channelOf(k), appId: MANIFESTS[k].id, name: MANIFESTS[k].name, platforms: MANIFESTS[k].platforms }; },
    } as MentionsLinks);
    if (scene === 'phone-chat') publishAppChats({ chats: { [channelOf('watch')]: {} as never }, shown: null, open: () => undefined, close: () => undefined });
}

const TOKEN = 'harness-token';
const sceneApp: Record<string, keyof typeof IDS> = { center: 'board', split: 'cal', right: 'cal', full: 'board', stopped: 'board', gate: 'watch', 'gate-minor': 'watch', blocked: 'watch', 'phone-nochat': 'watch', 'phone-chat': 'watch' };
const activeKey = sceneApp[scene];

const chat = (
    <div className="hx-chat">
        <div className="hx-msg"><b>Riley</b> anyone up for a game tonight?{long}</div>
        <div className="hx-msg"><b>You</b>
            <MiniappCardView serverId={SERVER} content={{ type: 'miniapp_card', install_id: IDS.board, app_id: 'cl.boardnight', session_id: 'b0000000-0000-4000-8000-000000000001', title: broken ? long : 'Chess: you vs Riley', body: 'Open seat at table 2. Spectators welcome.', button: { label: 'Take the seat', payload: '{"seat":2}' } }} />
        </div>
        <div className="hx-msg"><b>Sam</b>
            <MiniappCardView serverId={SERVER} content={{ type: 'miniapp_card', install_id: IDS.cal, app_id: 'cl.calendar', title: 'Raid night, Friday 8 PM', body: '6 going · 2 maybe', button: { label: 'Open event', payload: '{"event":"e1"}' } }} />
        </div>
        {scene === 'phone-cards' && (
            <div className="hx-msg"><b>Jordan</b>
                <MiniappCardView serverId={SERVER} content={{ type: 'miniapp_card', install_id: IDS.watch, app_id: 'acme.buzzer', title: 'Quiz night starts at 8', body: 'Bring your phone. 12 seats.', button: { label: 'Join', payload: '{}' } }} />
                <RoomInviteCard serverId={SERVER} installId={IDS.watch} appId="acme.buzzer" appName="Pocket Buzzer" title="Jordan's buzzer room" invite={{ room: 'b0000000-0000-4000-8000-000000000002', code: 'AbCdEfGh' } as never} />
            </div>
        )}
        <div className="hx-composer">Message #table-flip</div>
    </div>
);

const Shell: React.FC = () => {
    const s = useMiniapps();
    // Since 2026-12-12 an app's place comes from its manifest shape (miniapps/stage.ts; harness/app-shapes-main.tsx
    // covers the shapes). Here: the scene's app is opened; split = the chat beside it; right = a panel-shaped app.
    useEffect(() => {
        if (!activeKey || s.stage) return;
        miniappsStore.openStage({ installId: IDS[activeKey], serverId: SERVER, channelId: channelOf(activeKey), appId: MANIFESTS[activeKey].id });
        if (scene === 'right') miniappsStore.setStageShape(IDS[activeKey], 'panel');
        if (scene === 'split') miniappsStore.showCompanion(SERVER);
    }, [s]);
    useEffect(() => {
        if (!activeKey) return;
        const v = s.views[IDS[activeKey]];
        if (!v) return;
        if (scene === 'full' && s.fullscreen !== IDS[activeKey]) miniappsStore.setFullscreen(IDS[activeKey]);
        if (scene === 'stopped' && !v.stopped) miniappsStore.stop(IDS[activeKey], 'memory');
    }, [s]);
    const at = s.stage ? stagePlacement({ shape: s.stage.shape ?? 'text', companion: s.companion, callNeedsPanel: false }) : null;
    const settings = scene === 'phone-settings' || scene === 'settings' || scene === 'install' || scene === 'link' || scene === 'unrev-settings';
    return (
        <div className={`hx-shell${broken ? ' hx-broken' : ''}`}>
            <nav className="hx-list" aria-label="Channels">
                <div className="hx-server">Raid Night{long}</div>
                <div className="hx-cat">Text channels</div>
                <div className={`hx-row${!s.stage && !settings ? ' on' : ''}`}># general</div>
                <div className="hx-cat">Apps</div>
                {INSTALLED.map(k => (
                    <AppChannelRow key={k} ch={{ channel_id: channelOf(k), server_id: SERVER, name: MANIFESTS[k].name + (k === 'cal' ? long : ''), miniapp_install_id: IDS[k], miniapp_app_id: MANIFESTS[k].id, ...(PHONES ? { miniapp_platforms: MANIFESTS[k].platforms } : {}) }}
                        hereCount={k === 'board' ? 3 : 0}
                        className={`group flex items-center gap-2 px-2 py-1.5 rounded-[9px] cursor-pointer text-sm select-none relative ${activeKey === k && scene !== 'right' ? 'bg-cl-lume/10 text-cl-lume-text font-semibold cl-row-active' : 'text-cl-muted font-medium hover:text-cl-text'}`}
                    />
                ))}
            </nav>
            <main className="hx-main">
                {settings
                    ? <div className="hx-settings"><h2>Apps</h2><BuiltinAppsSection serverId={SERVER} token={TOKEN} serverName="Raid Night" /></div>
                    : <MiniappChannelView channel={null} serverId={SERVER} token={TOKEN} chat={<div className="hx-plain"><div className="hx-title"># general</div>{chat}</div>} />}
            </main>
            <aside className="hx-members" aria-label="Members">
                <div className="hx-cat">Online — 4</div>
                {['Riley', 'Sam', 'Jordan', 'You'].map(n => <div key={n} className="hx-row">{n}</div>)}
                <MiniappRightPanel token={TOKEN} activeServerId={SERVER} pane4={at?.pane4 ?? null} />
                <MiniappPanelChat token={TOKEN} activeServerId={SERVER} pane4={at?.pane4 ?? null} call={false} />
            </aside>
            <MiniappFrameLayer token={TOKEN} />
            {scene === 'install' && <InstallConsentSheet open manifest={MANIFESTS.sound} busy={false} error={null} onCancel={() => undefined} onInstall={() => undefined} />}
            {scene === 'link' && <AddFromLinkDialog open serverId={SERVER} serverName={'Raid Night' + long} token={TOKEN} onClose={() => undefined} onAdded={() => undefined} initialLink="https://cipherline.chat/app/AbCdEfGhIjKlMnOpQrStUvWx" />}
            {scene === 'phone-install' && <InstallConsentSheet open manifest={MANIFESTS.watch} busy={false} error={null} onCancel={() => undefined} onInstall={() => undefined} />}
            {scene === 'member' && <MemberConsentSheet open appId="cl.watchparty" app="Watch Party" title="Watch Party plays videos from YouTube" body="Videos load from YouTube, which then sees your IP address and that you are watching. Nothing else about you or this server goes to YouTube." yes="Load videos" onAnswer={() => undefined} />}
        </div>
    );
};

const st = document.createElement('style');
st.textContent = `
  html,body,#root{height:100%;margin:0}
  body{background:var(--cl-abyss);color:var(--cl-text);font-family:var(--cl-font-body, system-ui)}
  .hx-shell{display:grid;grid-template-columns:240px minmax(0,1fr) 240px;height:100%;gap:8px;padding:8px;box-sizing:border-box}
  .hx-list,.hx-members,.hx-main{background:var(--cl-deep);border:1px solid var(--cl-border);border-radius:14px;min-width:0;overflow:hidden}
  .hx-list,.hx-members{padding:10px;display:flex;flex-direction:column;gap:2px;overflow:auto}
  .hx-members{position:relative}
  .hx-server{font-weight:700;padding:4px 8px 10px;overflow-wrap:anywhere}
  .hx-cat{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--cl-faint);padding:10px 8px 4px}
  .hx-row{padding:6px 8px;border-radius:9px;color:var(--cl-muted);font-size:14px}
  .hx-row.on{background:color-mix(in srgb, var(--cl-lume) 10%, transparent);color:var(--cl-lume-text);font-weight:600}
  .hx-main{display:flex;flex-direction:column}
  .hx-plain{display:flex;flex-direction:column;height:100%}
  .hx-title{padding:12px 16px;border-bottom:1px solid var(--cl-border);font-weight:700}
  .hx-chat{flex:1;display:flex;flex-direction:column;gap:12px;padding:14px 16px;overflow:auto;min-height:0;height:100%;box-sizing:border-box}
  .hx-msg{font-size:14px;overflow-wrap:anywhere}
  .hx-msg b{display:block;margin-bottom:2px}
  .hx-composer{margin-top:auto;padding:10px 14px;border-radius:12px;background:var(--cl-raise);color:var(--cl-faint);font-size:14px}
  .hx-settings{padding:16px 20px;overflow:auto;height:100%;box-sizing:border-box}
  .hx-settings h2{margin:0 0 12px;font-size:18px}
  /* The deliberately broken case (BROKEN=1): a card that refuses to fit, a header that refuses to shrink. The check MUST fail. */
  .hx-broken .mapp-card{width:900px !important;max-width:none !important}
  .hx-broken .mapp-head{min-width:1100px !important}
`;
document.head.appendChild(st);
createRoot(document.getElementById('root')!).render(<ToastProvider><Shell /></ToastProvider>);
