/* eslint-disable -- harness, not shipped */
/**
 * Emojis in in-chat apps (contract §21): the REAL desktop bridge, the REAL emoji picker and a REAL app bundle. Everything
 * app-settings-tab-main.tsx does (scenes apptab etc.), plus a server with three emojis of its own (encrypted like the real
 * ones) and:
 *   ?scene=stage&w=320      the app in a side panel of that width (w=0 or unset: centered, filling the chat column)
 * __closeApp() closes the app; __emojiCalls lists the emoji routes asked.
 */
import './app-settings-tab-main';
import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import axios from 'axios';
import { EmojiPickerHost } from '../src/components/emojiPickerLazy';
import { EmojiChooserHost } from '../src/miniapps/emoji/EmojiChooser';
import { MiniappFrameLayer } from '../src/miniapps/FrameLayer';
import { miniappsStore } from '../src/miniapps/store';
import { miniappsHost } from '../src/miniapps/host';
import { MiniappChannelView } from '../src/miniapps/ui/MiniappChannelView';
import { ToastProvider } from '../src/contexts/ToastContext';

const q = new URLSearchParams(location.search);
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVER = U(1), INSTALL = U(3), CH = U(2);
const W = window as any;
W.__emojiCalls = [] as string[];

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)));
async function face(color: string): Promise<Blob> {
    const c = new OffscreenCanvas(128, 128), g = c.getContext('2d')!;
    g.fillStyle = color; g.beginPath(); g.arc(64, 64, 60, 0, 7); g.fill();
    g.fillStyle = '#111827'; g.beginPath(); g.arc(44, 52, 10, 0, 7); g.arc(84, 52, 10, 0, 7); g.fill();
    g.lineWidth = 10; g.beginPath(); g.arc(64, 72, 28, 0.25, Math.PI - 0.25); g.stroke();
    return c.convertToBlob({ type: 'image/png' });
}
const emojis = (async () => Promise.all(([['party_blob', '#FFC94D'], ['ship_it', '#25E0C8'], ['sad_cat', '#9F7AEA']] as const).map(async ([name, color], i) => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, await (await face(color)).arrayBuffer());
    return {
        row: { emoji_id: `${i + 1}`.repeat(8) + '-1111-4111-8111-111111111111', server_id: SERVER, name, attachment_id: U(900 + i), key_b64: b64(await crypto.subtle.exportKey('raw', key)), nonce_b64: b64(nonce), animated: false, created_by: null, created_at: '2026-12-01T00:00:00Z' },
        blob: new Blob([data]),
    };
})))();

const topics = new Map<string, any[]>();
const authors = { [U(7)]: { devices: { '44444444-4444-4444-8444-444444444444': 'cHVi' } } };
const inner = axios.defaults.adapter as (c: any) => Promise<any>;
axios.defaults.adapter = (async (config: any) => {
    const url = String(config.url ?? '');
    const ok = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config, request: {} });
    if (url.endsWith(`/servers/${SERVER}/emojis`)) { W.__emojiCalls.push('list'); return ok((await emojis).map(e => e.row)); }
    if (url.endsWith('/attachments/emoji-downloads')) {
        const b = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        W.__emojiCalls.push('downloads');
        return ok({ urls: (b.attachment_ids as string[]).map(id => ({ attachment_id: id, download_url: `https://media.test/${id}`, mime_type: 'image/png' })) });
    }
    if (url.startsWith('https://media.test/')) return ok((await emojis).find(e => url.endsWith(e.row.attachment_id))!.blob);
    // Discussions' topics (contract §16.3), enough to write a post and react to it.
    const topic = url.match(/\/miniapps\/installs\/[^/]+\/topics(\/[^/]+\/events)?$/);
    if (topic) {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        const now = Date.now();
        if (!topic[1]) {
            if (config.method === 'post') { const id = crypto.randomUUID(); topics.set(id, []); return ok({ topic_id: id }); }
            return ok({ topics: [...topics].filter(([, ev]) => ev.length).map(([id, ev]) => ({ topic_id: id, created_by: U(7), created_at: now, head_seq: ev.length, last_at: now, last_by: U(7), replies: 0, locked: false, card: ev.filter(e => e.card).at(-1) ?? null })), next: null, authors });
        }
        const log = topics.get(topic[1].split('/')[1]) ?? [];
        if (config.method === 'post') { log.push({ ...body, seq: log.length + 1, author_user_id: U(7), author_device_id: '44444444-4444-4444-8444-444444444444', created_at: now }); return ok({ seq: log.length }); }
        const after = Number(config.params?.after ?? 0);
        return ok({ head_seq: log.length, locked: false, more: false, events: log.filter(e => e.seq > after), authors });
    }
    if (url.endsWith('/miniapps/notify-prefs')) return ok({ prefs: [] });
    return inner(config);
}) as any;

// In Electron the MAIN process reports Enter and Space pressed in an app (that is how a keyboard press counts as a click,
// contract §4.6). A browser has no main process: the shots script calls __pressKey() with each such key.
const presses = new Set<() => void>();
(miniappsHost() as any).onPressKey = (cb: () => void) => { presses.add(cb); return () => presses.delete(cb); };
W.__pressKey = () => presses.forEach((f) => f());
// The same for mouse presses (window coordinates): without it a press on an app that already has the keyboard is unseen.
const downs = new Set<(p: { x: number; y: number }) => void>();
(miniappsHost() as any).onPointerDown = (cb: (p: { x: number; y: number }) => void) => { downs.add(cb); return () => downs.delete(cb); };
W.__pointerDown = (x: number, y: number) => downs.forEach((f) => f({ x, y }));

const width = Number(q.get('w') ?? 0);
const appId = `cl.${q.get('app') ?? 'forms'}`;
const channel = { channel_id: CH, server_id: SERVER, kind: 'app', name: appId.slice(3), topic: null, position: 0, parent_category_id: U(5), my_permissions: '-1', miniapp_install_id: INSTALL, miniapp_app_id: appId } as any;
const Stage: React.FC = () => {
    useEffect(() => { W.__closeApp = () => miniappsStore.stop(INSTALL, 'memory' as any); }, []);
    // Over the harness page's chat column; a side panel takes the right edge, as the app's fourth column does.
    return (
        <div id="stage" style={{ position: 'fixed', top: 0, bottom: 0, display: 'flex', flexDirection: 'column', background: 'var(--cl-abyss)', ...(width ? { right: 0, width } : { left: 312, right: 240 }) }}>
            <MiniappChannelView channel={channel} serverId={SERVER} token="jwt" chat={<div />} />
        </div>
    );
};

const style = document.createElement('style');
style.textContent = '#stage > *{flex:1;min-width:0;min-height:0}';
document.head.appendChild(style);

createRoot(document.getElementById('emoji-root')!).render(
    <ToastProvider>
        {q.get('scene') === 'stage' && <Stage />}
        <MiniappFrameLayer token="jwt" />
        <EmojiChooserHost token="jwt" />
        <EmojiPickerHost />
    </ToastProvider>,
);
