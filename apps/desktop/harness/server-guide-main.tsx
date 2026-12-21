/* eslint-disable -- harness, not shipped */
// The Server guide and its "Edit guide" editor (owner 2026-12-06), on the REAL ServerPagesHost / ServerGuidePage / ServerGuideEditor,
// for screenshots at the window sizes. Served by the window-sizes vite config (AuthContext stubbed); every API call is answered in-page.
//   WS_PORT=5397 npx vite --config harness/window-sizes.vite.config.ts   → http://127.0.0.1:5397/harness/server-guide.html?scene=view|saved|member|off|arcade[&view=strip&w=560][&theme=light]
// scene=arcade: a STYLED welcome card (neon box, glow) with short words, to show the box filling the width (owner 2026-12-12).
// view=strip: the same card as a channel's pinned info card strip, in a chat column w px wide.
import React from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/modstate.css';
import { ToastProvider } from '../src/contexts/ToastContext';
import { ServerPagesHost } from '../src/components/server/menu/ServerPagesHost';
import { openServerPage } from '../src/components/server/menu/serverPages';
import { applyTheme } from '../src/theme/engine';
import { LIGHT_THEME } from '../src/theme/themes';
import { ChannelInfoStrip } from '../src/components/messageCard/ChannelInfoStrip';
import { parseCardStyleCss } from '@cipherline/shared';

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'view';
const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const C = {
    welcome: 'a1111111-1111-4111-8111-111111111111', rules: 'a2222222-2222-4222-8222-222222222222', intro: 'a3333333-3333-4333-8333-333333333333',
    lfg: 'a4444444-4444-4444-8444-444444444444', clips: 'a5555555-5555-4555-8555-555555555555', general: 'a6666666-6666-4666-8666-666666666666',
};
const MENU = 'b1111111-1111-4111-8111-111111111111';
const SERVER = {
    server_id: SID, name: 'Night Shift', description: 'A late-night gaming crew. Squads every evening, chill otherwise.', icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'me', created_at: '', system_channel_id: C.welcome,
    guide_enabled: scene !== 'off',
};
const CHANNELS = [
    { channel_id: C.welcome, name: 'welcome', kind: 'text', position: 0 }, { channel_id: C.rules, name: 'rules', kind: 'text', position: 1 },
    { channel_id: C.intro, name: 'introductions', kind: 'text', position: 2 }, { channel_id: C.general, name: 'general', kind: 'text', position: 3 },
    { channel_id: C.lfg, name: 'looking-for-group', kind: 'text', position: 4 }, { channel_id: C.clips, name: 'clips-and-highlights', kind: 'text', position: 5 },
];
const card: Record<string, unknown> = {
    type: 'card', fallback_text: 'Welcome to Night Shift',
    card: {
        title: scene === 'saved' ? 'Welcome in, night owls' : 'Welcome to Night Shift',
        body: scene === 'saved'
            ? 'Grab a squad in #looking-for-group most evenings from 8. Say hi first, then share your best plays.'
            : 'Read #rules, then say hi in #introductions. Squads form in #looking-for-group every evening.',
        color: '#8b5cf6',
        buttons: [{ kind: 'role_menu', label: 'Pick your games', menu_id: MENU }],
    },
};
if (scene === 'arcade') {
    SERVER.name = 'Neon Arcade';
    card.fallback_text = 'INSERT COIN TO CONTINUE';
    card.card = {
        title: 'INSERT COIN TO CONTINUE',
        body: 'Welcome, player one. Read the rules, grab your roles and find a squad.',
        buttons: [{ kind: 'role_menu', label: 'Pick your games', menu_id: MENU }],
        style: parseCardStyleCss('background: linear-gradient(135deg, #1a0b2e, #0b1a2e); color: #f0e6ff; border: 2px solid #ff2bd6; border-radius: 16px; box-shadow: 0 0 18px #ff2bd6; padding: 18px 20px;').style,
    };
}
if (scene === 'saved') card.guide = { start: [C.intro, C.lfg, C.clips] };

const ok = (config: any, data: unknown) => Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config } as any);
axios.defaults.adapter = (config: any) => {
    const url = String(config.url ?? '').replace(/^.*\/v1/, '');
    if (/\/info-cards$/.test(url)) return ok(config, { pending_migration: false, cards: [{ channel_id: C.welcome, message_id: 'c1111111-1111-4111-8111-111111111111', position: 'top' }] });
    if (/\/channels\/[^/]+\/messages$/.test(url)) return ok(config, [{ id: 'c1111111-1111-4111-8111-111111111111', epoch: 1, nonce_b64: '', ciphertext_b64: 'x', signature_b64: '', sender_device_id: 'd' }]);
    if (/\/rules$/.test(url)) return ok(config, { rules: [{ title: 'Be kind', detail: 'No harassment, no slurs, no dogpiling.' }, { title: 'No cheats or exploits', detail: null }, { title: 'Spoilers go in spoiler tags' }], gate: true, rules_version: 3, accepted: scene !== 'member' });
    if (/\/role-menus$/.test(url)) return ok(config, { pending_migration: false, menus: [{ id: MENU, my_claim_role_id: null, menu: { name: 'Games', mode: 'multi', channel_id: null, blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: [] }, options: [] }] });
    return ok(config, {});
};
(window as any).electronAPI = { decryptChannelMessage: async () => JSON.stringify(card) };

const view = q.get('view');
if (q.get('theme') === 'light') applyTheme(LIGHT_THEME);
if (q.get('body') === 'long') (card.card as any).body = 'Welcome, player one. '.repeat(14) + 'https://example.com/an-extremely-long-unbroken-link-that-must-wrap-inside-the-card-and-never-widen-the-guide-past-its-column';
const StripApp: React.FC = () => {
    React.useEffect(() => { setTimeout(() => { (window as any).__ready = true; }, 800); }, []);
    return (
        <div style={{ width: Number(q.get('w') ?? 560), height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--cl-bg, #070B14)' }} data-testid="chat-col">
            <ChannelInfoStrip serverId={SID} channelId={C.welcome} token="harness-token" myUserId="me" perms={0n} />
            <div style={{ flex: 1 }} />
        </div>
    );
};
const App: React.FC = () => {
    React.useEffect(() => { setTimeout(() => { openServerPage({ serverId: SID, page: 'guide' }); setTimeout(() => { (window as any).__ready = true; }, 600); }, 50); }, []);
    return (
        <ServerPagesHost token="harness-token" userId="me" servers={[SERVER as any]} channelsOf={() => CHANNELS as any} onOpenChannel={() => {}}
            permsOf={() => (scene === 'member' ? 0n : 1n << 1n)} canOpenSettings={() => true} onOpenSettings={() => {}} />
    );
};
createRoot(document.getElementById('root')!).render(<ToastProvider>{view === 'strip' ? <StripApp /> : <App />}</ToastProvider>);
