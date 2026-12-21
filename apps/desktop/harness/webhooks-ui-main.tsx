/* eslint-disable -- harness, not shipped */
/**
 * Webhooks page harness: the REAL WebhooksPanel (Server settings → Webhooks and Channel settings → Webhooks), the REAL
 * ChannelSettingsDialog, and the REAL bot chat row showing a webhook post with its avatar. REST is an axios adapter; the
 * apps store is real (appsApi stubbed). The page is shaped like the app so 1000x720 is as narrow as it gets.
 *   ?scene=server|channel|create|reveal|edit|chat|empty   ?theme=dark|light   ?broken=1 (a too-wide row, for the overflow check)
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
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
import '../src/styles/server-dock.css';
import { loadWebFonts } from '../src/utils/webFonts';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import * as client from '../src/utils/apps/appsClient';
import { appRowMessage } from '../src/utils/apps/appRowMessages';
import { AppMessageRow } from '../src/components/apps/AppMessageRow';
import { WebhooksPanel } from '../src/components/server/webhooks/WebhooksPanel';
import { ChannelSettingsDialog } from '../src/components/server/ChannelSettingsDialog';
import secureLocalStore from './apps-ui-store-stub';

loadWebFonts();
const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'server';
applyTheme(THEMES[q.get('theme') === 'light' ? 'light' : 'dark']);
document.body.style.background = 'var(--cl-abyss, #070B14)';
document.body.style.margin = '0';
if (q.get('broken') === '1') {
    const st = document.createElement('style');
    st.textContent = '.wh-row{min-width:1400px!important}';
    document.head.appendChild(st);
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVER = U(1), GENERAL = U(2), DEPLOYS = U(3), ALERTS = U(4), ME = U(7), EMPTY = U(5);
const API = 'https://api.example';

(window as any).__appsHarness = {
    access: { enabled: true, use: true, dm: true, install: true, develop: false, webhook: true },
    palette: { applications: [] }, installed: [],
};

const channels = [
    { channel_id: GENERAL, name: 'general', kind: 'text' },
    { channel_id: DEPLOYS, name: 'deploys', kind: 'text' },
    { channel_id: ALERTS, name: 'alerts-and-incidents-for-the-on-call-rota', kind: 'text' },
    { channel_id: EMPTY, name: 'art', kind: 'text' },
    { channel_id: U(6), name: 'Calls', kind: 'huddle' },
];
const hook = (n: number, channel: string, name: string, over: Record<string, unknown> = {}) => ({
    id: U(n), guild_id: SERVER, channel_id: channel, name, avatar: null, application_id: null, user: { id: ME },
    cl_kind: 'sealed', cl_signing_pub_b64: 'pGROrN1UMIOcWqqsXz7sCzzQNbdUYVOBCMFfjPFhsFg=', cl_delivered_through_cipherline: false, ...over,
});
let hooks: any[] = [
    hook(40, DEPLOYS, 'GitHub deploys', { avatar: U(90), cl_avatar_key_b64: 'a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2U=', cl_avatar_nonce_b64: 'bm9uY2Vub25jZW5v' }),
    hook(41, ALERTS, 'Uptime monitor for the production API, the website and all three call regions'),
    hook(42, GENERAL, 'Ticketbot relay', { application_id: U(20) }),
    hook(43, DEPLOYS, 'Nightly build'),
];
secureLocalStore.setItem(`cipherline_webhook_urls_${ME}`, JSON.stringify({ [U(40)]: `${API}/v1/webhooks/${U(40)}/abc#sk=ATBkP_NGqkmuSdpTvCOj059keNYDWMASHXgRuokiYB8` }));

let n = 0;
axios.defaults.adapter = async (config) => {
    const url = String(config.url ?? '');
    const method = (config.method ?? 'get').toLowerCase();
    const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
    if (url.endsWith('/webhook-settings') || url.includes('/webhooks/settings')) return ok({ allow_plain: false, plain_available: false });
    let m = /\/channels\/([^/]+)\/webhooks$/.exec(url);
    if (m && method === 'get') return ok(hooks.filter((h) => h.channel_id === m![1]));
    if (m && method === 'post') {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        const h = { ...hook(100 + ++n, m[1], body.name), token: 'T'.repeat(68), url: `${API}/v1/webhooks/${U(100 + n)}/${'T'.repeat(68)}` };
        hooks = [...hooks, h];
        return ok(h);
    }
    if (/\/servers\/[^/]+\/webhooks$/.test(url)) return ok(hooks);
    if (/\/servers\/[^/]+\/channels$/.test(url)) return ok(channels);
    if (url.includes('/overrides') || url.includes('/roles') || url.includes('/members')) return ok([]);
    if (url.includes('/permissions')) return ok({ permissions: '-1' });
    return ok({});
};

(window as any).electronAPI = { apps: {
    setEnabled: async () => true, isEnabled: async () => true,
    pinRoot: async () => ({ status: 'same', pinned_root_b64: 'r', fingerprint: 'f', offered_fingerprint: 'f' }),
    noteAppDevices: async () => undefined,
    openPost: async () => ({ body: { content: 'Deploy finished: **cipherline-docs** is live. 14 files changed, 0 warnings.' }, franking: 'ok', signer: { kind: 'webhook', id: U(40) }, iat: 1,
        reconciled: { notify_user_ids: [], notify_role_ids: [], mentions_everyone: false, render_card_style: false, suppress_notifications: false, mismatches: [] } }),
} };

const ROWS = [
    { kind: 'app', message_id: U(50), channel_id: DEPLOYS, server_id: SERVER, created_at: '2026-12-11T10:00:00.000Z', sealed_post: { epoch: 3 }, declared: {}, app: null,
      webhook_id: U(40), webhook: { id: U(40), name: 'GitHub deploys', avatar: U(90), cl_avatar_key_b64: 'a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2U=', cl_avatar_nonce_b64: 'bm9uY2Vub25jZW5v', cl_kind: 'sealed' },
      interaction_id: null, invoker_user_id: null, edited_at: null, deleted: false, franking_commitment_b64: null, edit_of: null },
    { kind: 'app', message_id: U(51), channel_id: DEPLOYS, server_id: SERVER, created_at: '2026-12-11T10:01:00.000Z', sealed_post: { epoch: 3 }, declared: {}, app: null,
      webhook_id: U(43), webhook: { id: U(43), name: 'Nightly build', avatar: null, cl_kind: 'sealed' },
      interaction_id: null, invoker_user_id: null, edited_at: null, deleted: false, franking_commitment_b64: null, edit_of: null },
];

const Shell: React.FC<{ children: React.ReactNode; title: string }> = ({ children, title }) => (
    <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', overflow: 'hidden' }}>
        <div style={{ width: 220, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, fontWeight: 700 }}>Server settings
            <div style={{ marginTop: 16, fontWeight: 500, opacity: .7, lineHeight: 1.9 }}>Overview<br />Roles<br />Members<br /><span style={{ fontSize: 10, letterSpacing: 1.3 }}>BOTS AND WEBHOOKS</span><br />Bots<br /><b>Webhooks</b></div></div>
        <div data-testid="settings" style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: '24px 32px' }}>
            <h2 style={{ margin: '0 0 16px' }}>{title}</h2>
            {children}
        </div>
    </div>
);

const names = { user: () => undefined, channel: () => undefined, role: () => undefined };
const Chat: React.FC = () => (
    <div style={{ display: 'flex', height: '100vh', color: 'var(--cl-text)', fontFamily: 'Nunito, sans-serif', overflow: 'hidden' }}>
        <div style={{ width: 72, flexShrink: 0, background: 'var(--cl-abyss)' }} />
        <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, fontWeight: 700 }}>Fusion<div style={{ marginTop: 16, fontWeight: 500, opacity: .7 }}># general<br /># deploys</div></div>
        <div data-testid="chat" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', background: 'var(--cl-base, var(--cl-abyss))' }}>
            <div style={{ height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', padding: '0 16px', fontWeight: 700, borderBottom: '1px solid var(--cl-border)' }}># deploys</div>
            <div data-testid="scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', paddingTop: 8 }}>
                {ROWS.map((r) => <AppMessageRow key={r.message_id} channelId={DEPLOYS} rowId={r.message_id} serverId={SERVER} cardCtx={{ user: 'styled', server: null, reducedMotion: true } as any} names={names} timeLabel={() => 'Today at 10:00'} />)}
            </div>
        </div>
        <div style={{ width: 240, flexShrink: 0, background: 'var(--cl-deep, #0d1324)', padding: 16, opacity: .8 }}>Members</div>
    </div>
);

const Channel: React.FC<{ channelId: string }> = ({ channelId }) => {
    const c = channels.find((x) => x.channel_id === channelId)!;
    const info: any = { channel_id: c.channel_id, server_id: SERVER, kind: 'text', name: c.name, topic: null, icon_emoji: null, icon_name: null, position: 0, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null };
    return (
        <div data-testid="chat" style={{ height: '100vh', background: 'var(--cl-base, var(--cl-abyss))' }}>
            <ChannelSettingsDialog serverId={SERVER} token="jwt" channel={info} categories={[]} canManage myPermissions={-1n as any} ownerUserId={ME} currentUserId={ME}
                channels={channels.map((x) => ({ ...info, ...x, kind: x.kind as any }))} onClose={() => undefined} onSaved={() => undefined} />
        </div>
    );
};

void (async () => {
    await client.startApps({ token: 'jwt', userId: ME, deviceId: U(8) });
    for (const r of ROWS) appRowMessage(DEPLOYS, r);
    const root = createRoot(document.getElementById('root')!);
    if (scene === 'chat') root.render(<Chat />);
    else if (scene === 'channel') root.render(<Channel channelId={DEPLOYS} />);
    else if (scene === 'empty') root.render(<Channel channelId={EMPTY} />);
    else root.render(<Shell title="Webhooks"><WebhooksPanel serverId={SERVER} token="jwt" canSwitchPlain /></Shell>);
    (window as any).__ready = true;
})();
