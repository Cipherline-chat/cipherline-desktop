import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { realGame } from '../utils/richPresence';
import type { CallTitleOf } from '../utils/callNaming';
import { motion, AnimatePresence } from 'framer-motion';
import type { KeysSignal } from './mascot/Keys';
import { HomeKeys, type PlayVerdict } from './mascot/HomeKeys';
import { HomeAmbient } from './HomeAmbient';
import { HolidayLights } from './HolidayLights';
import { FromYourServers } from './modstate/FromYourServers';
import { useAmbientMotion } from '../hooks/useAmbientMotion';
import { useEffectsEnabled } from '../utils/a11y/motionPrefs';
import { EncryptedAvatar } from './EncryptedAvatar';
import { HomeStatusDot } from './HomeStatusDot';
import { resolvePresenceWithMobile } from '../utils/activeNow';
import { preloadAvatars } from '../hooks/useEncryptedAvatar';
import type { ChannelInfo, ServerInfo, HuddleCallInfo } from '../hooks/useServers';
import type { FriendStatusEntry, UserStatus } from '../hooks/useUserStatus';
import type { HomeKeysMirror } from './mascot/HomeKeys';
import { ServerIcon } from './server/ServerIcon';
import secureLocalStore from '../utils/secureLocalStore';
import { type PinnedHomeItem } from '../utils/homePins';
import { HomePinsGrid, type PinDnd } from './HomePinsGrid';
import { pickRecent } from '../utils/homeRecents';
import {
    resolvePinnedChannelAction,
    type LocalCallSession,
} from '../utils/homeActiveCalls';
import type { HomeCallEntry } from './HomeCallsTile';
import { SpotlightCalls, NeedsSplit, HomeOnboarding, HomeDiscover, HomeHead, type NeedRow } from './home/HomeSpotlight';
import { onboardingView, onboardingHiddenKey } from '../utils/homeSpotlight';
import { useBackupState, useBackupNudge } from '../hooks/useBackupState';
import { ClInput } from './cl';
import { useEscape } from '../hooks/useEscape';
import { shouldSpeak, pokeReaction, SLEEPY_AT } from '../utils/keysBrain';
import { pokeLine, sleepyLine, type KeysContext } from '../utils/keysObservations';
import { playSound } from '../utils/notificationSounds';
import { useNotificationPrefs } from '../contexts/NotificationContext';
import { APP_VERSION } from '../constants';
import { usePlayfulLine } from '../hooks/useEasterEggs';
import { EMPTY_SEARCH_POOL } from '../utils/eggPools';
import { hashSeed } from '../utils/easterEggs';
import '../styles/home-deck.css';
import { t } from '../i18n';
import { homeGreeting, homeDateLine } from '../utils/homeSnapshot';
import { homePill, resolveBadge, type BadgeState, type HomePill, type NotifMode } from '../utils/unreadBadges';

// ── Types ──────────────────────────────────────────────────────────────────────

export type { PinnedHomeItem } from '../utils/homePins';
// Kept exported from here — it was part of this module's surface before the
// decision logic moved to utils/backupNudge.ts.
export type { BackupNudge } from '../utils/backupNudge';

interface HomePanelProps {
    userId: string;
    displayName: string;
    token: string | null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    conversations: any[];
    unreadCounts: Record<string, number>;
    mentionCounts: Record<string, number>;
    /** Persisted per-conversation last-activity clock (ms epoch) — survives restarts. */
    lastActivityAt?: Record<string, number>;
    presence: Record<string, boolean>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    friends?: { accepted: any[] } | null;
    servers: ServerInfo[];
    serverChannels: Record<string, ChannelInfo[]>;
    voiceParticipants: Record<string, string[]>;
    huddleCalls: Record<string, HuddleCallInfo[]>;
    callTitle?: CallTitleOf;
    /** server_id → (user_id → avatar attachment id). Same map ServerContextPanel/
     *  SidebarConference use for in-call avatars — populated per-server as its
     *  panel mounts, so it's best-effort here: a server you haven't opened
     *  this session won't have an entry yet and its "Happening now" participants
     *  fall back to the color-avatar placeholder until you do. */
    serverMemberAvatarMaps?: Record<string, Record<string, string | null>>;
    /** user_id → display name, seeded server-side (see Dashboard) so it
     *  covers people in servers this session never opened. Used only for the
     *  Friends section's "who's with them" call tooltip — falls back to
     *  'Someone' per-name, same as the server rail's own hover roster. */
    voiceUserNames?: Record<string, string>;
    /** user_id → avatar attachment id, seeded server-side and kept live by the
     *  presence JOIN events (see Dashboard). The cross-server fallback for the
     *  deck's participant faces: `serverMemberAvatarMaps` only covers a server
     *  whose panel has mounted, which a "Happening now" call in a server you
     *  have not opened this session by definition is not — so without this the
     *  deck rendered the colour placeholder for those people every time. */
    voiceUserAvatarIds?: Record<string, string>;
    /** Per-server unread/mention rollup — the SAME object the server rail
     *  badges render from (Dashboard's serverRailBadges.byServer, computed by
     *  utils/unreadBadges). Passed in rather than recomputed so the deck and
     *  the rail can never disagree about what a server owes you. */
    serverBadges?: Record<string, { unread: number; mentions: number }>;
    /** server_id → exactly what that server's rail tile draws (Dashboard's
     *  serverRailTileBadges: each channel weighed in its own level). The deck's
     *  server pills use this so a server the rail shows grey or nothing for
     *  looks the same here. Absent → the raw serverBadges totals, loud. */
    serverTileBadges?: Record<string, BadgeState>;
    /** A conversation's effective notification mode (mute folded in as
     *  'none'), the same one its rail tile uses. Absent → 'all'. */
    conversationMode?: (conversationId: string) => NotifMode;
    /** server_id → ms epoch of the newest message in any of its channels. The
     *  server-side counterpart to lastActivityAt; see Dashboard. */
    serverLastActivityAt?: Record<string, number>;
    pinnedItems: PinnedHomeItem[];
    /** Live friend presence detail (status / custom status / game) keyed by
     *  user id — already flowing over the socket, see useUserStatus. */
    friendStatuses?: Record<string, FriendStatusEntry>;
    /** What THIS client is connected to (Dashboard's activeVoiceChannelId /
     *  activeHuddleCallId). `voiceParticipants` / `huddleCalls` only describe
     *  server-side membership, so without this the deck cannot tell the call
     *  you're sitting in apart from the ones you could join — see
     *  utils/homeActiveCalls. */
    localCallSession?: LocalCallSession | null;
    /** This client is connected to a call of any kind (DM, group, voice
     *  channel, huddle). Not derivable from `localCallSession`, which is
     *  always an object and only knows voice channels and huddles. */
    inAnyCall?: boolean;
    /** The easter-egg game's gate and opener, owned by Dashboard (hooks/useFirewallGame)
     *  so the one FirewallOverlay can also open from the rail. HomeKeys asks the
     *  verdict when a spam streak completes, then opens. */
    canPlayGame: () => PlayVerdict;
    onPlayGame: () => void;
    /** Your own presence and game, for Keys to mirror (HomeKeys). */
    myStatus?: UserStatus;
    gaming?: boolean;
    isPro?: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    onSelectConversation: (conv: any) => void;
    onJoinVoiceChannel: (channel: ChannelInfo) => void;
    onJoinHuddleCall: (callId: string, displayName: string) => void;
    onSelectServer?: (serverId: string) => void;
    /** Navigate straight to a (text) channel — server view + this exact
     *  channel selected. Used by a pinned channel card: unlike
     *  onJoinVoiceChannel, this never attempts to join anything, so it's
     *  correct for the only channel kind AddPinCard actually lets a user pin.
     *  See utils/homeActiveCalls' resolvePinnedChannelAction. */
    onOpenChannel?: (channel: ChannelInfo) => void;
    onPin: (item: PinnedHomeItem) => void;
    onUnpin: (item: PinnedHomeItem) => void;
    /** Move a pin to final position `toIndex` of the grid's VISIBLE order
     *  (drag or Alt+Arrow). Dashboard applies utils/homePins' moveVisiblePin
     *  through the same pins setter, so the order persists/backs up as array
     *  order. Absent = the grid can't be reordered. */
    onReorderPins?: (key: string, toIndex: number, visibleKeys: string[]) => void;
    onOpenStorage: () => void;
    /** The first live-call snapshot has arrived (Dashboard's voice seed). Until
     *  then the Spotlight claims nothing about calls. Absent = known. */
    callsKnown?: boolean;
    /** Discover is open to this account (useDiscoveryVisible). */
    discoveryVisible?: boolean;
    /** Open Discover, at one listing's preview when a slug is given. */
    onOpenDiscover?: (slug?: string) => void;
    /** The Friends page (add a friend, call someone). */
    onOpenFriends?: () => void;
    /** The Create Server dialog (which also holds the Discord import). */
    onCreateServer?: () => void;
    /** Copy the account's invite (referral) link; resolves true when copied. */
    onCopyInviteLink?: () => Promise<boolean>;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

// Keys quips live in utils/eggPools.ts (KEYS_QUIPS) so the personality-
// doctrine tests cover the pool.

function relativeTime(dateStr: string | undefined | null): string {
    if (!dateStr) return '';
    const diff = Date.now() - new Date(dateStr).getTime();
    if (diff < 0) return 'just now';
    const mins = Math.floor(diff / 60_000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(diff / 3_600_000);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(diff / 86_400_000);
    return `${days}d ago`;
}

/** Deterministic hue from a user/entity id string for placeholder avatars. */
function idToHue(id: string): number {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) & 0xffffffff;
    return Math.abs(h) % 360;
}

// ── Pin card ───────────────────────────────────────────────────────────────────

type ResolvedPin =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    | { kind: 'conversation'; item: PinnedHomeItem; conv: any }
    | { kind: 'channel'; item: PinnedHomeItem; channel: ChannelInfo; server: ServerInfo }
    | { kind: 'server'; item: PinnedHomeItem; server: ServerInfo };

/** A pin's display name — the card title, and what reorder announcements say. */
function resolvedPinName(entry: ResolvedPin): string {
    return entry.kind === 'conversation' ? (entry.conv.title || t('Chat'))
        : entry.kind === 'server' ? entry.server.name
        : entry.channel.name;
}

/** One "Pick back up" card: a conversation or a server, both carrying the two
 *  values the section ranks on so the sort never has to branch on kind. */
type RecentItem = {
    key: string;
    /** 2 = mentions you, 1 = unread, 0 = quiet. */
    attention: number;
    /** ms epoch of the newest known activity; 0 when nothing is cached. */
    activity: number;
    /** What the card's count draws (utils/unreadBadges.homePill); null = none. */
    pill: HomePill | null;
} & (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    | { kind: 'conversation'; conv: any }
    | { kind: 'server'; server: ServerInfo }
);

/** A card's count, drawn the way its rail tile would (utils/unreadBadges.homePill):
 *  the red "named you" pill for a mention, the counted lume pill for a source
 *  that pings, the grey dot (no number, like the rail's quiet badge) for an
 *  @mentions-only source. Nothing for null. */
const HomeCountPill: React.FC<{ pill: HomePill | null }> = ({ pill }) => {
    if (!pill) return null;
    if (pill.style === 'quiet') return <span className="hd-pill hd-pill--quiet" role="img" aria-label={t('Unread')} />;
    return <span className={`hd-pill${pill.style === 'named' ? ' hd-pill--named' : ''}`}>{pill.count}</span>;
};

/** Ranking weight: a mention first, then anything new (loud or quiet), then nothing. */
const pillAttention = (pill: HomePill | null): number => (pill?.style === 'named' ? 2 : pill ? 1 : 0);

const PinCard: React.FC<{
    entry: ResolvedPin;
    /** Resolved by the parent (see convAvatarId) so a pinned DM uses the same
     *  freshest-source-wins lookup every other row on the deck does. */
    avatarId?: string | null;
    token: string | null;
    pill: HomePill | null;
    /** True only for a `channel`-kind pin whose channel is the voice channel
     *  this client is ALREADY connected to (resolvePinnedChannelAction ===
     *  'navigate'). Clicking still does something honest (onOpen navigates
     *  instead of re-joining) — this just makes the card say so, rather than
     *  silently changing what "Join"-shaped click behaviour means. */
    inCall?: boolean;
    onOpen: () => void;
    onUnpin: () => void;
    /** Reorder wiring from HomePinsGrid (absent for a plain card). */
    dnd?: PinDnd;
}> = ({ entry, avatarId, token, pill, inCall, onOpen, onUnpin, dnd }) => {
    const name = resolvedPinName(entry);
    const sub = entry.kind === 'conversation'
        ? (entry.conv.type === 'group' ? 'Group' : 'Direct message')
        : entry.kind === 'server' ? 'Server'
        : inCall ? `In call · ${entry.server.name}`
        : entry.server.name;

    return (
        <div className="hd-card" onClick={onOpen} role="button"
             // The ghost under the pointer is a picture, not a second control.
             tabIndex={dnd?.state === 'overlay' ? -1 : 0}
             aria-hidden={dnd?.state === 'overlay' ? true : undefined}
             ref={dnd?.setNodeRef}
             data-pin-key={dnd?.state === 'overlay' ? undefined : dnd?.pinKey}
             data-dnd={dnd?.state}
             aria-describedby={dnd?.describedBy}
             aria-keyshortcuts={dnd?.onReorderKeyDown ? 'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown' : undefined}
             {...dnd?.listeners}
             style={{ ...dnd?.style, ['--hd-hue' as string]: String(idToHue(entry.kind === 'conversation' ? entry.conv.conversation_id : entry.server.server_id)) }}
             onKeyDown={e => {
                 if (dnd?.onReorderKeyDown?.(e)) return;
                 if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); }
             }}>
            {entry.kind === 'conversation' ? (
                <span className="hd-av">
                    <EncryptedAvatar
                        attachmentId={avatarId ?? entry.conv.avatar_url}
                        userId={entry.conv.other_user_id ?? null}
                        token={token}
                        className="w-full h-full"
                        fallbackSize={12}
                        isGroup={entry.conv.type === 'group'}
                        disableClickProfile
                    />
                </span>
            ) : (
                // Server AND channel pins show the server's icon: a pinned
                // channel's card already names the channel, and the icon is
                // what tells you which server it lives in.
                <ServerIcon
                    serverId={entry.server.server_id}
                    name={entry.server.name}
                    attachmentId={entry.server.icon_attachment}
                    keyB64={entry.server.icon_key_b64}
                    nonceB64={entry.server.icon_nonce_b64}
                    token={token}
                    className="hd-chip"
                />
            )}

            <span className="hd-cardbody">
                <span className="hd-cardname">{name}</span>
                <span className="hd-cardsub">{sub}</span>
            </span>

            <HomeCountPill pill={pill} />

            <button
                className="hd-unpin"
                onClick={e => { e.stopPropagation(); onUnpin(); }}
                aria-label={t('Unpin {name}', { name })}
                title={t('Unpin')}
            >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                     strokeWidth="3" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
        </div>
    );
};


// ── Add-pin card + search popover ──────────────────────────────────────────────

const AddPinCard: React.FC<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    conversations: any[];
    serverChannels: Record<string, ChannelInfo[]>;
    servers: ServerInfo[];
    pinnedItems: PinnedHomeItem[];
    token: string | null;
    onPin: (item: PinnedHomeItem) => void;
}> = ({ conversations, serverChannels, servers, pinnedItems, token, onPin }) => {
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    // Egg: the empty-search line rotates per query (every line still starts "No matches.").
    const noMatchLine = usePlayfulLine('No matches', EMPTY_SEARCH_POOL, hashSeed(search));
    const wrapRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (open) setTimeout(() => inputRef.current?.focus(), 50);
    }, [open]);

    useEscape(() => setOpen(false), open);

    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, [open]);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
    const pinnedConvIds = new Set(pinnedItems.filter(p => p.type === 'conversation').map(p => (p as any).id));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
    const pinnedChannelIds = new Set(pinnedItems.filter(p => p.type === 'channel').map(p => (p as any).channelId));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
    const pinnedServerIds = new Set(pinnedItems.filter(p => p.type === 'server').map(p => (p as any).serverId));

    const q = search.toLowerCase();
    const matchingConvs = conversations.filter(c =>
        !pinnedConvIds.has(c.conversation_id) &&
        (c.title || '').toLowerCase().includes(q)
    ).slice(0, 5);

    const allChannels = Object.values(serverChannels).flat().filter(ch => ch.kind === 'text');
    const matchingChannels = allChannels.filter(ch =>
        !pinnedChannelIds.has(ch.channel_id) &&
        ch.name.toLowerCase().includes(q)
    ).slice(0, 5);

    const matchingServers = servers.filter(sv =>
        !pinnedServerIds.has(sv.server_id) &&
        sv.name.toLowerCase().includes(q)
    ).slice(0, 5);

    const hasResults = matchingConvs.length > 0 || matchingChannels.length > 0 || matchingServers.length > 0;

    return (
        <div ref={wrapRef} style={{ position: 'relative', flexShrink: 0 }}>
            <button
                className="hd-addcard"
                onClick={() => setOpen(v => !v)}
                style={{ width: '100%', height: '100%', minHeight: 48 }}
                aria-label={t('Pin something to home')}
            >
                <span style={{ fontSize: 15, lineHeight: 1 }}>+</span>
                <span>{t('Pin something')}</span>
            </button>

            <AnimatePresence>
                {open && (
                    <motion.div
                        initial={{ opacity: 0, y: 6, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 4, scale: 0.97 }}
                        transition={{ duration: 0.18, ease: 'easeOut' }}
                        className="hd-pinpop"
                        style={{
                            position: 'absolute', top: 'calc(100% + 8px)', left: 0, zIndex: 200,
                            width: 240, background: 'var(--cl-raise)',
                            border: '1.5px solid var(--cl-border)',
                            borderRadius: 'var(--cl-r-md)',
                            boxShadow: 'var(--cl-shadow-menu)', overflow: 'hidden',
                        }}
                    >
                        <div style={{ padding: '10px 10px 6px' }}>
                            {/* ClInput (the kit's .inp) instead of a bare <input> — it was
                                only using cl-* tokens for color, but outline:'none' with no
                                focus replacement left keyboard users with zero focus
                                indicator. .inp:focus already has the correct lume glow; the
                                style overrides below just fit it into this tight 240px
                                popover (kit default padding/radius is sized for full forms). */}
                            <ClInput
                                ref={inputRef}
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                                placeholder={t('Search servers, chats & channels…')}
                                style={{
                                    width: '100%', borderRadius: 'var(--cl-r-sm)', padding: '8px 10px',
                                    fontSize: 13, boxSizing: 'border-box',
                                }}
                            />
                        </div>

                        <div style={{ maxHeight: 240, overflowY: 'auto', padding: '0 6px 8px' }}>
                            {!hasResults && (
                                <div style={{ padding: '10px 6px', color: 'var(--cl-faint)', fontSize: 12.5, textAlign: 'center' }}>
                                    {search ? noMatchLine : t('Start typing to search')}
                                </div>
                            )}
                            {matchingServers.length > 0 && (
                                <>
                                    <div style={{ padding: '6px 6px 2px', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--cl-faint)' }}>{t('Servers')}</div>
                                    {matchingServers.map(sv => (
                                        <button
                                            key={sv.server_id}
                                            onClick={() => { onPin({ type: 'server', serverId: sv.server_id }); setOpen(false); setSearch(''); }}
                                            style={{
                                                width: '100%', display: 'flex', alignItems: 'center', gap: 8,
                                                padding: '7px 8px', borderRadius: 'var(--cl-r-sm)',
                                                border: 'none', background: 'none', cursor: 'pointer',
                                                color: 'var(--cl-text)', fontSize: 13, textAlign: 'left',
                                                fontFamily: 'var(--cl-font-body)',
                                            }}
                                            onMouseEnter={e => (e.currentTarget.style.background = 'var(--cl-surface)')}
                                            onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                                        >
                                            <span style={{ width: 22, height: 22, flexShrink: 0 }}>
                                                <ServerIcon
                                                    serverId={sv.server_id}
                                                    name={sv.name}
                                                    attachmentId={sv.icon_attachment}
                                                    keyB64={sv.icon_key_b64}
                                                    nonceB64={sv.icon_nonce_b64}
                                                    token={token}
                                                    className="w-full h-full rounded-md text-[9px]"
                                                />
                                            </span>
                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {sv.name}
                                            </span>
                                        </button>
                                    ))}
                                </>
                            )}
                            {matchingConvs.length > 0 && (
                                <>
                                    <div style={{ padding: '6px 6px 2px', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--cl-faint)' }}>{t('Chats')}</div>
                                    {matchingConvs.map(conv => (
                                        <button
                                            key={conv.conversation_id}
                                            onClick={() => { onPin({ type: 'conversation', id: conv.conversation_id }); setOpen(false); setSearch(''); }}
                                            style={{
                                                width: '100%', display: 'flex', alignItems: 'center', gap: 8,
                                                padding: '7px 8px', borderRadius: 'var(--cl-r-sm)',
                                                border: 'none', background: 'none', cursor: 'pointer',
                                                textAlign: 'left',
                                            }}
                                            onMouseEnter={e => (e.currentTarget.style.background = 'var(--cl-surface)')}
                                            onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                                        >
                                            <div style={{ width: 28, height: 28, borderRadius: 99, overflow: 'hidden', flexShrink: 0 }}>
                                                <EncryptedAvatar
                                                    attachmentId={conv.avatar_url ?? null}
                                                    userId={conv.other_user_id ?? conv.conversation_id}
                                                    isGroup={conv.type === 'group'}
                                                    token={token}
                                                    className="w-full h-full"
                                                    fallbackSize={12}
                                                    disableClickProfile
                                                />
                                            </div>
                                            <span style={{ fontSize: 13, color: 'var(--cl-text)', fontFamily: 'var(--cl-font-body)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {conv.title || t('Chat')}
                                            </span>
                                        </button>
                                    ))}
                                </>
                            )}
                            {matchingChannels.length > 0 && (
                                <>
                                    <div style={{ padding: '8px 6px 2px', fontSize: 10, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--cl-faint)' }}>{t('Channels')}</div>
                                    {matchingChannels.map(ch => {
                                        const srv = servers.find(s => s.server_id === ch.server_id);
                                        return (
                                            <button
                                                key={ch.channel_id}
                                                onClick={() => { onPin({ type: 'channel', channelId: ch.channel_id, serverId: ch.server_id }); setOpen(false); setSearch(''); }}
                                                style={{
                                                    width: '100%', display: 'flex', alignItems: 'center', gap: 8,
                                                    padding: '7px 8px', borderRadius: 'var(--cl-r-sm)',
                                                    border: 'none', background: 'none', cursor: 'pointer',
                                                    textAlign: 'left',
                                                }}
                                                onMouseEnter={e => (e.currentTarget.style.background = 'var(--cl-surface)')}
                                                onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                                            >
                                                <div style={{
                                                    width: 28, height: 28, borderRadius: 7, flexShrink: 0,
                                                    background: `hsl(${idToHue(ch.channel_id)}, 40%, 28%)`,
                                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                    fontSize: 12, color: 'var(--cl-text)',
                                                }}>
                                                    {ch.icon_emoji || '#'}
                                                </div>
                                                <div style={{ minWidth: 0 }}>
                                                    <div style={{ fontSize: 13, color: 'var(--cl-text)', fontFamily: 'var(--cl-font-body)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                        #{ch.name}
                                                    </div>
                                                    {srv && <div style={{ fontSize: 10.5, color: 'var(--cl-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{srv.name}</div>}
                                                </div>
                                            </button>
                                        );
                                    })}
                                </>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

// ── Main component ─────────────────────────────────────────────────────────────

export const HomePanel: React.FC<HomePanelProps> = ({
    userId, displayName, token,
    conversations, unreadCounts, mentionCounts, lastActivityAt, presence,
    friends,
    servers, serverChannels, voiceParticipants, huddleCalls, callTitle, serverMemberAvatarMaps, voiceUserNames, voiceUserAvatarIds,
    serverBadges, serverTileBadges, conversationMode, serverLastActivityAt, pinnedItems, friendStatuses, localCallSession, inAnyCall,
    myStatus = 'online', gaming = false, isPro = false, canPlayGame, onPlayGame,
    onSelectConversation, onJoinVoiceChannel, onJoinHuddleCall, onSelectServer, onOpenChannel,
    onPin, onUnpin, onReorderPins, onOpenStorage,
    callsKnown = true, discoveryVisible = false, onOpenDiscover, onOpenFriends, onCreateServer, onCopyInviteLink,
}) => {
    // Ambient motion (rising motes + decorative micro-loops) — device pref,
    // under Settings -> Accessibility -> Celebrations and effects (the toggle
    // is disabled there while effects are off, so the micro-loops stop too;
    // reduced motion stops them in home-deck.css).
    const [ambientPref] = useAmbientMotion();
    const effectsOn = useEffectsEnabled();
    const ambientOn = ambientPref && effectsOn;

    // Keys mascot state — the spoken line + a rotation counter (rule 3).
    const [keysSpeech, setKeysSpeech] = useState<string | null>(null);
    const quipSeqRef = useRef(0);
    const quipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const hasMentions = useMemo(() => Object.values(mentionCounts).some(n => n > 0), [mentionCounts]);
    const hasUnreads = useMemo(() => Object.values(unreadCounts).some(n => n > 0), [unreadCounts]);
    const keysSignal: KeysSignal = hasMentions ? 'alert' : hasUnreads ? 'pulse' : 'idle';

    useEffect(() => () => { if (quipTimerRef.current) clearTimeout(quipTimerRef.current); }, []);

    // The easter egg: spam Keys and he opens the loading screen's game (HomeKeys
    // + utils/keysBurst decide when). The game itself lives in Dashboard now
    // (hooks/useFirewallGame + the one FirewallOverlay it mounts), so the rail
    // Keys' right-click spam opens the very same instance from any view. Never
    // during a call, and a call starting closes it: both rules are the hook's.
    // NOT `!!localCallSession`: that object always exists (its two ids are
    // null outside a call), which kept Keys in his call pose and the game
    // shut for everyone, and it never covered DM / group calls at all.
    const inCall = !!inAnyCall;

    const { prefs: notifPrefs } = useNotificationPrefs();
    const notifPrefsRef = useRef(notifPrefs);
    useEffect(() => { notifPrefsRef.current = notifPrefs; }, [notifPrefs]);

    // What Keys can SEE — keysCtxRef, assigned AFTER the memos it reads (see
    // below friendActivity; reading them here would hit the temporal dead
    // zone). The click handler only dereferences at click time.
    const keysCtxRef = useRef<KeysContext | null>(null);

    const handleKeysClick = useCallback((count: number) => {
        // A soft blub accompanies every VISIBLE reaction (rule 12: the sound
        // rides the payoff, it never is one) — silent once he's asleep.
        if (pokeReaction(count) !== 'none') playSound('mascot', notifPrefsRef.current);
        // He doesn't narrate every poke — the animation is the payoff. Words
        // punctuate the ladder (shouldSpeak in keysBrain), and the FIRST line
        // of a streak is context-aware: he comments on what's actually on
        // screen (mentions, a call happening, 2am, no backup, the unread
        // pile...) before falling back to generic quips.
        if (!shouldSpeak(count)) return;
        const seq = quipSeqRef.current++;
        const line = count === SLEEPY_AT
            ? sleepyLine(seq)
            : pokeLine(keysCtxRef.current!, count, seq);
        if (quipTimerRef.current) clearTimeout(quipTimerRef.current);
        setKeysSpeech(line);
        quipTimerRef.current = setTimeout(() => setKeysSpeech(null), 3600);
    }, []);

    // Keys' activity reactions (HomeKeys, utils/keysPlay.ts) get the same soft
    // blub as a visible poke; their lines are his own, not the quip pool.
    const handleKeysReact = useCallback(() => { playSound('mascot', notifPrefsRef.current); }, []);

    // Greeting
    const hour = new Date().getHours();
    const greeting = homeGreeting(hour);
    const firstName = displayName.split(' ')[0] || displayName;

    // ── Avatar resolution ─────────────────────────────────────────────────────
    // `conversations[].avatar_url` is the primary source, but it is only ever
    // as fresh as the last GET /conversations: the API nulls a DM partner's
    // avatar unless the friendship is accepted AT QUERY TIME, and the array is
    // restored verbatim from the encrypted local cache on boot. So a peer who
    // set or changed a picture while this client was closed — or who became a
    // friend after the row was cached — reads as "no avatar" until something
    // forces a refetch, and the deck paints a placeholder it has no business
    // painting. The friends payload is refetched on mount and again on every
    // friend event, making it the fresher of the two; fall back to it.
    const friendAvatarById = useMemo(() => {
        const map: Record<string, string> = {};
        for (const f of friends?.accepted ?? []) {
            if (f?.user_id && f.avatar_url) map[f.user_id] = f.avatar_url;
        }
        return map;
    }, [friends]);

    /** Accepted friends' ids — ranks "Happening now" (calls with friends first). */
    const friendIds = useMemo(() => {
        const ids = new Set<string>();
        for (const f of friends?.accepted ?? []) if (f?.user_id) ids.add(f.user_id);
        return ids;
    }, [friends]);

    /** Attachment id to paint for a conversation row — freshest source first. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const convAvatarId = useCallback((conv: any): string | null => {
        if (conv?.avatar_url) return conv.avatar_url;
        if (conv?.other_user_id) return friendAvatarById[conv.other_user_id] ?? null;
        return null;
    }, [friendAvatarById]);

    // Resolved pinned items
    const resolvedPins = useMemo(() => {
        const allChannels = Object.values(serverChannels).flat();
        return pinnedItems.map(item => {
            if (item.type === 'conversation') {
                const conv = conversations.find(c => c.conversation_id === item.id);
                return conv ? { kind: 'conversation' as const, item, conv } : null;
            }
            if (item.type === 'server') {
                const server = servers.find(s => s.server_id === item.serverId);
                return server ? { kind: 'server' as const, item, server } : null;
            }
            const channel = allChannels.find(c => c.channel_id === item.channelId);
            const server = servers.find(s => s.server_id === item.serverId);
            return channel && server ? { kind: 'channel' as const, item, channel, server } : null;
        }).filter((x): x is NonNullable<typeof x> => x !== null);
    }, [pinnedItems, conversations, serverChannels, servers]);

    // Active calls (voice channels + huddle calls with participants).
    //
    // Every row carries a `row: HomeCallRow` identity so the "am I already in
    // this one?" question is answered by one tested matcher rather than an
    // ad-hoc id comparison at the render site — the two id spaces (voice
    // CHANNEL id vs. huddle CALL id) are easy to mix up, and mixing them up
    // silently mislabels sibling calls. See utils/homeActiveCalls.
    const activeCalls = useMemo<HomeCallEntry[]>(() => {
        const allChannels = Object.values(serverChannels).flat();

        const voiceCalls = Object.entries(voiceParticipants)
            .filter(([, uids]) => uids.length > 0)
            .map(([channelId, participantIds]) => {
                const channel = allChannels.find(c => c.channel_id === channelId);
                const server = servers.find(s => s.server_id === channel?.server_id);
                if (!channel || !server) return null;
                const entry: HomeCallEntry = {
                    key: `voice-${channelId}`, name: channel.name, channel, server, participantIds,
                    startedAt: null, // an always-on voice channel has no start time
                    row: { kind: 'voice', channelId },
                    onJoin: () => onJoinVoiceChannel(channel),
                };
                return entry;
            })
            .filter((x): x is NonNullable<typeof x> => x !== null);

        const huddles = Object.entries(huddleCalls)
            .flatMap(([huddleId, calls]) =>
                calls
                    .filter(c => c.participants.length > 0)
                    .map(c => {
                        const channel = allChannels.find(ch => ch.channel_id === huddleId);
                        const server = servers.find(s => s.server_id === channel?.server_id);
                        if (!channel || !server) return null;
                        const started = Date.parse(c.spawned_at);
                        const entry: HomeCallEntry = {
                            // The CALL's own name: a Calls channel can host several at once.
                            key: `huddle-${c.call_id}`, channel, server,
                            name: callTitle?.(channel, c.name || channel.name, c.participants) ?? (c.name || channel.name),
                            participantIds: c.participants,
                            startedAt: Number.isFinite(started) ? started : null,
                            row: { kind: 'huddle', callId: c.call_id, channelId: huddleId },
                            onJoin: () => onJoinHuddleCall(c.call_id, c.name || channel.name),
                        };
                        return entry;
                    })
                    .filter((x): x is NonNullable<typeof x> => x !== null)
            );

        return [...voiceCalls, ...huddles];
    }, [voiceParticipants, huddleCalls, serverChannels, servers, onJoinVoiceChannel, onJoinHuddleCall, callTitle]);

    // ── Pick back up ──────────────────────────────────────────────────────────
    // Conversations AND servers, ranked together: what needs you first, then
    // what moved last. Mentions outrank unreads outrank everything; within a
    // tier the persisted last-activity clock orders (it survives restarts; the
    // server-side updated_at is only a fallback for never-seen convs).
    //
    // Servers used to be missing from this section entirely — the deck's only
    // way back into one was the rail or a pin. They rank on the same two axes:
    // their unread/mention rollup is the rail's own badge object, and their
    // clock is the newest activity across their channels (serverLastActivityAt,
    // derived in Dashboard from the same cached channel messages).
    // One resolver per kind, shared by every card on the deck (Pick back up,
    // What you missed, pins), so none of them can disagree with the rail.
    const convPill = useCallback((id: string): HomePill | null => {
        const mention = mentionCounts[id] || 0;
        return homePill(resolveBadge(unreadCounts[id] || 0, mention, conversationMode?.(id) ?? 'all'), mention);
    }, [unreadCounts, mentionCounts, conversationMode]);
    const serverPill = useCallback((serverId: string): HomePill | null => {
        const raw = serverBadges?.[serverId];
        const tile = serverTileBadges ? serverTileBadges[serverId] : resolveBadge(raw?.unread ?? 0, raw?.mentions ?? 0);
        return homePill(tile, raw?.mentions ?? 0);
    }, [serverBadges, serverTileBadges]);

    const recentItems = useMemo<RecentItem[]>(() => {
        const convItems: RecentItem[] = conversations.map(c => {
            const pill = convPill(c.conversation_id);
            return {
                key: `conv-${c.conversation_id}`, kind: 'conversation', conv: c, pill,
                attention: pillAttention(pill),
                activity: lastActivityAt?.[c.conversation_id]
                    ?? new Date(c.updated_at || c.created_at || 0).getTime(),
            };
        });

        const serverItems: RecentItem[] = servers.map(srv => {
            const pill = serverPill(srv.server_id);
            return {
                key: `srv-${srv.server_id}`, kind: 'server', server: srv, pill,
                attention: pillAttention(pill),
                activity: serverLastActivityAt?.[srv.server_id] ?? 0,
            };
        });

        // Reserved-slot merge — see utils/homeRecents for why a straight top-N
        // of the union quietly drops every server.
        return pickRecent(convItems, serverItems);
    }, [conversations, servers, serverLastActivityAt, lastActivityAt, convPill, serverPill]);

    // ── What you missed ───────────────────────────────────────────────────────
    // Only conversations that actually need you, mentions first. This is the
    // one section that should empty out as you deal with it.
    const missedConvs = useMemo(() => {
        return conversations
            // What its rail tile would show: a muted conversation's (or one set
            // to nothing) plain unread doesn't "need you", its @mention does.
            .filter(c => convPill(c.conversation_id) !== null)
            .sort((a, b) => {
                const m = (mentionCounts[b.conversation_id] || 0 ? 1 : 0) - (mentionCounts[a.conversation_id] || 0 ? 1 : 0);
                if (m !== 0) return m;
                const at = lastActivityAt?.[a.conversation_id] ?? new Date(a.updated_at || 0).getTime();
                const bt = lastActivityAt?.[b.conversation_id] ?? new Date(b.updated_at || 0).getTime();
                return bt - at;
            })
            .slice(0, 6);
    }, [conversations, mentionCounts, lastActivityAt, convPill]);

    // Same membership as the list above: a conversation whose rail tile shows
    // nothing (muted, or set to nothing, with no mention) isn't waiting for you.
    const totalMissed = useMemo(
        () => conversations.reduce((n, c) => n + (convPill(c.conversation_id) ? (unreadCounts[c.conversation_id] || 0) : 0), 0),
        [conversations, unreadCounts, convPill],
    );

    // ── Friend activity ───────────────────────────────────────────────────────
    // Ordered by how much of an invitation the signal is: people in a call
    // first, then playing something, then anyone else who's around. Offline
    // friends collapse to a count rather than a long grey list.
    const inCallUserIds = useMemo(
        () => new Set(activeCalls.flatMap(c => c.participantIds)),
        [activeCalls],
    );

    // Seabed footer: how fresh the newest backup is, in words.
    const backupState = useBackupState(userId);
    const lastBackupMs = backupState.lastBackupMs;
    const lastBackupLabel = useMemo(() => {
        const ms = lastBackupMs;
        if (!ms) return t('no backup yet');
        const mins = Math.floor((Date.now() - ms) / 60_000);
        if (mins < 60) return t('backed up {max}m ago', { max: Math.max(1, mins) });
        if (mins < 60 * 24) return t('backed up {floor}h ago', { floor: Math.floor(mins / 60) });
        return t('backed up {floor}d ago', { floor: Math.floor(mins / 1440) });
    }, [lastBackupMs]);

    const friendActivity = useMemo(() => {
        const all = friends?.accepted ?? [];
        const rank = (uid: string) => {
            if (inCallUserIds.has(uid)) return 0;
            if (realGame(friendStatuses?.[uid])) return 1;
            return 2;
        };
        const online = all
            .filter(f => presence[f.user_id] === true || (friendStatuses?.[f.user_id]?.status ?? 'offline') !== 'offline')
            .sort((a, b) => rank(a.user_id) - rank(b.user_id));
        return { online, offlineCount: Math.max(0, all.length - online.length), total: all.length };
    }, [friends, presence, friendStatuses, inCallUserIds]);

    // The snapshot of local UI state Keys observes before speaking
    // (keysObservations.ts): counts, the clock, presence — never content
    // (doctrine rule 8), and none of it leaves this component.
    keysCtxRef.current = {
        hour: new Date().getHours(),
        dayOfWeek: new Date().getDay(),
        month: new Date().getMonth(),
        mentions: Object.values(mentionCounts).reduce((a, b) => a + b, 0),
        unreads: Object.values(unreadCounts).reduce((a, b) => a + b, 0),
        friendsOnline: friendActivity.online.length,
        friendsTotal: friendActivity.total,
        callParticipants: activeCalls.reduce((a, c) => a + c.participantIds.length, 0),
        backupConfigured: backupState.configured,
    };

    // Warm the avatar cache for everything the deck is about to paint. Home is
    // the first screen after boot, so without this every row races its own cold
    // two-request fetch (key + download) and the deck spends its opening
    // seconds as a wall of placeholders. Server icons are deliberately excluded
    // — their keys ride inline on the server row (see ServerIcon), so they never
    // touch this key-fetch path.
    //
    // This is the FOREGROUND lane: these rows are on screen right now. It is
    // bounded by what the deck renders — at most 6 "missed" rows and the
    // "pick back up" shortlist.
    //
    // `friends.accepted` used to be spread in here too, uncapped. That is a
    // request storm hiding in a warm: an account with 150 friends is 300 REST
    // calls, and the API's `default` bucket is 300/60s in a FIXED window with a
    // 60 s block — so a well-connected user could 429 themselves off the entire
    // API at boot, for a minute, warming avatars they may never look at.
    // Friends now go through useAvatarWarming, which caps them, orders them
    // online-first and paces the cold ones.
    useEffect(() => {
        if (!token) return;
        const ids = [
            ...missedConvs.map(convAvatarId),
            ...recentItems.map(item => item.kind === 'conversation' ? convAvatarId(item.conv) : null),
        ].filter((id): id is string => !!id);
        if (ids.length) void preloadAvatars(ids, token);
    }, [token, missedConvs, recentItems, convAvatarId]);

    // ── Backup nudge ──────────────────────────────────────────────────────────
    // Only surfaces when there's something to do about it. Muting is written on
    // the click itself (never from an effect) so it can't clobber on mount —
    // see the home-persist comment in Dashboard for what that cost us before.
    const muteKey = `cipherline_home_backup_muted_${userId}`;
    const [backupMuted, setBackupMuted] = useState<boolean>(() => {
        try { return secureLocalStore.getItem(muteKey) === '1'; } catch { return false; }
    });
    const muteBackupNudge = useCallback(() => {
        setBackupMuted(true);
        try { secureLocalStore.setItem(muteKey, '1'); } catch { /* non-fatal */ }
    }, [muteKey]);

    // Live: re-reads backup state on every backup-state event (config saved,
    // run started/finished/failed, restore), so the tile leaves the instant
    // the user does what it asks — no remount needed. See hooks/useBackupState.
    const backupNudgeView = useBackupNudge(userId, backupMuted);
    const backupNudge = backupNudgeView.tile;

    // Counts the tile while it is still animating out: the deck's column spans
    // key off this, so dropping it early would resize the leaving tile mid-fade.
    const alertCount = (backupNudge ? 1 : 0) + (activeCalls.length > 0 ? 1 : 0);

    // What Keys mirrors (mascot/HomeKeys + utils/keysMirror): your status,
    // your game (a flag, not its name), your call, the unread COUNT, Pro, and
    // who among your friends is online (ids, only compared for arrivals).
    const unreadTotal = useMemo(() => {
        let n = 0;
        for (const v of Object.values(unreadCounts)) n += v > 0 ? v : 0;
        for (const b of Object.values(serverBadges ?? {})) n += b.unread > 0 ? b.unread : 0;
        return n;
    }, [unreadCounts, serverBadges]);
    const onlineFriendKey = useMemo(() => {
        const ids: string[] = [];
        for (const f of friends?.accepted ?? []) {
            const id = f?.user_id;
            if (id && (friendStatuses?.[id]?.status ?? 'offline') !== 'offline') ids.push(id);
        }
        return ids.sort().join(',');
    }, [friends, friendStatuses]);
    const keysMirror = useMemo<HomeKeysMirror>(() => ({
        status: myStatus,
        gaming,
        inCall,
        unread: unreadTotal,
        pro: isPro,
        onlineFriends: new Set(onlineFriendKey ? onlineFriendKey.split(',') : []),
        liveCalls: activeCalls.length,
    }), [myStatus, gaming, inCall, unreadTotal, isPro, onlineFriendKey, activeCalls.length]);

    // ── Spotlight (owner pick 2026-12-12, harness/home-concepts) ─────────────
    // Named you / New messages: conversations AND servers, counts only.
    const needRows = useMemo<NeedRow[]>(() => {
        const rows: Array<NeedRow & { at: number }> = [];
        for (const c of conversations) {
            const pill = convPill(c.conversation_id);
            if (!pill) continue;
            const at = lastActivityAt?.[c.conversation_id] ?? new Date(c.updated_at || c.created_at || 0).getTime();
            rows.push({
                key: `conv-${c.conversation_id}`, name: c.title || t('Chat'),
                unread: unreadCounts[c.conversation_id] || 0,
                named: (mentionCounts[c.conversation_id] || 0) > 0,
                time: at ? relativeTime(new Date(at).toISOString()) : '',
                at,
                visual: (
                    <span className="hd-av">
                        <EncryptedAvatar attachmentId={convAvatarId(c)} userId={c.other_user_id ?? null} token={token}
                            className="w-full h-full" fallbackSize={14} isGroup={c.type === 'group'} disableClickProfile />
                        {c.other_user_id && !c.is_self && (() => {
                            const pr = resolvePresenceWithMobile(c.other_user_id, friendStatuses, presence);
                            return pr.status !== 'offline' && <HomeStatusDot status={pr.status} onMobile={pr.onMobile} />;
                        })()}
                    </span>
                ),
                pill: <HomeCountPill pill={pill} />,
                onOpen: () => onSelectConversation({
                    id: c.conversation_id, title: c.title, type: c.type,
                    other_user_id: c.other_user_id, avatar_url: convAvatarId(c),
                }),
            });
        }
        for (const srv of servers) {
            const pill = serverPill(srv.server_id);
            if (!pill) continue;
            const raw = serverBadges?.[srv.server_id];
            const at = serverLastActivityAt?.[srv.server_id] ?? 0;
            rows.push({
                key: `srv-${srv.server_id}`, name: srv.name,
                unread: raw?.unread ?? 0,
                named: (raw?.mentions ?? 0) > 0,
                time: at ? relativeTime(new Date(at).toISOString()) : '',
                at,
                visual: (
                    <ServerIcon serverId={srv.server_id} name={srv.name} attachmentId={srv.icon_attachment}
                        keyB64={srv.icon_key_b64} nonceB64={srv.icon_nonce_b64} token={token} className="hd-chip" />
                ),
                pill: <HomeCountPill pill={pill} />,
                onOpen: () => onSelectServer?.(srv.server_id),
            });
        }
        return rows.sort((a, b) => b.at - a.at);
    }, [conversations, servers, unreadCounts, mentionCounts, lastActivityAt, serverLastActivityAt, serverBadges,
        convPill, serverPill, convAvatarId, token, friendStatuses, presence, onSelectConversation, onSelectServer]);

    // New accounts: "Bring your people", and the server directory while there
    // is no server beyond the official one (owner 2026-12-12).
    const hiddenKey = onboardingHiddenKey(userId);
    const [onbHidden, setOnbHidden] = useState<boolean>(() => {
        try { return secureLocalStore.getItem(hiddenKey) === '1'; } catch { return false; }
    });
    const hideOnboarding = useCallback(() => {
        setOnbHidden(true);
        try { secureLocalStore.setItem(hiddenKey, '1'); } catch { /* non-fatal */ }
    }, [hiddenKey]);
    const onboarding = useMemo(() => onboardingView({
        userId,
        friendsCount: friendActivity.total,
        servers,
        hidden: onbHidden,
        // friends === null: neither last session's copy nor the network has
        // answered, so "no friends" would be a guess.
        loaded: !!friends,
    }), [userId, friendActivity.total, servers, onbHidden, friends]);
    const memberServerIds = useMemo(() => new Set(servers.map(sv => sv.server_id)), [servers]);

    const callAvatarOf = useCallback((serverId: string, uid: string): string | null =>
        serverMemberAvatarMaps?.[serverId]?.[uid] ?? voiceUserAvatarIds?.[uid] ?? friendAvatarById[uid] ?? null,
    [serverMemberAvatarMaps, voiceUserAvatarIds, friendAvatarById]);
    const friendNameById = useMemo(() => {
        const m = new Map<string, string>();
        for (const f of friends?.accepted ?? []) if (f?.user_id) m.set(f.user_id, f.display_name || f.username);
        return m;
    }, [friends]);
    const friendName = useCallback((uid: string) => friendNameById.get(uid) ?? null, [friendNameById]);
    const onlineFriendFaces = useMemo(() => friendActivity.online.map(f => ({
        user_id: f.user_id as string, name: (f.display_name || f.username) as string, avatar_url: (f.avatar_url ?? null) as string | null,
    })), [friendActivity.online]);

    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 60_000);
        return () => clearInterval(id);
    }, []);

    // The greeting's one line: what's live, what named you, what's new.
    const namedCount = needRows.filter(r => r.named).length;
    const newMessages = needRows.reduce((n, r) => n + r.unread, 0);
    const subline = (() => {
        if (onboarding.checklist && !onboarding.hasFriend && !onboarding.hasRealServer) return t('Welcome to Cipherline. Let’s get your people here.');
        const parts: string[] = [];
        if (callsKnown && activeCalls.length) parts.push(t('{count, plural, one {# call live} other {# calls live}}', { count: activeCalls.length }));
        if (namedCount) parts.push(t('{count, plural, one {named once} other {named # times}}', { count: namedCount }));
        if (newMessages) parts.push(t('{count, plural, one {# new message} other {# new messages}}', { count: newMessages }));
        const online = t('{count, plural, one {# friend online} other {# friends online}}', { count: friendActivity.online.length });
        if (parts.length === 0) return callsKnown ? t('All quiet. Nothing new since you left · {online}', { online }) : t('Nothing new since you left · {online}', { online });
        return [...parts, online].join(' · ');
    })();

    const pickBackUp = (max: number, cols2: boolean, extraClass = '') => recentItems.length > 0 && (
        <section className={`hd-tile hd-a--orange ${extraClass}`} data-ob-anchor="home-tile" data-testid="home-jump-back">
            <HomeHead
                icon={<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M3 12a9 9 0 1 0 3-6.7M3 4v4h4" /></svg>}
                title={t('Jump back in')} />
            <div className={`hd-cards${cols2 ? ' hd-cards--2' : ''}`}>
                {recentItems.slice(0, max).map(item => item.kind === 'server' ? (
                    <button
                        key={item.key}
                        className="hd-card"
                        style={{ ['--hd-hue' as string]: String(idToHue(item.server.server_id)) }}
                        onClick={() => onSelectServer?.(item.server.server_id)}
                    >
                        {/* Server icons carry their own inline key, so they render
                            through ServerIcon rather than EncryptedAvatar — and fall
                            back to the same 2-letter colored card the rail uses,
                            never a blank tile. */}
                        <ServerIcon
                            serverId={item.server.server_id}
                            name={item.server.name}
                            attachmentId={item.server.icon_attachment}
                            keyB64={item.server.icon_key_b64}
                            nonceB64={item.server.icon_nonce_b64}
                            token={token}
                            className="hd-chip"
                        />
                        <span className="hd-cardbody">
                            <span className="hd-cardname">{item.server.name}</span>
                            <span className="hd-cardsub">
                                {item.activity
                                    ? relativeTime(new Date(item.activity).toISOString())
                                    : t('Server')}
                            </span>
                        </span>
                        <HomeCountPill pill={item.pill} />
                    </button>
                ) : (
                    <button
                        key={item.key}
                        className="hd-card"
                        style={{ ['--hd-hue' as string]: String(idToHue(item.conv.conversation_id)) }}
                        onClick={() => onSelectConversation({
                            id: item.conv.conversation_id, title: item.conv.title, type: item.conv.type,
                            other_user_id: item.conv.other_user_id, avatar_url: convAvatarId(item.conv),
                        })}
                    >
                        <span className="hd-av">
                            <EncryptedAvatar
                                attachmentId={convAvatarId(item.conv)}
                                userId={item.conv.other_user_id ?? null}
                                token={token}
                                className="w-full h-full"
                                fallbackSize={12}
                                isGroup={item.conv.type === 'group'}
                                disableClickProfile
                            />
                            {item.conv.other_user_id && !item.conv.is_self && (() => {
                                const p = resolvePresenceWithMobile(item.conv.other_user_id, friendStatuses, presence);
                                return p.status !== 'offline' && <HomeStatusDot status={p.status} onMobile={p.onMobile} />;
                            })()}
                        </span>
                        <span className="hd-cardbody">
                            <span className="hd-cardname">{item.conv.title}</span>
                            <span className="hd-cardsub">
                                {relativeTime(
                                    item.activity ? new Date(item.activity).toISOString() : null,
                                ) || t('no activity yet')}
                            </span>
                        </span>
                        <HomeCountPill pill={item.pill} />
                    </button>
                ))}
            </div>
        </section>
    );

    const directoryMode = onboarding.directory;
    // A brand-new account sees the checklist and the directory; the Spotlight
    // joins as soon as there is a call to show (the official server's events).
    const showSpotlight = !directoryMode || (callsKnown && activeCalls.length > 0);
    const heroMode = callsKnown && activeCalls.length > 0;

    return (
        <div className="hd-frame">
        <div className="hd-host hd-host--spot custom-scrollbar" data-ambient={ambientOn ? 'on' : 'off'}>
            <HomeAmbient enabled={ambientOn} />
            {effectsOn && <HolidayLights />}
            <div className="hd-inner">

                {/* ── Greeting + mascot ─────────────────────────────────── */}
                {/* No entrance fades (owner 2026-12-12: Home is already there
                    when the app opens; only new information pops in). */}
                <div className="hd-greet hd-greet--compact">
                    <div>
                        <span className="hd-eyebrow" data-ob-anchor="home-eyebrow">
                            {homeDateLine()}
                        </span>
                        <h1 data-ob-anchor="home-greeting">
                            {greeting}{firstName ? `, ${firstName}` : ''}.
                        </h1>
                        <p data-ob-anchor="home-subline" data-testid="home-subline">{subline}</p>
                    </div>

                    {/* Keys — the articulated mascot (components/mascot/Keys.tsx),
                        in his Home frame (mascot/HomeKeys.tsx: the swim, the
                        glances, looking at the pointer, and the spam-click
                        egg). He owns his moods (pokes → happy → sleepy →
                        asleep, hover wakes), the wave-on-mount hello and
                        blink; this host owns WHICH line he says (the
                        KEYS_QUIPS pool), the app-state signal, and the game. */}
                    <div className="hd-mascotbtn hd-mascotslot" data-ob-anchor="home-keys">
                        <HomeKeys
                            key={userId}
                            userId={userId}
                            lively={ambientOn}
                            signal={keysSignal}
                            speech={keysSpeech}
                            onPoke={handleKeysClick}
                            canPlay={canPlayGame}
                            onPlay={onPlayGame}
                            mirror={keysMirror}
                            onReact={handleKeysReact}
                        />
                    </div>
                </div>

                {/* Moderation notices for the last 30 days (a kick, ban, warning, timeout): the durable home for what the member was told. */}
                <FromYourServers token={token} />

                <div className="hd-stack" data-alerts={alertCount}>

                    {/* Backup — mounts only when there's something to act on. */}
                    {backupNudge && (
                        <section className={`hd-tile hd-a--glow hd-t--attn${backupNudge.critical ? ' is-critical' : ''}${backupNudgeView.leaving ? ' is-leaving' : ''}`} data-ob-anchor="home-tile" aria-hidden={backupNudgeView.leaving || undefined}>
                            <span className="hd-attnchip">{backupNudge.chip}</span>
                            <h2 className="hd-attntitle">{backupNudge.title}</h2>
                            <p className="hd-attnbody">{backupNudge.body}</p>
                            <div className="hd-acts">
                                <button className="hd-btn" onClick={onOpenStorage}>{backupNudge.cta ?? t('Back up now')}</button>
                                <button className="hd-btn hd-btn--link" onClick={muteBackupNudge}>
                                    {t('Don\'t show again')}</button>
                            </div>
                        </section>
                    )}

                    {onboarding.checklist && onOpenFriends && onCreateServer && onCopyInviteLink && (
                        <HomeOnboarding view={onboarding} onAddFriend={onOpenFriends} onCreateServer={onCreateServer}
                            onCopyInvite={onCopyInviteLink} onHide={hideOnboarding} />
                    )}

                    {showSpotlight && (
                        <SpotlightCalls
                            calls={activeCalls}
                            callsKnown={callsKnown}
                            localCallSession={localCallSession}
                            friendIds={friendIds}
                            token={token}
                            avatarOf={callAvatarOf}
                            friendName={friendName}
                            voiceUserNames={voiceUserNames}
                            onSelectServer={onSelectServer}
                            onlineFriends={onlineFriendFaces}
                            onOpenFriends={onOpenFriends}
                            quietAside={pickBackUp(4, true, 'hd-also')}
                            now={now}
                        />
                    )}

                    {(!directoryMode || needRows.length > 0) && <NeedsSplit rows={needRows} />}

                    {directoryMode && (
                        <HomeDiscover mode="directory" visible={discoveryVisible} userId={userId} token={token}
                            memberServerIds={memberServerIds}
                            onOpenListing={slug => onOpenDiscover?.(slug)} onOpenDiscover={() => onOpenDiscover?.()} />
                    )}

                    {/* Pinned — servers, DMs, group chats and channels. */}
                    {(!directoryMode || resolvedPins.length > 0) && (
                    <section className="hd-tile hd-a--lavender" data-ob-anchor="home-tile">
                        <div className="hd-head">
                            <span className="hd-ic">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                                     strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M9 4h6l-1 6 4 3v2H6v-2l4-3-1-6zM12 15v5" />
                                </svg>
                            </span>
                            <h2>{t('Pinned')}</h2>
                        </div>
                        <HomePinsGrid
                            pins={resolvedPins}
                            nameOf={resolvedPinName}
                            onMove={onReorderPins}
                            renderPin={(p, dnd) => {
                                // A pinned CHANNEL card used to call onJoinVoiceChannel
                                // for every channel kind, no matter what. AddPinCard
                                // only ever lets a user pin a 'text' channel, so that
                                // click always tried to join_voice a text channel — the
                                // API 400s ("Not a voice channel") and the card never
                                // once opened what it was pinned for. A 'voice' channel
                                // has the OTHER shape of bug: if it's the one this
                                // client is already in, onJoinVoiceChannel early-returns
                                // and the card does nothing at all — the same mechanism
                                // cd9a573b fixed for "Happening now". See
                                // utils/homeActiveCalls' resolvePinnedChannelAction.
                                const channelAction = p.kind === 'channel' && p.channel.kind !== 'app'
                                    ? resolvePinnedChannelAction(p.channel.kind, p.channel.channel_id, localCallSession)
                                    : null;
                                return (
                                <PinCard
                                    dnd={dnd}
                                    entry={p}
                                    avatarId={p.kind === 'conversation' ? convAvatarId(p.conv) : null}
                                    token={token}
                                    pill={p.kind === 'conversation' ? convPill(p.conv.conversation_id) : null}
                                    inCall={p.kind === 'channel' && p.channel.kind === 'voice' && channelAction === 'navigate'}
                                    onOpen={() => {
                                        if (p.kind === 'conversation') {
                                            onSelectConversation({
                                                id: p.conv.conversation_id, title: p.conv.title, type: p.conv.type,
                                                other_user_id: p.conv.other_user_id, avatar_url: p.conv.avatar_url,
                                            });
                                        } else if (p.kind === 'server') {
                                            onSelectServer?.(p.server.server_id);
                                        } else if (channelAction === 'open') {
                                            onOpenChannel?.(p.channel);
                                        } else if (channelAction === 'join') {
                                            onJoinVoiceChannel(p.channel);
                                        } else {
                                            // 'navigate': either the voice channel we're
                                            // already in (Return, not a silent re-join
                                            // no-op) or a huddle channel (no single call
                                            // id to join at the channel level).
                                            onSelectServer?.(p.server.server_id);
                                        }
                                    }}
                                    onUnpin={() => onUnpin(p.item)}
                                />
                                );
                            }}
                        >
                            <AddPinCard
                                conversations={conversations}
                                serverChannels={serverChannels}
                                servers={servers}
                                pinnedItems={pinnedItems}
                                token={token}
                                onPin={onPin}
                            />
                        </HomePinsGrid>
                    </section>
                    )}

                    {/* Jump back in — conversations and servers alike. With no
                        call it sits beside the quiet card instead. */}
                    {heroMode && pickBackUp(8, false)}

                    {!directoryMode && (
                        <HomeDiscover mode="row" visible={discoveryVisible} userId={userId} token={token}
                            memberServerIds={memberServerIds}
                            onOpenListing={slug => onOpenDiscover?.(slug)} onOpenDiscover={() => onOpenDiscover?.()} />
                    )}
                </div>

                {/* ── The seabed — a glanceable closing strip ───────────── */}
                <footer className="hd-floor" data-ob-anchor="home-floor">
                    <span className="hd-floor-sec">
                        <i className="hd-floor-dot" aria-hidden />
                        {t('End-to-end encrypted — every message, every call')}</span>
                    <span className="hd-floor-stats">
                        <span>{t('{count} of {total} friends on', { count: friendActivity.online.length, total: friendActivity.total })}</span>
                        <i aria-hidden>·</i>
                        <span>{(totalMissed > 0 ? t('{totalMissed} waiting for you', { totalMissed }) : t('inbox clear'))}</span>
                        <i aria-hidden>·</i>
                        <span className={lastBackupLabel === 'no backup yet' ? 'hd-floor-warn' : ''}>{lastBackupLabel}</span>
                    </span>
                    <span className="hd-floor-ver">{t('v{APP_VERSION}', { APP_VERSION })}</span>
                </footer>
            </div>
        </div>
        </div>
    );
};

export default HomePanel;
