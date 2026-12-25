// Harness for contract §27: ?view=share|card|pin  ?theme=dark|light  ?pic=yes|no|taking. No network, no real website.
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/modstate.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { MiniappCardView } from '../src/miniapps/cards/MiniappCardView';
import { InviteDialogHost } from '../src/miniapps/cards/InviteDialog';
import { openCardDialog, type CardDialog } from '../src/miniapps/cards/postDialogState';
import { registerMentionsLinks } from '../src/miniapps/mentions/host';
import { WebController } from '../src/miniapps/web/webController';
import { WebSlot } from '../src/miniapps/web/WebSlot';
import type { WebHostEvent } from '../src/miniapps/web/policy';

const q = new URLSearchParams(location.search);
const view = q.get('view') ?? 'card';
const pic = q.get('pic') ?? 'yes';
applyTheme(THEMES[q.get('theme') === 'light' ? 'light' : 'dark']);

async function photo(): Promise<{ bytes: Uint8Array; width: number; height: number }> {
    const c = new OffscreenCanvas(640, 360), g = c.getContext('2d')!;
    g.fillStyle = '#f4f1ea'; g.fillRect(0, 0, 640, 360); g.fillStyle = '#1f6f54'; g.fillRect(0, 0, 640, 64);
    g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.fillText('Riverside Club', 24, 42);
    g.fillStyle = '#222'; g.font = 'bold 30px sans-serif'; g.fillText('This week’s lunch menu', 24, 120);
    for (let i = 0; i < 4; i++) { g.fillStyle = ['#e2b04a', '#c7643f', '#5b8a3c', '#4a78a8'][i]; g.fillRect(24 + i * 152, 148, 136, 96); g.fillStyle = '#777'; g.fillRect(24 + i * 152, 260, 120, 10); g.fillRect(24 + i * 152, 280, 90, 10); }
    const b = await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return { bytes: new Uint8Array(await b.arrayBuffer()), width: 640, height: 360 };
}

const site = q.get('long') ? 'the-riverside-community-club-of-greater-springfield.example.org' : 'club.org';
const content = (extra: Record<string, unknown>) => ({ type: 'miniapp_card', install_id: 'inst-0001', app_id: 'cl.kiosk', title: 'Lunch menu', body: 'A page in this server’s Kiosk.', button: { label: 'Open page', payload: '{"page":"p1"}' }, ...extra });
const picture = { attachment_id: '0a1b2c3d-0000-4000-8000-000000000001', file_key_b64: btoa('k'.repeat(32)), file_nonce_b64: btoa('n'.repeat(12)), mime: 'image/jpeg', width: 480, height: 300, byte_size: 1000 };

registerMentionsLinks({
    channels: () => [{ channel_id: 'general', server_id: 's1', kind: 'text', name: 'general', topic: null, position: 0, parent_category_id: null, my_permissions: '3072' }],
    openChannel: () => true, openProfile: () => undefined, findApp: () => ({ serverId: 's1', serverName: 'Riverside', channelId: 'app', appId: 'cl.kiosk', name: 'Kiosk' }),
    servers: () => [{ serverId: 's1', name: 'Riverside' }], friends: () => [{ userId: 'u1', name: 'Robin', avatarId: null }], conversations: () => [{ id: 'g1', title: 'Lunch crew', group: true }],
} as never);

const Pin: React.FC = () => {
    const [c] = React.useState(() => {
        let hear: (e: WebHostEvent) => void = () => undefined;
        let slot = '';
        const url = q.get('plain') ? 'https://club.org/menu/friday' : 'https://club.org/search?q=robin+smith&session=9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c';
        const ctl = new WebController({
            host: {
                open: async (a) => { slot = a.slot; setTimeout(() => hear({ slot, type: 'state', state: 'ready', can_back: true, can_forward: false, at_start: false } as WebHostEvent), 30); },
                set: async () => undefined, place: async () => undefined, go: async () => undefined, close: async () => undefined,
                still: async () => (await photo()).bytes, address: async () => url, picked: async () => ({ url, link: !!q.get('plain'), typed: !q.get('plain') }),
                onEvent: (cb) => { hear = cb; return () => undefined; },
            },
            list: async () => ({ sites: [{ host: 'club.org', subdomains: false, state: 'ok' }], may_edit: true, on: 'all' }),
            add: async (s) => ({ ...s, state: 'ok' }), remove: async () => undefined, report: async () => undefined,
            hasConsent: () => true, giveConsent: () => undefined, emit: () => undefined, onEscape: () => undefined, newId: () => 'slot-1',
        });
        void ctl.handle('web.open', { url: 'https://club.org/menu', links: 'site', input: 'full' }).then(() => ctl.handle('web.area', { show: 'page', bar: 'top', px: 0 }));
        setTimeout(() => void ctl.handle('web.pickStart', {}), 300);
        return ctl;
    });
    return <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column' }}><WebSlot controller={c} appName="Kiosk" visible fullscreen={false} onExitFullscreen={() => undefined} /></div>;
};

if (view === 'share') {
    const shot = pic === 'taking' ? new Promise<null>(() => undefined) : pic === 'no' ? Promise.resolve(null) : photo();
    void openCardDialog({ serverId: 's1', appChannelId: 'app', appName: 'Kiosk', owner: {}, link: 'https://cipherline.chat/app/x', card: content({}) as CardDialog['card'], page: { site, picture: shot } });
}

createRoot(document.getElementById('root')!).render(
    view === 'share' ? <InviteDialogHost />
        : view === 'pin' ? <Pin />
            : <div className="cards-scroll" style={{ padding: 16, maxWidth: 560, height: '100vh', boxSizing: 'border-box', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
                <MiniappCardView content={content({ site, picture })} serverId="s1" />
                <MiniappCardView content={content({ site })} serverId="s1" />
            </div>,
);
