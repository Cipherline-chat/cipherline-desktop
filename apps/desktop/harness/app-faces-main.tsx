/* eslint-disable -- harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/layout-drift.css';
import { ServerChannelList } from '../src/components/server/ServerChannelList';
import { ToastProvider } from '../src/contexts/ToastContext';
import { ChannelMuteProvider, type ChannelMuteApi } from '../src/contexts/ChannelMuteContext';
import { applyTheme } from '../src/theme/engine';
import { THEMES } from '../src/theme/themes';
import { miniappsStore } from '../src/miniapps/store';
import { facesChanged } from '../src/miniapps/runtime/roomFaces';
import { ALL_PERMISSIONS } from '@cipherline/shared';
import type { ChannelInfo, ServerInfo } from '../src/hooks/useServers';

/**
 * The faces on app rows (contract §22): the REAL ServerChannelList with app channels, the API answered in the page.
 *   ?theme=<id>  ?w=<list width>  ?dir=rtl  ?long=1  ?open=<install>  ?old=1 (an API without the route)
 * window.__set(counts) changes who is in the rooms. Driven by app-faces-shots.mjs.
 */
const q = new URLSearchParams(location.search);
applyTheme(THEMES[(q.get('theme') ?? 'dark') as keyof typeof THEMES]);
document.documentElement.dir = q.get('dir') ?? 'ltr';
document.body.style.background = 'var(--cl-bg, #070B14)';

const SERVER = { server_id: 's1', name: 'Maker Collective', description: null, owner_user_id: 'owner', created_at: '' } as unknown as ServerInfo;
const names = ['alicia', 'bobby', 'Cyrille with a very long name', 'dana', 'eli'];
const LONG = q.get('long') === '1';
const APPS: Array<[string, string, string]> = [
    ['i0', 'cl.watch', LONG ? 'Watch Party for the Sunday movie club' : 'Watch Party'],
    ['i1', 'cl.boards', 'Table Flip'], ['i2', 'cl.words', 'Word Noodle'], ['i3', 'cl.party', 'Party Box'],
    ['i4', 'cl.trivia', LONG ? 'Donnerstagsabendquizrunde' : 'Trivia'], ['i60', 'cl.boards', LONG ? 'The big Board Night hall of fame' : 'Game Hall'],
];
let counts: Record<string, number> = { i0: 0, i1: 1, i2: 2, i3: 3, i4: 4, i60: 60 };
const channels = [
    { channel_id: 'general', kind: 'text', name: 'general', position: 1 },
    ...APPS.map(([install, app, name], i) => ({ channel_id: `c-${install}`, kind: 'app', name, position: 2 + i, miniapp_install_id: install, miniapp_app_id: app })),
].map((c) => ({ server_id: 's1', topic: null, icon_emoji: null, icon_name: null, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null, ...c })) as unknown as ChannelInfo[];

(window as any).__asks = 0;
axios.defaults.adapter = async (config) => {
    const url = String(config.url);
    const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config } as any);
    if (url.includes('/v1/miniapps/me')) return ok({ enabled: true });
    if (url.includes('/here')) {
        (window as any).__asks++;
        if (q.get('old') === '1') return Promise.reject(Object.assign(new Error('404'), { config, response: { status: 404, data: { message: 'Cannot GET', statusCode: 404 } } }));
        const apps = Object.entries(counts).filter(([, n]) => n > 0).map(([install_id, count]) => ({
            install_id, count, people: names.slice(0, Math.min(3, count)).map((name, i) => ({ user_id: `user-${i}-${install_id}`, name, avatar_url: null })),
        }));
        return ok({ apps, poll_ms: 60_000, cache_ms: 1_000 });
    }
    return ok([]);
};
(window as any).__set = (next: Record<string, number>) => { counts = { ...counts, ...next }; facesChanged('s1', 0); };

const api: ChannelMuteApi = { mutes: {}, now: Date.now(), isMuted: () => false, mute: () => {}, unmute: () => {} };
function Frame() {
    React.useEffect(() => {
        const open = q.get('open');
        if (open) miniappsStore.openStage({ installId: open, serverId: 's1', channelId: `c-${open}`, appId: APPS.find((a) => a[0] === open)![1] });
        else miniappsStore.closeStage();
        (window as any).__ready = true;
    }, []);
    const noop = () => {};
    return (
        <ChannelMuteProvider value={api}>
            <ToastProvider>
                <div style={{ padding: 8, display: 'flex' }}>
                    <div id="list" style={{ width: Number(q.get('w') ?? 246), height: 420, background: 'var(--cl-deep)', overflow: 'auto', display: 'flex', flexDirection: 'column' }}>
                        <ServerChannelList
                            server={SERVER} channels={channels} categories={[]} loading={false} activeChannelId="general" onSelectChannel={noop}
                            token="harness" userId="owner" myPermissions={ALL_PERMISSIONS} unreadCounts={{}} mentionCounts={{}} serverNotifMode="all" onMarkChannelRead={noop}
                        />
                    </div>
                </div>
            </ToastProvider>
        </ChannelMuteProvider>
    );
}
createRoot(document.getElementById('root')!).render(<Frame />);
