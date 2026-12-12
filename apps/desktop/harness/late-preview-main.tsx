/* eslint-disable -- harness, not shipped */
// "Send a link before its preview has loaded": the REAL ChatPane (server channel), wired like Dashboard
// (instant send, patch on delivery, edit applied through editedContent, readThread from a live ref), with a
// slow window.electronAPI.unfurlLink.  ?delay=<ms the unfurl takes>  ?switch=1 shows a button to leave the chat.
import { createRoot } from 'react-dom/client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/formatting.css';
import ChatPane from '../src/components/ChatPane';
import { ToastProvider } from '../src/contexts/ToastContext';
import { useRetentionPolicy } from '../src/hooks/useRetentionPolicy';
import { applySendPatch } from '../src/utils/pendingSend';
import { editedContent } from '../src/utils/channelHistoryMerge';
import secureLocalStore from '../src/utils/secureLocalStore';
import { ALL_PERMISSIONS, isEmbedsOnlyEdit } from '@cipherline/shared';

const q = new URLSearchParams(location.search);
const delay = Number(q.get('delay') ?? 4000);
const w = window as any;
w.__log = [] as any[];
const t0 = Date.now();
const log = (e: string, d?: unknown) => w.__log.push({ t: Date.now() - t0, e, d });
let seq = 0;
const ok = (config: any, data: unknown) => Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config } as any);
axios.defaults.adapter = (config: any) => {
    const url = String(config.url ?? '').replace(/^.*\/v1/, '');
    const method = String(config.method ?? 'get').toLowerCase();
    if (/\/me\/permissions$/.test(url)) return ok(config, { permissions: ALL_PERMISSIONS.toString() });
    if (method === 'post' && /\/messages$/.test(url)) return new Promise(r => setTimeout(() => r(ok(config, { id: `srv-${++seq}`, sender_user_id: 'me', created_at: new Date().toISOString() })), 80));
    return ok(config, method === 'get' ? [] : { ok: true });
};
w.electronAPI = {
    unfurlLink: (url: string) => { log('unfurl:start', url); return new Promise(r => setTimeout(() => { log('unfurl:done', url); r({ ok: true, embed: { url, kind: 'card', site: 'Example', title: 'A SLOW PAGE TITLE', description: 'Loaded late.' } }); }, delay)); },
    encryptChannelMessage: async (json: string) => { log('send', JSON.parse(json)); return { epoch: 1, nonce_b64: 'AA==', ciphertext_b64: 'AA==', signature_b64: 'AA==' }; },
    fetchBinary: async () => null,
};

const channel = { channel_id: 'c1', server_id: 's1', name: 'general', kind: 'text', my_permissions: ALL_PERMISSIONS.toString() } as any;
const App = () => {
    const [threads, setThreads] = useState<Record<string, any[]>>({});
    const [away, setAway] = useState(false);
    const ref = useRef(threads);
    useEffect(() => { ref.current = threads; });
    const readThread = useCallback((_k: string, id: string) => ref.current[id] ?? [], []);
    const onSent = useCallback((msg: any) => setThreads(prev => {
        const thread = [...(prev[msg.conversation_id] ?? [])];
        const c = msg.content;
        if (c?.type === 'edit') {
            const i = thread.findIndex(t => t.id === c.target_id || t.content?.client_msg_id === c.target_id);
            if (i !== -1) {
                const next = editedContent(thread[i].content, c.text, c.channel_refs, c.font, c.size, c);
                thread[i] = { ...thread[i], content: next, ...(isEmbedsOnlyEdit(thread[i].content, next, c) ? {} : { edited: true }) };
            }
        } else thread.push(msg);
        return { ...prev, [msg.conversation_id]: thread };
    }), []);
    const onPatch = useCallback((_k: string, id: string, cid: string, patch: any) => setThreads(prev => ({ ...prev, [id]: applySendPatch(prev[id] ?? [], cid, patch) })), []);
    useEffect(() => { w.__rows = () => (ref.current.c1 ?? []).map((m: any) => ({ id: m.id, state: m.send_state, content: m.content })); });
    const retention = useRetentionPolicy();
    return (
        <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--cl-abyss)' }}>
            <button id="leave" onClick={() => setAway(a => !a)}>{away ? 'back' : 'leave'}</button>
            {away ? <div>elsewhere</div> : (
                <ChatPane
                    bundleReady activeChat={{ id: 'c1' } as any} activeChannel={channel} serverChannels={[channel]} serverCategories={[]}
                    messages={threads.c1 || []} messagesFetching={false} onMessageSent={() => {}} onChannelMessageSent={onSent}
                    onPatchSentMessage={onPatch as any} readThread={readThread as any} typingUsers={new Set()} sendTypingEvent={() => {}}
                    readReceipts={{}} sendReadReceipt={() => {}} activeCall={null} onCallChange={() => {}} retention={retention}
                    friendStatuses={{}} pinnedMsgIds={[]} onPinMessage={() => {}} onUnpinMessage={() => {}} pinnedSidebarExpanded={false}
                    onTogglePinnedSidebar={() => {}} onOpenPinnedCallOverlay={() => {}} pinnedSearchQuery="" onOpenProfile={() => {}}
                    channelPermissions={ALL_PERMISSIONS} convType="server" myUserId="me" onReport={() => {}}
                />
            )}
        </div>
    );
};
(async () => {
    try { await secureLocalStore.hydrate(); } catch { }
    secureLocalStore.setItem('cipherline_user_id', 'me');
    try { await secureLocalStore.whenAccountReady(); } catch { }
    createRoot(document.getElementById('root')!).render(<ToastProvider><App /></ToastProvider>);
})();
