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
import { ToastProvider } from '../src/contexts/ToastContext';
import { useRetentionPolicy } from '../src/hooks/useRetentionPolicy';
import { CARD_STYLE_TEMPLATES } from '../src/utils/cardStyle/cardStyleTemplates';
import secureLocalStore from '../src/utils/secureLocalStore';
import { ALL_PERMISSIONS } from '@cipherline/shared';
import { bench } from './feed-bench-run';
import { installIdleMotionGate } from '../src/utils/idleMotion';
// As main.tsx does: <html data-cl-scrolling> while anything scrolls (the app's stylesheets read it).
if (!new URLSearchParams(location.search).has('nogate')) installIdleMotionGate();
(window as any).__feedBench = bench;

/**
 * FEED bench: the REAL ChatPane on a long server-channel history (all of it already
 * in memory, as after a long session), for timing and scroll-stability checks.
 * Driver: harness/feed-bench.mjs.   Query: ?n=<messages>&img=<0|1>
 * window.__feed: { ids, el(), jumpTo(id), rows(), nodes() }
 */
const q = new URLSearchParams(location.search);
const N = Number(q.get('n') ?? 2000);
const IMAGES = q.get('img') !== '0';
const ok = (config: any, data: unknown) => Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config } as any);
axios.defaults.adapter = (config: any) => {
    const url = String(config.url ?? '').replace(/^.*\/v1/, '');
    if (/\/me\/permissions$/.test(url)) return ok(config, { permissions: ALL_PERMISSIONS.toString() });
    // A real preview shape: an empty array made the invite card throw on member_count, and the row error
    // (plus React describing its component stack) cost ~4 % of a 4x-throttled scroll run.
    if (/\/invites\/[^/]+\/preview$/.test(url)) return ok(config, { server_id: 'srv-bench', server_name: 'Woodshop', server_description: 'Bench invite', member_count: 1234, expires_at: null, max_uses: null, uses: 0 });
    return ok(config, []);
};
const later = <T,>(ms: number, f: () => T) => new Promise<T>(r => setTimeout(() => r(f()), ms));
// Auto-loaded images of five shapes, arriving 60-400 ms late: layout shifts above/below the reader.
const SHAPES: Array<[number, number]> = [[480, 270], [300, 400], [640, 200], [360, 360], [520, 140]];
const shapeB64 = (i: number) => {
    const [w, h] = SHAPES[i % SHAPES.length];
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d')!; const gr = g.createLinearGradient(0, 0, w, h);
    gr.addColorStop(0, '#25E0C8'); gr.addColorStop(1, '#1d2b64'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    return c.toDataURL('image/png').split(',')[1];
};
const shapeCache: Record<number, string> = {};
(window as any).electronAPI = {
    fetchBinary: (u: string) => {
        const k = (Number(/img(\d+)/.exec(u)?.[1] ?? 0)) % SHAPES.length;
        return later(60 + (k * 90), () => ({ mimeType: 'image/png', b64: (shapeCache[k] ??= shapeB64(k)) }));
    },
};

// ── The feed ────────────────────────────────────────────────────────────────
const CODE_TS = '```ts\n// Debounce a function — the classic.\nexport function debounce<T extends (...a: unknown[]) => void>(fn: T, ms = 200) {\n    let t: ReturnType<typeof setTimeout> | null = null;\n    return (...args: Parameters<T>) => {\n        if (t) clearTimeout(t);\n        t = setTimeout(() => fn(...args), ms);\n    };\n}\nconst ready = true, retries = 3;\n```';
const CODE_PY = '```python\n@dataclass\nclass Message:\n    sender: str\n    body: str = ""\n\n    def preview(self, n: int = 40) -> str:\n        # One line, cut at n characters\n        return self.body[:n] if self.body else None\n```';
const CODE_SQL = '```sql\nSELECT id, created_at FROM messages\nWHERE channel_id = $1 AND deleted_at IS NULL\nORDER BY created_at DESC LIMIT 50;\n```';
const BLOCKS = [
    '# Release notes',
    'Headings add weight and colour, never size.',
    '## What changed',
    '- A formatting bar next to the paperclip',
    '- Markdown paste that asks first',
    '  - tables turn into aligned code blocks',
    '  - `__bold__` from GitHub stays bold',
    '1. Pick some text',
    '2. Press **Ctrl+B**',
    '> Quotes for the bits worth repeating,',
    '> across as many lines as you like.',
    '### Known issues',
    'None **yet**.',
    '-# subtext — the small print',
].join('\n');
const INLINE = '**bold**, *italic*, __underline__, ~~strike~~, `inline code`, and a ||spoiler||. A [masked link](https://example.com/docs) and https://example.com/blog/post-1.';
// Past LONG_MESSAGE_THRESHOLD (3,000 characters): collapsed behind "Expand".
const LONG = 'pasted the whole migration, **careful** with step 3:\n```ts\n' + Array.from({ length: 96 }, (_, i) => (i % 8 === 0
    ? `// step ${i / 8 + 1}`
    : `const rows${i} = await db.page(cursor, ${i * 500});`)).join('\n') + '\n```';
const rules = CARD_STYLE_TEMPLATES.find(t => t.id === 'rules')!;
const ann = CARD_STYLE_TEMPLATES.find(t => t.id === 'announcement')!;

type Body = { text: string; card_style?: unknown; reply?: boolean };
const BODIES: Body[] = [
    { text: INLINE },
    { text: BLOCKS },
    { text: 'quick one before standup:\n' + CODE_TS },
    { text: 'and the model:\n' + CODE_PY },
    { text: rules.sample, card_style: rules.style },
    { text: CODE_SQL, reply: true },
    { text: 'join us https://cipherline.chat/invite/woodshop42' },
    { text: LONG },
    { text: 'screenshot of the new bar https://i.imgur.com/img__IMG__.png' },
    { text: ann.sample, card_style: ann.style },
    { text: 'ok **ship it** 🚀' },
];
const SENDERS = [
    { uid: 'u-mira', dev: 'd-mira' },
    { uid: 'u-jun', dev: 'd-jun' },
    { uid: 'me', dev: '11111111-1111-4111-8111-111111111111' },
];
const NOW = Date.now();
const SHORT = ['ok', 'lol yeah', 'can someone look at the build?', 'pushed a fix for that', 'did the deploy finish?', 'brb', 'agreed, lets do it tomorrow morning after standup and see how it looks',
    'two lines\nof text here', 'three\nshort\nlines'];
const MESSAGES = Array.from({ length: N }, (_, i) => {
    const s = SENDERS[(i * 7 + (i >> 2)) % 3];
    // Mostly short chat, with the rich bodies every 9th row (code, cards, a long collapsed one every 90th).
    let b: Body;
    if (i % 9 === 0) b = BODIES[(i / 9 | 0) % BODIES.length];
    else b = { text: SHORT[i % SHORT.length] };
    if (!IMAGES && b.text.includes('imgur')) b = { text: 'ok' };
    const content: any = { type: 'text', text: b.text.replace('__IMG__', String(i)) };
    if (b.card_style) content.card_style = b.card_style;
    if (b.reply && i > 2) content.reply_to_id = `m${String(i - 2).padStart(5, '0')}`;
    return {
        id: `m${String(i).padStart(5, '0')}`,
        conversation_id: 'c1', channel_id: 'c1',
        sender_user_id: s.uid, sender_device_id: s.dev,
        sender_username: s.uid === 'me' ? 'Dawson' : s.uid === 'u-mira' ? 'Mira' : 'Jun',
        timestamp: new Date(NOW - (N - i) * 4 * 60_000).toISOString(),
        content,
        reactions: i % 11 === 1 ? [{ emoji: '👍', count: 2, user_ids: ['u-mira', 'u-jun'] }] : undefined,
    };
});
const SERVERS = [{ id: 's1', server_id: 's1', name: 'Woodshop', owner_id: 'me', icon_url: null, message_styles: 'on' } as any];
const CHANNEL = { channel_id: 'c1', name: 'general', topic: 'release talk', server_id: 's1', my_permissions: ALL_PERMISSIONS.toString() };
const CHANNELS = [{ channel_id: 'c1', name: 'general', server_id: 's1', kind: 'text' } as any];
const NOOP = () => {};
const card: React.CSSProperties = { background: 'var(--cl-deep)', borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0 };

const App = () => {
    const retention = useRetentionPolicy('me');
    const [messages] = useState(MESSAGES);
    const jumpRef = useRef<((id: string) => void) | null>(null);
    (window as any).__feed = {
        ids: MESSAGES.map(m => m.id),
        el: () => document.querySelector('[data-chat-feed]') as HTMLElement | null,
        jumpTo: (id: string) => jumpRef.current?.(id),
        rows: () => document.querySelectorAll('[id^="msg-"]').length,
        nodes: () => document.getElementsByTagName('*').length,
    };
    return (
        <div style={{ display: 'flex', height: '100vh', width: '100vw', overflow: 'hidden', background: 'var(--cl-abyss)', color: 'var(--cl-text)' }}>
            <nav style={{ width: 72, flex: 'none' }} />
            <div style={{ flex: 1, minWidth: 0, display: 'flex', padding: '6px 10px 10px 2px' }}>
                <main style={{ ...card, flex: 1, minWidth: 0, position: 'relative', background: 'var(--cl-abyss)' }}>
                    <ChatPane
                        bundleReady
                        activeChat={{ id: CHANNEL.channel_id }}
                        activeChannel={CHANNEL}
                        emojisChangedEvent={null}
                        serverChannels={CHANNELS}
                        serverCategories={[]}
                        onNavigateToChannel={NOOP}
                        messages={messages}
                        messagesFetching={false}
                        onMessageSent={NOOP}
                        onChannelMessageSent={NOOP}
                        onPatchSentMessage={NOOP}
                        typingUsers={new Set()}
                        sendTypingEvent={NOOP}
                        readReceipts={{}}
                        sendReadReceipt={NOOP}
                        showReadReceipts
                        activeCall={null}
                        onCallChange={NOOP}
                        retention={retention}
                        friendStatuses={{}}
                        serverSavedIds={[]}
                        pinnedMsgIds={[]}
                        onPinMessage={NOOP}
                        onUnpinMessage={NOOP}
                        onServerSaveMessage={NOOP}
                        onServerUnsaveMessage={NOOP}
                        pinnedSidebarExpanded={false}
                        onTogglePinnedSidebar={NOOP}
                        channelSearchOpen={false}
                        onOpenPinnedCallOverlay={NOOP}
                        pinnedSearchQuery=""
                        onOpenProfile={NOOP}
                        avatarUpdatedEvent={null}
                        memberRoleColors={{}}
                        serverMemberNicknames={{}}
                        convType="server"
                        servers={SERVERS}
                        onInviteJoin={NOOP}
                        onInviteCodeClick={NOOP}
                        channelPermissions={BigInt(CHANNEL.my_permissions)}
                        channelKeyMissing={false}
                        channelKeyCoolingOff={false}
                        historyGaps={[]}
                        historyStart
                        onFillHistoryGap={async () => ({ shown: 0, progressed: false })}
                        jumpToMessageRef={jumpRef}
                        myUserId="me"
                        onReport={NOOP}
                    />
                </main>
            </div>
        </div>
    );
};

(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* */ }
    secureLocalStore.setItem('cipherline_user_id', 'me');
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    createRoot(document.getElementById('root')!).render(<ToastProvider><App /></ToastProvider>);
})();
