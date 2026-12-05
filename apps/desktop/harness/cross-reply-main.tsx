/* eslint-disable -- harness, not shipped */
/**
 * Cross-channel replies: the REAL ChatPane, the REAL useCrossChannelReplies hook and the REAL CrossReplyQuote /
 * CrossReplyChip, under a stand-in for the two things Dashboard does around them (hold the pending reply above the
 * remounting pane, switch channels / queue the jump). Messages are already-decrypted rows, exactly the shape the app
 * stores, carrying the per-reader annotation the API sends (`reply_to_channel_id` / `reply_unavailable`).
 *
 * Query: ?theme=dark|light  ?as=insider|outsider  ?scene=insider|outsider|chip|chip-source|loading|flow
 *   insider / outsider : #general as a member who CAN / CANNOT see #staff (the source of one reply)
 *   chip               : a reply picked in #announcements, now in #general
 *   chip-source        : the same, still in #announcements (read-only for this member)
 *   loading            : the original's fetch never answers (the loading state)
 *   flow               : start in #announcements, nothing picked (the driver clicks through)
 * Window: __xcr.state() -> { active, pending, posts }
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/utils/clPhysics';
import { loadWebFonts } from '../src/utils/webFonts';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/formatting.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import ChatPane from '../src/components/ChatPane';
import { ToastProvider } from '../src/contexts/ToastContext';
import { useRetentionPolicy } from '../src/hooks/useRetentionPolicy';
import secureLocalStore from '../src/utils/secureLocalStore';
import { useCrossChannelReplies } from '../src/hooks/useCrossChannelReplies';
import type { PendingReply } from '../src/utils/crossChannelReply';
import { Permissions } from '@cipherline/shared';

loadWebFonts();
const q = new URLSearchParams(location.search);
const themeParam = q.get('theme') ?? 'dark';
{
    const setPref = (engine as any).setThemePreference as undefined | ((p: string, host: object) => Promise<void>);
    if (setPref) void setPref(themeParam, {}); else engine.applyTheme(themes.resolveTheme(themeParam));
}
const scene = q.get('scene') ?? 'insider';
const persona = q.get('as') ?? (scene === 'outsider' ? 'outsider' : 'insider');

const id = (p: string, n: number) => `${p}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = { user_id: id('a', 1), device_id: id('d', 1), token: 'harness', name: 'dawson' };
(window as any).__HARNESS = { importer: ME };
const MIRA = id('a', 2), JUN = id('a', 3), SOL = id('a', 4);
const NAMES: Record<string, string> = { [ME.user_id]: 'dawson', [MIRA]: 'mira', [JUN]: 'jun', [SOL]: 'sol' };
const SID = id('5', 1);
const ANN = id('c', 1), GEN = id('c', 2), STAFF = id('c', 3), RULES = id('c', 4);
const ALL = (Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY | Permissions.SEND_MESSAGES | Permissions.ADD_REACTIONS | Permissions.EMBED_LINKS).toString();
const READ_ONLY = (Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY | Permissions.ADD_REACTIONS).toString();
const chan = (channel_id: string, name: string, my_permissions: string, position: number) =>
    ({ channel_id, server_id: SID, kind: 'text' as const, name, topic: null, icon_emoji: null, icon_name: null, position, parent_category_id: null, my_permissions });
const ALL_CHANNELS = [chan(ANN, 'announcements', READ_ONLY, 0), chan(RULES, 'rules', READ_ONLY, 1), chan(GEN, 'general', ALL, 2), chan(STAFF, 'staff', ALL, 3)];
const CHANNELS = persona === 'outsider' ? ALL_CHANNELS.filter(c => c.channel_id !== STAFF) : ALL_CHANNELS;

const T0 = Date.parse('2026-11-27T15:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const msg = (mid: string, cid: string, who: string, min: number, text: string, extra: Record<string, unknown> = {}) => ({
    id: mid, conversation_id: cid, sender_user_id: who, sender_device_id: `dev-${who}`, timestamp: at(min),
    content: { client_msg_id: mid, type: 'text', text, ...(extra.reply_to_id ? { reply_to_id: extra.reply_to_id } : {}) },
    ...(extra.reply_to_channel_id ? { reply_to_channel_id: extra.reply_to_channel_id } : {}),
    ...(extra.reply_unavailable ? { reply_unavailable: true } : {}),
});

const M_WELCOME = id('e', 1), M_ANN = id('e', 2), M_ANN_DEL = id('e', 3), M_ANN_LATER = id('e', 4), M_STAFF = id('e', 5);
const G1 = id('f', 1), G2 = id('f', 2), G3 = id('f', 3), G4 = id('f', 4), G5 = id('f', 5), G6 = id('f', 6);
/** Everything the "server" holds; what this device has cached starts smaller (the originals are fetched). */
const SERVER: Record<string, any[]> = {
    [ANN]: [
        msg(M_WELCOME, ANN, SOL, 0, 'Welcome to Pixel Farm Co-op! Read #rules first, then say hi in #general.'),
        msg(M_ANN, ANN, MIRA, 30, 'Server maintenance tonight at 22:00 UTC. Voice channels will drop for about 10 minutes while we move hosts.'),
        msg(M_ANN_LATER, ANN, SOL, 50, 'Patch notes for the harvest event are pinned. Have fun!'),
    ],
    [STAFF]: [msg(M_STAFF, STAFF, SOL, 20, 'Heads up: the new posting rules go live on Friday. Please read the draft before then.')],
    [RULES]: [msg(id('e', 9), RULES, SOL, 1, 'Be kind. No spam. Keep it about farming (mostly).')],
};
const TOMBSTONES = new Set([M_ANN_DEL]);
const replyTo = (cid: string) => persona === 'outsider' && cid === STAFF ? { reply_unavailable: true } : { reply_to_channel_id: cid };
const INITIAL: Record<string, any[]> = {
    [ANN]: scene === 'chip' || scene === 'chip-source' || scene === 'flow' ? [...SERVER[ANN]] : [SERVER[ANN][0], SERVER[ANN][2]],
    [RULES]: [...SERVER[RULES]],
    [STAFF]: persona === 'outsider' ? [] : [...SERVER[STAFF]],
    [GEN]: [
        msg(G1, GEN, JUN, 40, 'morning all 👋'),
        msg(G2, GEN, SOL, 41, 'Rules update lands Friday. Details coming in #announcements.', { reply_to_id: M_STAFF, ...replyTo(STAFF) }),
        msg(G3, GEN, MIRA, 44, 'anyone around for a quick game tonight?'),
        msg(G4, GEN, JUN, 52, 'Will voice really drop for the whole 10 minutes? Asking for my raid group 😅', { reply_to_id: M_ANN, ...replyTo(ANN) }),
        msg(G5, GEN, ME.user_id, 55, 'Thanks for the heads up, I moved our session to tomorrow.', { reply_to_id: M_ANN_DEL, ...replyTo(ANN) }),
        msg(G6, GEN, MIRA, 57, 'count me in!', { reply_to_id: G3 }),
    ],
};

const posts: any[] = [];
const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)));
(window as any).electronAPI = {
    platform: 'linux',
    // Stand-in sender-key engine: base64 of the JSON, so the driver can read what WOULD be encrypted.
    encryptChannelMessage: async (json: string) => ({ epoch: 1, nonce_b64: b64('nonce'), ciphertext_b64: b64(json), signature_b64: b64('sig') }),
};

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const sortByTime = (rows: any[]) => [...rows].sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));

const App: React.FC = () => {
    const retention = useRetentionPolicy(ME.user_id);
    const [active, setActive] = React.useState(scene === 'chip-source' || scene === 'flow' ? ANN : GEN);
    const [threads, setThreads] = React.useState<Record<string, any[]>>(INITIAL);
    const [pending, setPending] = React.useState<PendingReply | null>(scene === 'chip' || scene === 'chip-source'
        ? { serverId: SID, channelId: ANN, messageId: M_ANN, authorName: 'mira', snippet: SERVER[ANN][1].content.text.slice(0, 120) }
        : null);
    const [jump, setJump] = React.useState<{ channelId: string; messageId: string; seq: number } | null>(null);
    const seq = React.useRef(0);
    const visible = React.useMemo(() => new Set(CHANNELS.map(c => c.channel_id)), []);

    const crossReplies = useCrossChannelReplies({
        fetchRows: async (cid, ids) => {
            (window as any).__fetches = [...((window as any).__fetches ?? []), { cid, ids }];
            if (scene === 'loading') await new Promise(() => undefined);
            await sleep(250);
            if (!visible.has(cid)) throw Object.assign(new Error('403'), { response: { status: 403 } });
            return ids.flatMap(mid => TOMBSTONES.has(mid) ? [{ id: mid, deleted: true }] : (SERVER[cid] ?? []).filter(r => r.id === mid));
        },
        ingest: async (cid, rows) => {
            const full = rows.map(r => (SERVER[cid] ?? []).find(x => x.id === r.id)).filter(Boolean);
            setThreads(t => ({ ...t, [cid]: sortByTime([...(t[cid] ?? []).filter(m => !full.some(f => f.id === m.id)), ...full]) }));
            return full.map(r => r.id);
        },
        threadOf: cid => threads[cid],
        channelKnown: cid => visible.has(cid),
        navigate: (cid, mid) => { setJump({ channelId: cid, messageId: mid, seq: ++seq.current }); setActive(cid); },
    });
    (window as any).__xcr = { state: () => ({ active, pending, posts, jump }), ids: { ANN, GEN, STAFF, M_ANN, M_STAFF, G2, G4, G5, G6 } };

    const channel = CHANNELS.find(c => c.channel_id === active)!;
    return (
        <div id="dash" style={{ display: 'flex', height: '100vh', width: '100vw', overflow: 'hidden', background: 'var(--cl-abyss)', color: 'var(--cl-text)' }}>
            <nav style={{ width: 72, flex: 'none', background: 'var(--cl-deep)' }} />
            <aside style={{ width: 232, flex: 'none', padding: '14px 10px', display: 'flex', flexDirection: 'column', gap: 2, background: 'var(--cl-deep)', borderRight: 'var(--cl-hairline)' }}>
                <div style={{ fontWeight: 700, padding: '4px 8px 12px', fontFamily: 'var(--cl-font-display)' }}>Pixel Farm Co-op</div>
                {CHANNELS.map(c => (
                    <button key={c.channel_id} data-channel={c.name} onClick={() => setActive(c.channel_id)}
                        style={{ textAlign: 'left', padding: '6px 10px', borderRadius: 8, border: 0, cursor: 'pointer', font: 'inherit', fontSize: 14,
                            background: c.channel_id === active ? 'var(--cl-surface)' : 'transparent', color: c.channel_id === active ? 'var(--cl-text)' : 'var(--cl-muted)' }}>
                        # {c.name}
                    </button>
                ))}
            </aside>
            <main id="chat" style={{ flex: 1, minWidth: 0, position: 'relative', display: 'flex', flexDirection: 'column', padding: '6px 10px 10px 8px' }}>
                <div style={{ flex: 1, minHeight: 0, borderRadius: 16, overflow: 'hidden', display: 'flex', flexDirection: 'column', background: 'var(--cl-abyss)' }}>
                    <ChatPane
                        key={active}
                        bundleReady activeChat={{ id: active, title: channel.name }} activeChannel={channel as any} emojisChangedEvent={null}
                        serverChannels={CHANNELS as any} serverCategories={[]} onNavigateToChannel={(c: any) => setActive(c.channel_id ?? c)}
                        messages={threads[active] ?? []} messagesFetching={false} onMessageSent={() => {}}
                        onChannelMessageSent={(m: any) => setThreads(t => ({ ...t, [active]: sortByTime([...(t[active] ?? []), m]) }))}
                        onPatchSentMessage={(_k: any, cid: string, clientId: string, patch: any) => setThreads(t => ({ ...t, [cid]: (t[cid] ?? []).map(m => (m.id === clientId || m.content?.client_msg_id === clientId ? { ...m, ...patch } : m)) }))}
                        typingUsers={new Set()} sendTypingEvent={() => {}} readReceipts={{}} sendReadReceipt={() => {}} showReadReceipts
                        activeCall={null} onCallChange={() => {}} friendStatuses={{}} retention={retention}
                        serverSavedIds={[]} pinnedMsgIds={[]} onPinMessage={() => {}} onUnpinMessage={() => {}}
                        pinnedSidebarExpanded={false} onTogglePinnedSidebar={() => {}} onOpenPinnedCallOverlay={() => {}}
                        pinnedSearchQuery="" avatarUpdatedEvent={null} memberRoleColors={{}} serverMemberNicknames={NAMES}
                        convType="server" servers={[{ id: SID, server_id: SID, name: 'Pixel Farm Co-op', owner_id: SOL } as any]} onInviteJoin={() => {}} onInviteCodeClick={() => {}}
                        channelPermissions={BigInt(channel.my_permissions)} channelKeyMissing={false} channelKeyCoolingOff={false}
                        historyGaps={[]} historyStart onFillHistoryGap={async () => ({ shown: 0, progressed: false })}
                        onLoadMessageContext={async (cid: string) => { await sleep(150); setThreads(t => ({ ...t, [cid]: sortByTime([...(t[cid] ?? []).filter(m => !(SERVER[cid] ?? []).some(s => s.id === m.id)), ...(SERVER[cid] ?? [])]) })); return true; }}
                        pendingReply={pending} onPendingReplyChange={setPending}
                        crossReplies={crossReplies}
                        pendingJump={jump} onPendingJumpConsumed={(s: number) => setJump(j => (j && j.seq === s ? null : j))}
                        myUserId={ME.user_id}
                    />
                </div>
            </main>
        </div>
    );
};

(window as any).__posts = posts;
(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* a cold store is fine for a harness */ }
    secureLocalStore.setItem('cipherline_user_id', ME.user_id);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    createRoot(document.getElementById('root')!).render(<ToastProvider><App /></ToastProvider>);
    (window as any).__booted = true;
})();
