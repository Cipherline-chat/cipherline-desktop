/* eslint-disable -- bench harness, not shipped */
import { createRoot } from 'react-dom/client';
import React, { useRef, useState } from 'react';
import axios from 'axios';
import '../src/utils/clPhysics';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/formatting.css';
import ChatPane from '../src/components/ChatPane';
import { ServerContextPanel } from '../src/components/server/ServerContextPanel';
import { ToastProvider } from '../src/contexts/ToastContext';
import { useRetentionPolicy } from '../src/hooks/useRetentionPolicy';
import { useAvatarWarming } from '../src/hooks/useAvatarWarming';
import secureLocalStore from '../src/utils/secureLocalStore';
import { getAvatarBlob } from '../src/utils/attachmentCache';
import { downscaleStill, targetEdgeForDpr } from '../src/utils/downscaleImage';
import { ALL_PERMISSIONS } from '@cipherline/shared';

/**
 * AVATAR POP bench: the REAL ChatPane (a server channel, ~80 authors) beside the REAL server member panel (1,000
 * members), every person with an ENCRYPTED profile picture served the way MinIO serves them (key + presigned URL +
 * ciphertext, `harness/avatar-pop-fixtures.mjs`). The blob-cache key is stubbed through `window.electronAPI` so the
 * encrypted on-disk picture cache works exactly as in Electron / Cipherline Next, and a page reload in the same
 * browser profile is an app restart (memory gone, IndexedDB kept). useAvatarWarming runs as the Dashboard runs it.
 *
 * Query: ?rtt=<ms per API call, default 120>  &open=<ms after start before the server opens, default 0>
 *        &members=<default 1000>  &authors=<default 80>  &msgs=<default 300>
 *
 * window.__pop: per avatar SLOT on screen (a chat row's avatar or a member row's avatar), sampled every frame:
 *   was it ever on screen WITHOUT its picture showing fully (a placeholder, or the image still fading / decoding)?
 *   { slots, popped, allReadyMs, openAt, reqs } and __pop.scrollMembers() for the scrolling test.
 */
const q = new URLSearchParams(location.search);
const RTT = Number(q.get('rtt') ?? 120);
const OPEN_AFTER = Number(q.get('open') ?? 0);
const NMEM = Number(q.get('members') ?? 1000);
const NAUTH = Number(q.get('authors') ?? 80);
const NMSG = Number(q.get('msgs') ?? 300);

type FxUser = { id: string; name: string; avatar: string; keyB64: string; nonceB64: string };
const pop: any = (window as any).__pop = { slots: 0, popped: 0, allReadyMs: 0, openAt: 0, reqs: { key: 0, download: 0, blob: 0, members: 0 }, ready: false, log: [] as string[] };

// The blob-cache key the main process would derive (HKDF(master, "cl-blob-cache")); fixed so a reload can read
// what the last "session" wrote. Same shape as electron/preload.ts getBlobCacheKey.
const BLOB_KEY_B64 = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255)));
(window as any).electronAPI = {
    getBlobCacheKey: async () => ({ status: 'ok', keyB64: BLOB_KEY_B64 }),
};

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function main() {
    const manifest: { users: FxUser[] } = await fetch('fx/manifest.json').then(r => r.json());
    const users = manifest.users.slice(0, NMEM);
    const byAvatar = new Map(users.map(u => [u.avatar, u]));
    const members = users.map((u, i) => ({
        user_id: u.id, username: u.name.replace(' ', '_').toLowerCase(), discriminator: 1000 + (i % 9000), nickname: null,
        display_name: u.name, avatar_url: u.avatar, status: i % 3 === 0 ? 'offline' : 'online', on_mobile: false,
        joined_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(), muted_until: null,
        role_ids: i % 25 === 0 ? ['r-mod'] : [],
    }));
    const roles = [
        { role_id: 'r-mod', name: 'Moderators', color: 0x25E0C8, position: 5, hoisted: true, is_everyone: false },
        { role_id: 'r-every', name: '@everyone', color: -1, position: 0, hoisted: false, is_everyone: true },
    ];

    const ok = (config: any, data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config } as any);
    axios.defaults.adapter = async (config: any) => {
        const raw = String(config.url ?? '');
        if (raw.includes('fx/')) {
            pop.reqs.blob++;
            await sleep(RTT / 2);
            return ok(config, await fetch(raw.slice(raw.indexOf('fx/'))).then(r => r.blob()));
        }
        const url = raw.replace(/^.*\/v1/, '');
        await sleep(RTT);
        let m: RegExpExecArray | null;
        if ((m = /\/attachments\/([^/]+)\/key$/.exec(url))) {
            pop.reqs.key++;
            const u = byAvatar.get(m[1]);
            if (!u) throw Object.assign(new Error('404'), { response: { status: 404 } });
            return ok(config, { file_key_b64: u.keyB64, file_nonce_b64: u.nonceB64 });
        }
        if ((m = /\/attachments\/([^/]+)\/download$/.exec(url))) {
            pop.reqs.download++;
            return ok(config, { download_url: `${location.origin}${location.pathname.replace(/[^/]*$/, '')}fx/${m[1]}.bin`, mime_type: 'image/jpeg' });
        }
        if (/\/servers\/s1\/members\/page$/.test(url)) {
            pop.reqs.members++;
            const limit = Number(config.params?.limit ?? 100);
            const after = Number(config.params?.after ?? 0);
            const page = members.slice(after, after + limit);
            return ok(config, { members: page, next_cursor: after + limit < members.length ? String(after + limit) : null });
        }
        if (/\/servers\/s1\/members$/.test(url)) { pop.reqs.members++; return ok(config, members); }
        if (/\/servers\/s1\/roles$/.test(url)) return ok(config, roles);
        if (/\/me\/permissions$/.test(url)) return ok(config, { permissions: ALL_PERMISSIONS.toString() });
        return ok(config, []);
    };

    const authors = users.slice(0, NAUTH);
    const NOW = Date.now();
    const SHORT = ['ok', 'lol yeah', 'can someone look at the build?', 'pushed a fix for that', 'did the deploy finish?', 'brb',
        'agreed, lets do it tomorrow morning after standup and see how it looks', 'two lines\nof text here'];
    const MESSAGES = Array.from({ length: NMSG }, (_, i) => {
        const a = authors[(i * 7 + (i >> 1)) % authors.length];
        return {
            id: `m${String(i).padStart(5, '0')}`, conversation_id: 'c1', channel_id: 'c1',
            sender_user_id: a.id, sender_device_id: `d-${a.id}`, sender_username: a.name,
            timestamp: new Date(NOW - (NMSG - i) * 3 * 60_000).toISOString(),
            content: { type: 'text', text: SHORT[i % SHORT.length] },
        };
    });
    const SERVER = {
        id: 's1', server_id: 's1', name: 'Cipherline Official', description: null, owner_user_id: 'me', owner_id: 'me',
        icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null, banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null,
        created_at: '2026-01-01', member_count: NMEM, message_styles: 'on',
    } as any;
    const CHANNEL = { channel_id: 'c1', name: 'general', topic: 'chat', server_id: 's1', kind: 'text', my_permissions: ALL_PERMISSIONS.toString(), position: 0, parent_category_id: null } as any;
    const NOOP = () => {};
    const asyncNoop = async () => {};
    const EMPTY = {};
    const SET = new Set<string>();
    const NONE: never[] = [];
    const SERVERS = [SERVER];
    const CHANNELS = [CHANNEL];
    const card: React.CSSProperties = { background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 };

    const App = () => {
        const retention = useRetentionPolicy('me');
        // Exactly what the Dashboard runs at boot: restore pictures from disk, then the paced background warm.
        useAvatarWarming({ userId: 'me', token: 'bench-token', servers: SERVERS, conversations: NONE, friends: NONE });
        const [open, setOpen] = useState(OPEN_AFTER <= 0);
        const jumpRef = useRef<((id: string) => void) | null>(null);
        pop.open = () => setOpen(true);
        if (!open) return <div style={{ color: '#fff', padding: 20 }}>Home (bench): server opens in {OPEN_AFTER} ms</div>;
        return (
            <div style={{ display: 'flex', height: '100vh', width: '100vw', overflow: 'hidden', background: 'var(--cl-abyss)', color: 'var(--cl-text)' }}>
                <nav style={{ width: 72, flex: 'none' }} />
                <div style={{ flex: 1, minWidth: 0, display: 'flex', padding: '6px 10px 10px 2px', gap: 8 }}>
                    <aside data-pop-pane="members" style={{ ...card, width: 280, flex: 'none' }}>
                        <ServerContextPanel
                            server={SERVER} channel={CHANNEL} token="bench-token" userId="me"
                            allChannels={CHANNELS} voiceParticipants={EMPTY} friendStatuses={EMPTY} myStatus="online" myCurrentGame={null}
                            globalFriends={null} conversations={NONE} sentFriendRequests={SET} setSentFriendRequests={NOOP}
                            huddleCalls={EMPTY} categories={NONE} searchableMessages={NONE} channelPermissionsMap={EMPTY}
                            onOpenProfile={NOOP} onStartChat={NOOP} onOpenDMWithUser={asyncNoop} onStartCall={NOOP} onBlock={NOOP}
                        />
                    </aside>
                    <main data-pop-pane="chat" style={{ ...card, flex: 1, minWidth: 0, position: 'relative', background: 'var(--cl-abyss)' }}>
                        <ChatPane
                            bundleReady activeChat={{ id: CHANNEL.channel_id }} activeChannel={CHANNEL} emojisChangedEvent={null}
                            serverChannels={CHANNELS} serverCategories={[]} onNavigateToChannel={NOOP} messages={MESSAGES} messagesFetching={false}
                            onMessageSent={NOOP} onChannelMessageSent={NOOP} onPatchSentMessage={NOOP} typingUsers={SET} sendTypingEvent={NOOP}
                            readReceipts={EMPTY} sendReadReceipt={NOOP} showReadReceipts activeCall={null} onCallChange={NOOP} retention={retention}
                            friendStatuses={EMPTY} serverSavedIds={NONE} pinnedMsgIds={NONE} onPinMessage={NOOP} onUnpinMessage={NOOP}
                            onServerSaveMessage={NOOP} onServerUnsaveMessage={NOOP} pinnedSidebarExpanded={false} onTogglePinnedSidebar={NOOP}
                            channelSearchOpen={false} onOpenPinnedCallOverlay={NOOP} pinnedSearchQuery="" onOpenProfile={NOOP} avatarUpdatedEvent={null}
                            memberRoleColors={EMPTY} serverMemberNicknames={EMPTY} convType="server" servers={SERVERS} onInviteJoin={NOOP}
                            onInviteCodeClick={NOOP} channelPermissions={BigInt(CHANNEL.my_permissions)} channelKeyMissing={false}
                            channelKeyCoolingOff={false} historyGaps={NONE} historyStart onFillHistoryGap={async () => ({ shown: 0, progressed: false })}
                            jumpToMessageRef={jumpRef} myUserId="me" onReport={NOOP}
                        />
                    </main>
                </div>
            </div>
        );
    };

    try { await secureLocalStore.hydrate(); } catch { /* */ }
    secureLocalStore.setItem('cipherline_user_id', 'me');
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    if (q.has('stages')) { pop.ready = true; return; }
    createRoot(document.getElementById('root')!).render(<ToastProvider><App /></ToastProvider>);
    if (OPEN_AFTER > 0) setTimeout(() => pop.open(), OPEN_AFTER);
    startSampler();
    pop.ready = true;
}

// ── The pop meter ───────────────────────────────────────────────────────────
// An EncryptedAvatar is either <img class="object-cover rounded-full"> or the placeholder <div class="rounded-full">
// holding .cl-user-glyph / initials. A SLOT is "the avatar of message row X" or "the avatar of member row Y".
function slotKey(el: Element): string | null {
    const msg = el.closest('[id^="msg-"]');
    if (msg) return 'c:' + msg.id;
    const pane = el.closest('[data-pop-pane="members"]');
    if (!pane) return null;
    const row = el.closest('.cursor-pointer.group, [role="button"], li');
    const name = (row?.textContent ?? '').trim().slice(0, 40);
    return name ? 'm:' + name : null;
}
function avatarEls(): Element[] {
    return Array.from(document.querySelectorAll('[data-pop-pane] img.object-cover.rounded-full, [data-pop-pane] div.rounded-full:has(> .cl-user-glyph)'));
}
// Cheap on purpose (the meter must not slow the app it measures at 4x CPU): an avatar is on screen when its box
// overlaps its pane's box (the panes clip their scrolling lists) and the window.
let paneRects = new Map<Element, DOMRect>();
function onScreen(el: Element): boolean {
    const pane = el.closest('[data-pop-pane]');
    if (!pane) return false;
    let pr = paneRects.get(pane);
    if (!pr) { pr = pane.getBoundingClientRect(); paneRects.set(pane, pr); }
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const cy = r.top + r.height / 2;
    // The member panel's own header and the chat header sit inside the panes too; the scrolling lists are what count.
    return cy > pr.top + 60 && cy < Math.min(pr.bottom, innerHeight) - 8 && r.left >= pr.left - 1 && r.right <= pr.right + 1;
}
const readyCache = new WeakMap<Element, boolean>();
function isReady(el: Element): boolean {
    if (!(el instanceof HTMLImageElement)) return false;
    if (readyCache.get(el)) return true;
    if (!el.complete || el.naturalWidth === 0) return false;
    // Inline opacity is how EncryptedAvatar hides/fades (0, then 1 with a transition): read the inline value, and the
    // computed one only while a fade is running.
    const o = el.style.opacity;
    const ok = o === '' ? true : o === '1' ? Number(getComputedStyle(el).opacity) >= 0.99 : false;
    if (ok) readyCache.set(el, true);
    return ok;
}
function startSampler() {
    const slots = new Map<string, { firstSeen: number; ready: number; notReadyFrames: number; everReady: boolean }>();
    pop.reasons = {};
    pop.reset = () => { slots.clear(); pop.reasons = {}; pop.t0 = performance.now(); };
    pop.t0 = 0;
    const tick = () => {
        const t = performance.now();
        paneRects = new Map();
        if (document.querySelector('[data-pop-pane]') && !pop.openAt) pop.openAt = t;
        for (const el of avatarEls()) {
            if (!onScreen(el)) continue;
            const k = slotKey(el);
            if (!k) continue;
            let s = slots.get(k);
            if (!s) { s = { firstSeen: t, ready: 0, notReadyFrames: 0, everReady: false }; slots.set(k, s); }
            if (isReady(el)) { if (!s.everReady) { s.everReady = true; s.ready = t; } }
            else if (!s.everReady) {
                s.notReadyFrames++;
                const why = `${k[0]}:${el instanceof HTMLImageElement ? (!el.complete || !el.naturalWidth ? 'img-loading' : 'img-fading') : 'placeholder'}`;
                pop.reasons[why] = (pop.reasons[why] ?? 0) + 1;
            }
        }
        const withPic = [...slots.values()].filter(s => s.everReady);
        pop.slots = withPic.length;
        pop.popped = withPic.filter(s => s.notReadyFrames > 0).length;
        pop.neverReady = slots.size - withPic.length;
        pop.allReadyMs = withPic.length ? Math.round(Math.max(...withPic.map(s => s.ready)) - (pop.t0 || pop.openAt)) : 0;
        pop.worstWaitMs = withPic.length ? Math.round(Math.max(...withPic.map(s => s.ready - s.firstSeen))) : 0;
        const split = (p: string) => { const e = [...slots.entries()].filter(([k, s]) => k.startsWith(p) && s.everReady); return { slots: e.length, popped: e.filter(([, s]) => s.notReadyFrames > 0).length }; };
        pop.chat = split('c:'); pop.members = split('m:');
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    // Scroll the member list down in steps, like a reader flicking through it.
    pop.scrollMembers = async (steps = 30, px = 360, gapMs = 120) => {
        const pane = document.querySelector('[data-pop-pane="members"]');
        const scroller = [...(pane?.querySelectorAll('*') ?? [])].find(e => { const c = getComputedStyle(e); return /(auto|scroll)/.test(c.overflowY) && e.scrollHeight > e.clientHeight + 50; }) as HTMLElement | undefined;
        if (!scroller) return 'no scroller';
        for (let i = 0; i < steps; i++) { scroller.scrollTop += px; await sleep(gapMs); }
        return scroller.scrollTop;
    };
}

// Stage timings of the disk path for `n` cached pictures, one after another (no contention): IndexedDB read + unwrap,
// downscale, object URL + decode. __pop.stages(50) after a soak.
pop.stages = async (n = 50) => {
    const manifest: { users: FxUser[] } = await fetch('fx/manifest.json').then(r => r.json());
    const acc = { read: [] as number[], scale: [] as number[], decode: [] as number[], bytes: [] as number[], small: [] as number[] };
    for (const u of manifest.users.slice(0, n)) {
        let t = performance.now();
        const blob = await getAvatarBlob(u.avatar);
        if (!blob) continue;
        acc.read.push(performance.now() - t); acc.bytes.push(blob.size);
        t = performance.now();
        const small = await downscaleStill(blob, targetEdgeForDpr(devicePixelRatio));
        acc.scale.push(performance.now() - t); acc.small.push(small.size);
        t = performance.now();
        const img = new Image(); img.src = URL.createObjectURL(small); await img.decode().catch(() => {});
        acc.decode.push(performance.now() - t);
    }
    const med = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.floor(s.length / 2)] * 10) / 10; };
    return Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, med(v)])) as any;
};

void main();
