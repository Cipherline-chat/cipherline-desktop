import { emitGiftUpdated } from '../components/billing/gifts/giftEvents';
import { BLOCKED_CHANGED_EVENT } from '../utils/serverBlocked';
import { dispatchMiniappWs } from '../miniapps/runtime/wsBus';
import { registerMiniappWsSender } from '../miniapps/runtime/presence';
import { OWN_SLOT_CHANGED_EVENT } from '../utils/muteSync';
import { useEffect, useRef, useState, useCallback } from 'react';
import { liveTyping, liveReceipts, voiceStateBus, resetLiveEvents } from '../utils/liveEventStore';
import type { WireGameDetail } from '../utils/richPresence';
import { presenceBus, type WirePresence } from '../utils/presenceState';
import { HIGH_FIVE_EVENT } from '../utils/profileMoments';
import { parseReferralRedeemed, referralRedeemedBus } from '../utils/referralEvents';
import { dispatchDeviceApprovalFrame } from '../utils/deviceApprovalEvents';
import { selfPresenceBus } from '../utils/ownStatusSync';
import { beginActivity } from '../utils/freezeLog';
import { callTransitions, parseForceDisconnect, parseFromCallId, type ForceDisconnectEvent } from '../utils/callTransition';
import { WS_BASE, APP_VERSION } from '../constants';
import { buildWsConnect, type WsAuthMode } from '../utils/wsAuth';
import { CALL_SERVER_HOSTS } from '../utils/callServers';
import { typingSendDecision, TYPING_REFRESH_MIN_MS } from '../utils/typingStore';
import {
    computeIsAttentive, heartbeatPayload, isSessionInUse, reduceSessionPowerState, nextIdlePollDelayMs,
    SESSION_AVAILABLE, type SessionPowerState,
} from '../utils/attentionState';
import { getPushPresenceThresholdSeconds } from '../utils/idleThreshold';
import { createIdlePoller, type IdlePoller } from '../utils/idlePoller';
import { noteServerCaps, resetServerCaps, serverAcceptsReadIdleMs } from '../utils/serverCaps';
import { buildMessageReadData } from '../utils/readReceipt';
import { getInputIdleMs, installLocalInputTracking, publishOsIdleReading } from '../utils/inputRecency';
import { applySessionPowerSignal, effectiveIdleSeconds, noteSessionInteraction } from '../utils/sessionLock';
import { applyRemoteAttention, resetRemoteAttention } from '../utils/remoteAttention';
import { parseChannelReadEvent, type ChannelReadEvent } from '../utils/channelReadSync';
import { parseSelfReadEvent, type SelfReadEvent } from '../utils/conversationReadSync';
import { recipientBundles } from '../utils/recipientBundles';
import {
    applyCallMediaEvent, clearCallMediaUser, clearCallMediaKey,
    huddleCallMediaKey, voiceChannelMediaKey,
} from '../utils/callMediaPresence';
import type { CallMediaReport, ChannelSystemMessageEvent } from '@cipherline/shared';
import { jitteredDelay, outageDialDelayMs } from '../utils/netJitter';
import type { WsHealth } from '../utils/pullCadence';
import { APP_RESUMED_EVENT, WS_CLOSE_APP_SUSPENDED, dispatchSuspended, toNotice } from '../utils/clientControl';
import { parseEpochAtSignal, refineRotationReason } from '../utils/channelKeyDistribution';
import { MESSAGES_REDACTED_EVENT, SERVER_ROSTER_EVENT, MOD_REPORT_EVENT, MOD_INBOX_EVENT, MOD_CASE_EVENT, parseMessagesRedacted, parseModReport, parseModInbox, parseModCase, AUTOMATION_NOTICE_EVENT, AUTOMATION_PAUSED_EVENT, SCHEDULE_REFILL_EVENT, parseAutomationNotice, parseAutomationPaused, parseScheduleRefill } from '../utils/modEvents';
import {
    LOCKDOWN_EVENT, SAFETY_ALERT_EVENT, JOIN_DECISION_EVENT, SAFETY_CHANGED_EVENT,
    parseLockdown, parseSafetyAlert, parseJoinDecision,
} from '../utils/safety';
import { MEMBER_ACTIONED_EVENT, MEMBER_WARNED_EVENT, parseMemberActioned, parseMemberWarned } from '../utils/modState/memberState';
import { AUTOMOD_PENDING_EVENT, RULESET_EVENT, parseAutomodPending, parseRulesetEvent } from '../utils/rules/rulesEvents';
import { AI_CHANGE_SET_EVENT, parseAiChangeSetEvent } from '../utils/mcpAssistant/cloudEvents';
import { applyListeningEvent, applyWatchingEvent } from '../utils/integrations/listening';
import { parseGuestKeyEvent, parseGuestKeyRequestEvent, type GuestKeyEvent, type GuestKeyRequestEvent } from '../utils/guestCallKey';
import { readTheme } from '../utils/profileTheme';
import type { CosmeticOptions } from '../utils/profileCosmetics';
import { netTiming } from '../utils/netTiming';
import { DISCORD_LINK_CHANGED_EVENT } from '../utils/discordLinkEvents';
import { sessionRevokedMessage } from '../utils/sessionRevoked';
import { tapRaidJoin, tapRaidRosterChanged } from '../components/modmode/raidTap';
import { t } from '../i18n';
import { APPS_WS_EVENT, APPS_WS_EVENTS, type AppsWsDetail } from '../utils/apps/appsEvents';

/** Matches the application-defined close code in the gateway. */
const WS_CLOSE_UPGRADE_REQUIRED = 4426;
const WS_CLOSE_ATTESTATION_REQUIRED = 4401;
/** Session revoked server-side (password change / account disable). Stop reconnecting. */
const WS_CLOSE_SESSION_REVOKED = 4403;

/** How often we send `presence:heartbeat` while the socket believes it's OPEN. */
const HEARTBEAT_INTERVAL_MS = 15_000;
/** A socket reporting OPEN with no inbound traffic (including the server's own
 *  presence:ack replies to our heartbeat) for this long is presumed dead. Sleep
 *  is the case this exists for: the OS drops the TCP connection silently, but
 *  WebSocket.readyState has no way to learn that — send() on a half-open
 *  socket doesn't throw, it just queues bytes into a dead buffer forever, so
 *  onclose never fires and the normal reconnect path never runs. Threshold is
 *  ~2.5x the heartbeat interval so one dropped ack (real packet loss, not a
 *  dead link) doesn't false-positive. */
const LIVENESS_TIMEOUT_MS = 40_000;

/** Pure decision so the sleep-detection logic is unit-testable without a real
 *  socket: has too long passed since we last heard ANYTHING from the server? */
export function isSocketStale(lastInboundAt: number, now: number, thresholdMs: number = LIVENESS_TIMEOUT_MS): boolean {
    return now - lastInboundAt > thresholdMs;
}

export interface ChannelMessageEvent {
    channel_id: string;
    server_id: string;
    message_id: string;
    sender_device_id: string;
    sender_user_id: string;
    sender_identity_pub_b64: string;
    epoch: number;
    nonce_b64: string;
    ciphertext_b64: string;
    signature_b64: string;
    reply_to_id: string | null;
    mentions_everyone: boolean;
    /** True only when the API checked the sender's STYLE_MESSAGES (absent on an older API). */
    styled?: boolean;
    created_at: string;
    /** Message franking: the relay's {c, t, kid, ts} for this row (additive; see utils/franking.ts). */
    franking?: { c: string; t: string; kid: string; ts: number };
    /** Cross-channel reply, readers who may read the source: the channel the original lives in (utils/crossChannelReply.ts). */
    reply_to_channel_id?: string;
    /** Cross-channel reply, every other reader: the original is in a channel they cannot read. */
    reply_unavailable?: boolean;
}

/**
 * The server-relayed history sync is gone from this app (2026-11-24): history moves between this account's own devices only by the
 * local-network transfer (contract section 7, `components/near/`). The API still emits the old flow's events to every socket of the
 * account while older clients exist (`POST /v1/devices/history-request` fans out `device:history_request`, the old approver's answer
 * is `device:approved` WITH a transfer key, or `device:history_declined`). This client must neither prompt nor import from any of
 * them: a frame naming one of these is dropped before the dispatch below even looks at it. `device:approved` WITHOUT a transfer key
 * is not part of the old sync and is not dropped (it carries nothing this client acts on today either).
 */
export const RETIRED_HISTORY_SYNC_EVENTS: readonly string[] = ['device:history_request', 'device:history_declined'];

/** True iff a WS frame belongs to the retired server-relayed history sync and must be ignored (no prompt, no import, no crash). */
export function isRetiredHistorySyncFrame(msg: unknown): boolean {
    if (!msg || typeof msg !== 'object') return false;
    const m = msg as { event?: unknown; data?: unknown };
    if (typeof m.event !== 'string') return false;
    if (RETIRED_HISTORY_SYNC_EVENTS.includes(m.event)) return true;
    if (m.event !== 'device:approved' || !m.data || typeof m.data !== 'object') return false;
    const d = m.data as Record<string, unknown>;
    return d.transfer_key_b64 !== undefined || d.wrapped_transfer_key_b64 !== undefined || d.transfer_meta !== undefined;
}

/**
 * Read the optional `display_name` off a live call-presence event
 * (`channel:voice_state` / `huddle:participant`).
 *
 * The desktop app and the API roll separately, so a client on a new build can
 * talk to an API that predates the field — that must degrade to the old
 * seed-only behaviour, never render `undefined` or a coerced non-string. Only
 * a non-empty string counts; anything else yields `undefined`, which the name
 * map treats as "learned nothing".
 */
export function readDisplayName(value: unknown): string | undefined {
    return readPresenceString(value);
}

/**
 * The same guard for the other optional string a presence JOIN event may
 * carry: `avatar_url`, the attachment id of the joiner's profile picture.
 *
 * It exists for the same reason and under the same rule as the display name —
 * an API that predates the field must degrade to "learned nothing", never to a
 * coerced non-string that would be handed to `useEncryptedAvatar` as an
 * attachment id and turned into a 404 plus two wasted requests. Named
 * separately from readDisplayName so a future change to one field's parsing
 * cannot silently change the other's.
 */
export function readPresenceString(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** True iff a `call:answered_elsewhere` event is this device's own echo of the
 *  join it just won, and must therefore be ignored.
 *
 *  Deliberately PERMISSIVE on a missing id: the server stamps the winning `device_id` and also
 *  skips the winner's sockets, but an older server sends no id at all. Treating
 *  "no id" as "mine" there would swallow the event for the genuine losing
 *  sibling — which is the whole point of the event — so an unstamped event is
 *  still handled, exactly as before. Only a positive match is suppressed. */
export function isOwnAnswerEcho(
    eventDeviceId: string | null | undefined,
    myDeviceId: string | null | undefined,
): boolean {
    return !!eventDeviceId && !!myDeviceId && eventDeviceId === myDeviceId;
}

/**
 * Continuity — cross-device read sync. `message:read` now reaches the
 * READER's own other devices too (see gateway.gateway.ts's onMessageRead:
 * `broadcastToUsers([...notifyIds, client.userId], ...)`), not just the
 * other side of the conversation, specifically so a message read on one
 * device clears its unread badge on every other device of the same account.
 * `reader_user_id` is whatever the server stamped from the SENDING socket's
 * verified identity — comparing it to our own id is the only thing that
 * tells "someone else read this" apart from "I read this, elsewhere".
 *
 * Fails closed: a missing id on either side must
 * never be treated as a match — this drives clearing an unread badge, and a
 * false positive there would hide a genuinely unread message.
 */
export function isSelfReadEvent(
    readerUserId: string | null | undefined,
    myUserId: string | null | undefined,
): boolean {
    return !!readerUserId && !!myUserId && readerUserId === myUserId;
}

/**
 * QR-2 (adversarial review) — `device:linked` (`gateway.gateway.ts`'s
 * `notifyDeviceLinked`) had ZERO listeners anywhere in the client before
 * this. The design leans on it twice as the "you would notice" mitigation
 * for two residual risks it explicitly declines to solve cryptographically
 * (docs/QR-LINKING.md §2.9.1 scan-phishing, §2.9.5 a compromised device
 * linking another) — with nothing subscribed, the server was emitting into
 * the void and neither mitigation existed in practice. This is the same
 * failure class CLAUDE.md already documents twice (device:approval_request/
 * device:pairing_request, and the voice-E2EE rotation signal): a server
 * event shipped alongside a client change that landed in a different file
 * than the one that dispatches events.
 *
 * Parses `msg.data` into the shape Dashboard's toast is built from. Pure and
 * exported (rather than inlined in the `onmessage` branch below) for the
 * same testability reason as the other predicates in this file —
 * apps/desktop's vitest has no DOM/@testing-library, so this function IS the
 * assertion that the event reaches user-visible state; `useRealtime.test.ts`
 * exercises it directly, plus a source-scan confirming the dispatch switch
 * actually calls it.
 */
export function parseDeviceLinkedEvent(data: unknown): {
    approved_by_device_id: string;
    approved_by_device_name: string;
    device_label: string;
    linked_at: string;
} | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as Record<string, unknown>;
    if (typeof d.approved_by_device_id !== 'string') return null;
    if (typeof d.approved_by_device_name !== 'string') return null;
    if (typeof d.device_label !== 'string') return null;
    if (typeof d.linked_at !== 'string') return null;
    return {
        approved_by_device_id: d.approved_by_device_id,
        approved_by_device_name: d.approved_by_device_name,
        device_label: d.device_label,
        linked_at: d.linked_at,
    };
}

/** True when THIS device approved the link, so the "new device" warning would only tell the person
 *  what they just did. Another device's approval (or an unknown id) still warns. */
export function isLinkApprovedByThisDevice(approvedById: string, myDeviceId?: string | null): boolean {
    return !!approvedById && !!myDeviceId && approvedById === myDeviceId;
}

/**
 * Builds the toast Dashboard shows for a `device:linked` event — a one-line
 * `toast.push({ kind: 'warning', ...formatDeviceLinkedToast(evt) })` at the
 * call site. `device_label` is prefixed "reported as" because it is
 * self-asserted by the newly-linked device, not verified — the same caveat
 * this app already applies everywhere else that field is shown (see
 * device_label handling elsewhere in this codebase).
 */
export function formatDeviceLinkedToast(evt: {
    approved_by_device_name: string;
    device_label: string;
}): { title: string; message: string } {
    return {
        title: t('A new device was signed in'),
        message: t('"{device_label}" (the name it gave itself) was approved on {approved_by_device_name}.', { device_label: evt.device_label, approved_by_device_name: evt.approved_by_device_name }),
    };
}

export const useRealtime = (token: string | null, onNewMessage?: () => void, onChannelMessage?: (evt: ChannelMessageEvent) => void, deviceId?: string | null, myUserId?: string | null, onChannelSystemMessage?: (evt: ChannelSystemMessageEvent) => void, onLegacySystemEvent?: (evt: Record<string, unknown>) => void) => {
    const wsRef = useRef<WebSocket | null>(null);
    // ── Continuity — the desktop attention state machine ────────────────────
    // See utils/attentionState.ts's module doc for the full rationale. These
    // refs (not state — nothing here should ever trigger a re-render; they
    // exist purely to be read at the moment a heartbeat is about to be sent)
    // track the inputs; the decision itself is `currentAttention()`, computed
    // at send time from them:
    //   powerStateRef   — whether the OS session is locked / suspended, from
    //                     main's powerMonitor pushes (onOsPowerSignal).
    //   idlePollerRef   — the polled electronAPI.getSystemIdleTime() reading.
    //                     Starts at +Infinity (unknown) so the FIRST heartbeat
    //                     this session sends — before any poll has completed —
    //                     reports not-attentive rather than guessing true. See
    //                     the module doc: the conservative direction is safe,
    //                     the permissive direction silences a phone that
    //                     shouldn't be silenced.
    // Window focus is deliberately NOT an input: a PC being used in another
    // app is in use (the OS shows its own notification), so the phone stays
    // quiet. The threshold is the user's own "Idle timeout" setting.
    const powerStateRef = useRef<SessionPowerState>(SESSION_AVAILABLE);
    /** The hardened OS idle poll (utils/idlePoller.ts). It reports +Infinity
     *  (unknown = not attentive) for a failed, hung or stale reading, so no
     *  path can leave a stale low value standing in for "just used". */
    const idlePollerRef = useRef<IdlePoller | null>(null);
    const currentIdleSeconds = (): number => idlePollerRef.current?.idleSeconds() ?? Number.POSITIVE_INFINITY;
    /** The attention verdict, recomputed at send time from the live inputs.
     *  PUSH threshold = min(Idle timeout, 5 min): the setting drives the visible
     *  auto-away status (useUserStatus) but must not let an unattended PC hold
     *  the phone quiet for up to 30 min (audit 2026-11-25, A2). */
    const currentAttention = (): boolean =>
        computeIsAttentive(isSessionInUse(powerStateRef.current), currentIdleSeconds(), getPushPresenceThresholdSeconds());
    /** The one heartbeat frame: the verdict plus, while active, how long ago the
     *  PC last had real input (`idle_ms`: OS clock or trusted input in this
     *  window, whichever is newer) so the server can tell a phone the user
     *  picked up afterwards from a PC still inside its idle timeout. */
    const currentHeartbeat = (active: boolean = currentAttention()): string =>
        heartbeatPayload(active, active ? getInputIdleMs() : undefined);
    /** Send a presence:heartbeat carrying an explicit `active` value RIGHT
     *  NOW, outside the normal 15s cadence — the off-cycle half of the spec:
     *  `active:false` at once on screen lock, suspend or app quit, and on the
     *  idle timeout being reached; `active:true` the moment input returns.
     *  A no-op when there's no open socket (nothing to lie to — the server
     *  already treats a dead/absent connection as not attentive). */
    const sendAttentionNow = useCallback((active: boolean) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(currentHeartbeat(active));
        }
    }, []);
    /** `presence:idle` — this connection's user is (not) idle, for a server
     *  that decides auto-away across all of a user's devices. Its own event,
     *  not a heartbeat field, so an older server simply ignores it (a new
     *  heartbeat field would make it reject the heartbeat body — and with it
     *  the attention flag). useUserStatus only calls this once the server has
     *  shown it understands (by sending `presence:snapshot`). */
    const sendPresenceIdle = useCallback((idle: boolean) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'presence:idle', data: { idle } }));
        }
    }, []);
    /** `presence:game` — the game THIS connection's machine is running (null
     *  = none). Re-sent by utils/gameActivityReporter.ts on connect, on change
     *  and on a refresh cadence; the server drops a game that stops being
     *  refreshed. Its own event so an older server simply ignores it. */
    const sendPresenceGame = useCallback((game: string | null) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'presence:game', data: { game } }));
        }
    }, []);
    /** `presence:game_detail` — the Rich Presence detail lines of the game
     *  last sent over `presence:game` (null = none). Only while the user
     *  shares game details; coalesced by utils/gameActivityReporter.ts. An
     *  older server has no handler and ignores it. */
    const sendPresenceGameDetail = useCallback((detail: WireGameDetail | null) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'presence:game_detail', data: { detail } }));
        }
    }, []);
    /** Continuity — self-read sync (see isSelfReadEvent above). Append-only
     *  queue (capped), drained by Dashboard — NOT a single slot: reading
     *  several conversations in a row on another device lands several of these,
     *  possibly in one React batch, and a single slot kept only the last, so
     *  the earlier conversations stayed lit here. Same reason as
     *  channelReadEvents below. Events carry the server-clock cursor
     *  (`last_read_at_ms`) when the server stored one. */
    const [selfReadEvents, setSelfReadEvents] = useState<SelfReadEvent[]>([]);
    // Timestamp-keyed store (typingStore.ts), not the Set-shaped view
    // components consume — see that module's header for why an expiry is
    // needed at all (a missed `typing:stop` otherwise sticks forever) and
    // why it's kept pure/timestamp-driven rather than per-user setTimeouts.
    // { [conversationId]: { [userId]: read_at_timestamp } }
    const [pairingRequest, setPairingRequest] = useState<{ requesting_device_id: string, device_name: string } | null>(null);
    const [approvalRequest, setApprovalRequest] = useState<{ device_id: string, device_name: string, platform: string, created_at: string } | null>(null);
    /** QR-2 — a device was just linked into this account via a QR scan
     *  (docs/QR-LINKING.md §2). One-shot, like the other WS event slots in
     *  this file; Dashboard's consumer effect turns each new value into a
     *  toast via formatDeviceLinkedToast. */
    const [deviceLinkedEvent, setDeviceLinkedEvent] = useState<{
        approved_by_device_id: string;
        approved_by_device_name: string;
        device_label: string;
        linked_at: string;
    } | null>(null);
    const [friendRemovedEvent, setFriendRemovedEvent] = useState<{ removed_by: string, other_user_id: string } | null>(null);
    const [friendAcceptedEvent, setFriendAcceptedEvent] = useState<{ requester_id: string, recipient_id: string } | null>(null);
    const [friendRequestEvent, setFriendRequestEvent] = useState<{ recipient_id: string } | null>(null);
    // Kept for Dashboard's DM-header "last seen" consumer, which only needs
    // the latest offline transition of the open DM partner. Presence itself
    // goes through `presenceBus` (utils/presenceState.ts), which delivers
    // EVERY event — this single slot drops all but the last of a burst.
    const [statusChangedEvent, setStatusChangedEvent] = useState<{ user_id: string, status: string, custom_status_text: string | null, custom_status_emoji: string | null, game_name: string | null, last_seen_at: string | null, on_mobile: boolean } | null>(null);
    const [callEndedEvent, setCallEndedEvent] = useState<{ session_id: string } | null>(null);
    const [soloKickEvent, setSoloKickEvent] = useState<{ session_id: string } | null>(null);
    /** Multi-device answer race fix: pushed when a SIBLING device answers a
     *  call this device is still ringing for (see calls.service.ts's Redis
     *  claim in joinCall). Distinct from soloKickEvent — this fires on
     *  devices that never joined at all, so there's no LiveKit disconnect to
     *  handle, just the ringing UI to clear. */
    const [answeredElsewhereEvent, setAnsweredElsewhereEvent] = useState<{ session_id: string } | null>(null);
    const [groupMemberAddedEvent, setGroupMemberAddedEvent] = useState<{ conversation_id: string; system_text?: string } | null>(null);
    const [groupUpdatedEvent, setGroupUpdatedEvent] = useState<{
        conversation_id: string,
        action: string,
        user_id?: string,
        username?: string,
        system_text?: string,
        // Set by the server's metadata_changed broadcast when an admin
        // edits the group's title/icon. Either may be present, neither, or both.
        title?: string,
        avatar_attachment?: string,
    } | null>(null);
    const [avatarUpdatedEvent, setAvatarUpdatedEvent] = useState<{ user_id: string; avatar_url: string } | null>(null);
    /** Someone visible to us renamed themselves. The avatar half of this pair
     *  has always been broadcast; the username half never was, so a rename
     *  stayed stale on DM rows, chat headers and member lists until something
     *  unrelated refetched them. Payload carries the new handle directly —
     *  usernames aren't encrypted and the audience can already read them. */
    // A person (friend, group co-member or yourself on another device) changed how their avatar decoration
    // looks: the decoration, its colour/knobs, or the theme that "Match theme" follows. Public values, sent in full.
    const [cosmeticsUpdatedEvent, setCosmeticsUpdatedEvent] = useState<{
        user_id: string;
        avatar_decoration: string | null;
        profile_theme: { primary: string; accent: string } | null;
        cosmetic_options: CosmeticOptions | null;
    } | null>(null);
    const [usernameUpdatedEvent, setUsernameUpdatedEvent] = useState<{ user_id: string; username: string; discriminator: number | null } | null>(null);
    /** `display_name` is optional: the API and the desktop app roll separately,
     *  so an older API sends none and the consumer must degrade to the seeded
     *  name (or the "Someone" fallback), not render `undefined`. */
    /** Phase M — Huddles. Each event surfaces as a one-shot state slot
     *  consumed by Dashboard's useEffects, mirroring the voiceStateEvent
     *  pattern. Setters bump even when the same payload arrives twice (the
     *  consumer effect is idempotent against the underlying state). */
    const [huddleSpawnEvent, setHuddleSpawnEvent] = useState<{ huddle_id: string; call: { call_id: string; name: string; spawner_user_id: string; spawned_at: string; participants?: string[] } } | null>(null);
    const [huddleDestroyEvent, setHuddleDestroyEvent] = useState<{ huddle_id: string; call_id: string } | null>(null);
    const [huddleRenameEvent, setHuddleRenameEvent] = useState<{ huddle_id: string; call_id: string; name: string } | null>(null);
    /** The creator of a call turned "end the call for everyone when I leave" on/off.
     *  `nonce` re-fires an identical value (off -> on -> off ...). */
    const [huddleParticipantEvent, setHuddleParticipantEvent] = useState<{ huddle_id: string; call_id: string; user_id: string; action: 'join' | 'leave'; display_name?: string; avatar_url?: string } | null>(null);
    /** A moderator with MANAGE_CALL_MEMBERS moved US into another call. Addressed to
     *  this user's devices only and carries a destination-scoped LiveKit
     *  token. The server has already moved our presence; it sends this BEFORE
     *  touching the old LiveKit room and only removes us from it if we are
     *  still there after a short grace period. So the consumer must leave the
     *  old room itself and connect to the new one WITHOUT re-issuing a REST
     *  leave. `from_call_id` names the room being left. The in-progress marker
     *  (utils/callTransition) is armed synchronously below, before this state
     *  is set, so a PARTICIPANT_REMOVED for the old room can never beat it.
     *  Nonce forces a re-fire if the same moderator moves us to the same call
     *  twice. */
    const [huddleForceMoveEvent, setHuddleForceMoveEvent] = useState<{
        huddle_id: string; call_id: string; call_name: string;
        livekit_url: string; livekit_token: string; moved_by: string; moved_by_name?: string;
        from_call_id?: string | null;
        /** The destination call's server (absent from older servers). */
        server_id?: string | null;
        /** true = we cannot see that call's channel: we are a guest of that one
         *  call and get its room key from a holder (utils/guestCallKey). */
        guest?: boolean;
        nonce: number;
    } | null>(null);
    /** `huddle:guest_key` / `huddle:guest_key_request` — capped queues drained by
     *  Dashboard (utils/guestCallKey). Queues, not one slot: several holders can
     *  answer, or ask, in the same tick. */
    const [guestKeyEvents, setGuestKeyEvents] = useState<GuestKeyEvent[]>([]);
    const [guestKeyRequestEvents, setGuestKeyRequestEvents] = useState<GuestKeyRequestEvent[]>([]);
    /** A moderator with MANAGE_CALL_MEMBERS DISCONNECTED us from a call. */
    const [huddleForceDisconnectEvent, setHuddleForceDisconnectEvent] = useState<ForceDisconnectEvent | null>(null);
    const [serverRemovedEvent, setServerRemovedEvent] = useState<{ server_id: string; reason: 'kick' | 'ban' | 'deleted' } | null>(null);
    /** `server:member_joined` — append-only queue (capped), drained by
     *  Dashboard, which distributes this device's channel keys to each joiner.
     *  A single nullable slot kept only the last of two joins that reached the
     *  socket before React rendered, and the earlier joiner got nothing from
     *  this holder. */
    const [serverMemberJoinedEvents, setServerMemberJoinedEvents] = useState<{ server_id: string; user_id: string; ts: number }[]>([]);
    /** Fires when ANY permission-affecting mutation lands on the server
     *  (role create/update/delete, role assign/unassign, channel/category
     *  override changes). Dashboard's consumer refetches myPermissions +
     *  channels for the affected server so the UI gates update live.
     *  Includes a monotonic `ts` so repeated events for the same server
     *  still trigger the consumer's useEffect (React deps comparison). */
    const [permissionsChangedEvent, setPermissionsChangedEvent] = useState<{ server_id: string; ts: number } | null>(null);
    /** Fires on channel create/update/delete (server:channels_changed carries
     *  ONLY server_id — never a channel_id, so a channel that's about to get
     *  a private override doesn't leak its existence pre-fanout). Dashboard's
     *  consumer refetches the channel list AND requests Sender Keys for any
     *  channel this device is now missing, so a channel someone else just
     *  created (and already keyed) becomes usable immediately instead of only
     *  on this device's next connect sweep. */
    const [channelsChangedEvent, setChannelsChangedEvent] = useState<{ server_id: string; ts: number } | null>(null);
    /** Fires on server:members_changed — someone left, was kicked/banned/unbanned,
     *  or had their nickname or mute state edited. Dashboard bumps the roster
     *  refresh key so ServerContextPanel reloads its member list. Kept separate
     *  from server:permissions_changed so a nickname edit doesn't make every
     *  member re-resolve permissions and re-fetch channels. */
    const [serverMembersChangedEvent, setServerMembersChangedEvent] = useState<{ server_id: string; ts: number } | null>(null);
    /** Fires on server:updated — the server's own profile changed (name,
     *  description, icon, banner, default notification level, system channel).
     *  Carries ONLY server_id by design (icon/banner key material stays behind
     *  the REST gate); Dashboard's consumer reloads the servers list. Nothing
     *  used to listen for this because nothing used to SEND it — a rename or a
     *  new icon was invisible to every other member until they restarted. */
    const [serverUpdatedEvent, setServerUpdatedEvent] = useState<{ server_id: string; ts: number } | null>(null);
    /** Fires when someone pins or unpins in a channel. Channel pins are shared
     *  with the whole server, so without this the other members only saw the
     *  change on their next channel entry. Carries channel_id (unlike
     *  channels_changed) because the server already restricts this event's
     *  audience to members with VIEW_CHANNEL — see notifyChannelPinsChanged.
     *  Metadata only: the consumer refetches through the permission-checked
     *  GET /channels/:cid/saves rather than trusting anything in the payload.
     *  Also fired for channel:saves_changed (save/unsave without a pin change). */
    const [channelPinsChangedEvent, setChannelPinsChangedEvent] = useState<{ server_id: string; channel_id: string; ts: number } | null>(null);
    /** Imported history (Discord import phase 2). Rows are never fanned out one
     *  by one: `channel:import_progress` says "refetch the newest page of this
     *  channel" (throttled server-side), `channel:import_removed` says "drop
     *  every cached row of import X here". Metadata only; same VIEW_CHANNEL
     *  audience as pins. */
    const [channelImportEvent, setChannelImportEvent] = useState<
        | { kind: 'progress'; server_id: string; channel_id: string; ts: number }
        // Either a whole import (`import_id`) or one imported author's rows
        // (`import_author_id`: the claimant deleted them, phase 3).
        | { kind: 'removed'; server_id: string; channel_id: string; import_id?: string; import_author_id?: string; deleted_at?: number; ts: number }
        | null
    >(null);
    /** `import:message_reported` — to the IMPORTER only: a message they imported
     *  was reported (plan B6.2 rule 8). Never names the reporter. */
    const [importReportedEvent, setImportReportedEvent] = useState<{ server_id: string; channel_id: string; message_id: string; ts: number } | null>(null);
    /** `import:author_claim` (phase 3) — an imported author in a server you are
     *  in was claimed (`claimed_user_id`) or unclaimed (null): cached rows of
     *  that author re-render as the claimant or the imported name. */
    const [importClaimEvent, setImportClaimEvent] = useState<{ server_id: string; author_id: string; claimed_user_id: string | null; ts: number } | null>(null);
    /** `discord:claims_changed` (phase 3) — to YOU only: an import auto-claimed
     *  your Discord messages, or you can claim some. Metadata; re-read /discord/claims. */
    const [discordClaimsEvent, setDiscordClaimsEvent] = useState<{ server_id: string; ts: number } | null>(null);
    /** Fires on server:emojis_updated — a moderator added, renamed, or
     *  deleted one of this server's custom emojis (docs/custom-emoji-design.md).
     *  Carries ONLY server_id, same rationale as serverUpdatedEvent: the key
     *  material lives behind GET /servers/:id/emojis' own membership gate, so
     *  the WS payload never carries it — the consumer (useServerEmojis, via
     *  ChatPane) refetches through that gate instead of trusting the event. */
    const [emojisChangedEvent, setEmojisChangedEvent] = useState<{ server_id: string; ts: number } | null>(null);
    /** Fires on server:owner_lapsed (owner's entitlement expired — grace period
     *  started/still running) or server:owner_grace_cleared (owner resubscribed,
     *  transferred ownership, or an admin comp/trial grant reactivated them).
     *  Both directions previously had NO client-side listener at all — the
     *  "subscription lapsed" banner only ever updated on whatever schedule
     *  loadServers() happened to run on. Dashboard reacts by reloading the
     *  servers list so owner_lapsed_at reflects the change immediately. */
    const [serverGraceStatusEvent, setServerGraceStatusEvent] = useState<{ server_id: string; ts: number } | null>(null);
    /** Fires when ChannelKeyHandshakesService posts new envelopes for one of
     *  our devices. Dashboard pulls immediately so new joiners stop sitting on
     *  "Couldn't decrypt" placeholders while the distributor finishes its
     *  per-channel POSTs.
     *  Append-only array (capped), NOT a single nullable slot: a distributor
     *  posting envelopes for several channels in quick succession fires this
     *  once per channel, and React can batch multiple state updates into one
     *  render — a single-slot setState only keeps the LAST one, silently
     *  dropping every earlier channel's ready event in the same batch. The
     *  consumer drains the whole array per render instead of reading one value. */
    const [channelKeyEnvelopesReadyEvents, setChannelKeyEnvelopesReadyEvents] =
        useState<{ server_id: string; channel_id: string; epoch: number; ts: number }[]>([]);
    /** `channel:read` — one of MY other devices read a channel (multi-device
     *  audit 2026-10-03; utils/channelReadSync.ts). Append-only queue, drained
     *  by Dashboard, for the same reason as the queue above: reading several
     *  channels in a row on the phone lands several of these, possibly in one
     *  React batch, and a single slot would keep only the last. */
    const [channelReadEvents, setChannelReadEvents] = useState<ChannelReadEvent[]>([]);
    /** Fires when a keyless member device files a channel key request. Every
     *  online key-holder (VIEW-filtered server-side) receives this and, after
     *  a short jitter, re-checks the pending list and serves the keys.
     *  Append-only array (capped) for the same reason as above: a joiner
     *  filing requests for several channels in a loop can land more than one
     *  of these in the same React batch, and a single-slot setState would
     *  cancel the earlier server's pending serve (see Dashboard's consumer). */
    const [keyRequestedEvents, setKeyRequestedEvents] = useState<{
        server_id: string;
        channel_id: string;
        requester_user_id: string;
        requester_device_id: string;
        ts: number;
    }[]>([]);
    /** Fires when a member LOSES access to a Calls channel (kind 'huddle' /
     *  legacy 'voice') — a role edit, a channel/category override, a kick, a
     *  ban or a leave. The audience is the POST-change authorized holder set,
     *  so the demoted member is never told. Remaining holders mint the next
     *  epoch and redistribute it, which is what bounds the room-key material
     *  the demoted member keeps (see Dashboard's rotateCallsChannelKey).
     *
     *  Append-only capped array for the same reason as the two above: an admin
     *  editing several roles in a row lands a burst of these, and a single-slot
     *  setState would keep only the last — dropping every other channel's
     *  rotation. Dashboard coalesces the batch to one rotation per channel. */
    const [channelKeyRotationEvents, setChannelKeyRotationEvents] = useState<{
        server_id: string;
        channel_id: string;
        reason: string;
        /** Latest epoch at the access change (newer APIs) — see rotationAlreadyDone. */
        epoch_at_signal?: number;
        ts: number;
    }[]>([]);
    // Cap all three queues so a runaway burst (e.g. a bug elsewhere firing
    // these rapidly) can't grow state unboundedly across a long session.
    const EVENT_QUEUE_CAP = 100;
    const heartbeatInterval = useRef<ReturnType<typeof setInterval> | null>(null);
    // Increments each time the WS successfully opens (initial connect + every
    // reconnect). Consumers can watch this to re-announce presence.
    const [wsConnectCount, setWsConnectCount] = useState(0);
    // Bridges the connect effect's internal forceReconnect() out to the
    // OS-resume IPC listener effect below, which runs once (mount-only) and
    // therefore can't close over a value that's re-created every time the
    // [token] effect re-runs. Always points at the CURRENT connection
    // attempt's forceReconnect, reassigned every time that effect re-fires.
    const forceReconnectRef = useRef<() => void>(() => {});
    // Read (not rendered) by Dashboard's fallback-pull cadence.
    const wsHealthRef = useRef<WsHealth>({ confirmed: false, lastInboundAt: 0 });
    const getWsHealth = useCallback(() => wsHealthRef.current, []);

    // Keep stable refs so the ws.onmessage closure always uses the latest callbacks
    const onNewMessageRef = useRef(onNewMessage);
    useEffect(() => { onNewMessageRef.current = onNewMessage; }, [onNewMessage]);
    const onChannelMessageRef = useRef(onChannelMessage);
    useEffect(() => { onChannelMessageRef.current = onChannelMessage; }, [onChannelMessage]);
    // Same stale-closure guard, for the persisted system row's live twin.
    const onChannelSystemMessageRef = useRef(onChannelSystemMessage);
    useEffect(() => { onChannelSystemMessageRef.current = onChannelSystemMessage; }, [onChannelSystemMessage]);
    // ...and for the legacy ephemeral `channel:system_event` (the only signal
    // while the API's SYSTEM_MESSAGE_ROWS_ENABLED write flag is off).
    const onLegacySystemEventRef = useRef(onLegacySystemEvent);
    useEffect(() => { onLegacySystemEventRef.current = onLegacySystemEvent; }, [onLegacySystemEvent]);
    // Same stale-closure guard as the two above — the main connect effect's
    // deps are [token, deviceId], so its onmessage closure is only rebuilt on
    // a reconnect. myUserId can resolve (or change on an account switch)
    // without a reconnect in between, and a stale null here would silently
    // stop isSelfReadEvent from ever matching.
    const myUserIdRef = useRef(myUserId);
    useEffect(() => { myUserIdRef.current = myUserId; }, [myUserId]);

    useEffect(() => {
        if (!token) return;

        let dead = false;
        let connecting = false;
        let retryDelay = 1_000;
        // N-02: credentials ride Sec-WebSocket-Protocol. An API that predates
        // that (handshake succeeds, then it closes 1008 for "no token") is
        // detected by ONE query-auth probe after an unconfirmed header attempt;
        // only a probe that really connects marks the server legacy.
        let serverLacksHeaderAuth = false;
        let probeQueryAuth = false;
        let retryTimer: ReturnType<typeof setTimeout> | null = null;
        // Timestamp of the last byte we heard from the server on the CURRENT
        // socket (any message counts, not just presence:ack specifically —
        // see isSocketStale's doc comment). Reset on every onmessage and again
        // in onopen, so a fresh connection isn't judged against a previous
        // connection's silence.
        let lastInboundAt = Date.now();

        const clearRetryTimer = () => {
            if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
        };

        const scheduleReconnect = () => {
            clearRetryTimer(); // never two pending dials
            // Jittered: a server roll drops every client at the same instant.
            retryTimer = setTimeout(connect, jitteredDelay(retryDelay));
            retryDelay = Math.min(retryDelay * 2, 30_000);
        };

        // An "immediate" dial — spread over a second after a long outage, when
        // everyone else is likely coming back at this same moment too.
        const dialSoon = () => {
            const wait = outageDialDelayMs(Date.now() - lastInboundAt);
            if (wait > 0) retryTimer = setTimeout(connect, wait);
            else connect();
        };

        // Called when we know connectivity is back (network online event or
        // page becoming visible after sleep). Cancels any pending retry timer,
        // resets the backoff, and dials at once (see dialSoon).
        const connectNow = () => {
            clearRetryTimer();
            retryDelay = 1_000;
            dialSoon();
        };

        // Unconditionally tears down whatever socket exists — regardless of
        // its reported readyState — and redials immediately. This is the
        // sleep fix: a half-open zombie socket is readyState OPEN, so it can
        // never be caught by "reconnect only if CLOSED" logic. Anything that
        // KNOWS (or strongly suspects) the current connection is stale should
        // call this instead of connectNow, which still trusts readyState.
        const forceReconnect = () => {
            if (dead) return;
            console.log('[WS] force-reconnect — tearing down current socket');
            clearRetryTimer();
            retryDelay = 1_000;
            wsHealthRef.current = { ...wsHealthRef.current, confirmed: false };
            if (wsRef.current) {
                const stale = wsRef.current;
                // Prevent the zombie's belated onclose (if the OS ever does
                // notice) from scheduling a SECOND reconnect on top of the one
                // we're about to start.
                stale.onclose = null;
                try { stale.close(); } catch { /* already dead — fine */ }
                wsRef.current = null;
            }
            resetRemoteAttention();
            dialSoon();
        };
        forceReconnectRef.current = forceReconnect;

        // network 'online' and page-visibility both fire on wake, but neither
        // is authoritative on its own (a laptop can wake with the same Wi-Fi
        // already associated, so 'online' never re-fires; a minimized-but-not-
        // hidden Electron window may never fire visibilitychange either) — so
        // this is a second line of defence behind the liveness watchdog in the
        // heartbeat interval below, not the primary mechanism. Only force a
        // reconnect when the socket both LOOKS open and IS stale by the same
        // measure the watchdog uses; a healthy socket shouldn't be torn down
        // just because the tab regained focus.
        const checkLivenessNow = () => {
            if (dead) return;
            if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED) {
                connectNow();
            } else if (
                wsRef.current.readyState === WebSocket.OPEN &&
                isSocketStale(lastInboundAt, Date.now())
            ) {
                forceReconnect();
            }
            // CONNECTING / CLOSING: already in flight, leave it be.
        };

        const onOnline = () => {
            console.log('[WS] network online — checking connection');
            checkLivenessNow();
        };

        const onVisibilityChange = () => {
            if (!document.hidden) {
                console.log('[WS] page visible — checking connection');
                checkLivenessNow();
            }
        };

        window.addEventListener('online', onOnline);
        document.addEventListener('visibilitychange', onVisibilityChange);

        // The kill switch lifted (ClientControlGate saw it on
        // /v1/client-status): dial now instead of waiting out the long
        // backstop timer armed on the 4503 close below. Reconnecting is what
        // drives Dashboard's full resync, exactly as after any outage.
        const onAppResumed = () => {
            if (dead) return;
            console.log('[WS] app resumed — reconnecting');
            connectNow();
        };
        window.addEventListener(APP_RESUMED_EVENT, onAppResumed);

        const connect = async () => {
            if (dead) return;
            // Don't open a second socket if one is already connecting or open.
            if (wsRef.current && wsRef.current.readyState !== WebSocket.CLOSED) return;
            // The attest await below opens a window before wsRef is assigned;
            // without this flag two concurrent callers (reconnect timer + an
            // online/visibility connectNow) could both pass the checks and open
            // duplicate sockets. The flag holds across the await.
            if (connecting) return;
            connecting = true;
            try {
                // Official-build attestation (parity with the REST header). Empty
                // in dev / forks → omitted; the server enforces only when set.
                let attest: string | null = null;
                try {
                    attest = (await window.electronAPI?.attestSign?.()) || null;
                } catch { /* no signer (web/dev) — connect without it */ }
                // Re-check after the await — state may have changed while signing.
                if (dead) return;
                if (wsRef.current && wsRef.current.readyState !== WebSocket.CLOSED) return;

                // Phase 7 / device sprawl: device_id is additive and optional —
                // an older API build ignores unknown query params entirely, and
                // this connection's authorization still rests solely on `token`.
                // Lets the gateway record a real last_seen_at heartbeat for the
                // SPECIFIC device that's connected, not just "some device of
                // this user is online" (which JWT alone can't distinguish).
                const wsOpenStartedAt = performance.now();   // connect-time stopwatch (utils/netTiming.ts)
                const authMode: WsAuthMode = (serverLacksHeaderAuth || probeQueryAuth) ? 'query' : 'header';
                const wasProbe = probeQueryAuth;
                probeQueryAuth = false;
                const target = buildWsConnect({ base: WS_BASE, token, version: APP_VERSION, attest, deviceId, mode: authMode, callServers: Object.keys(CALL_SERVER_HOSTS) });
                const ws = target.protocols ? new WebSocket(target.url, target.protocols) : new WebSocket(target.url);
                wsRef.current = ws;

            // Set once this socket has proven a real round trip (see onmessage
            // below) — guards 'cipherline:ws-connected' so it fires at most
            // once per connection, not on every subsequent message.
            let confirmedConnected = false;

            ws.onopen = () => {
                resetServerCaps(); // a new socket may be an older server: re-learn what it accepts
                netTiming().wsOpened(performance.now() - wsOpenStartedAt);
                retryDelay = 1000;
                lastInboundAt = Date.now();
                console.log('[WS] Connected ✓');
                // Continuity: carries the current attention verdict on every
                // heartbeat, including this very first one — idle poller
                // starts at +Infinity (see its declaration) until the idle
                // poll's first read, so a fresh connect never CLAIMS
                // attention it hasn't verified.
                ws.send(currentHeartbeat());
                // Signal consumers (useUserStatus) to re-push their status so
                // friends see them as online after a reconnect. Fine to do
                // this on the bare handshake, unlike 'cipherline:ws-connected'
                // below — worst case it's re-sent moments later on the real
                // reconnect if this socket turns out to be a flap.
                setWsConnectCount(n => n + 1);

                heartbeatInterval.current = setInterval(() => {
                    if (ws.readyState !== WebSocket.OPEN) return;
                    // Liveness check rides the same timer as the heartbeat send
                    // rather than a separate interval: if nothing has arrived
                    // (including the server's own presence:ack) since well
                    // before now, sending another heartbeat into what's likely
                    // a dead buffer just delays detection. Force a reconnect
                    // instead of sending.
                    if (isSocketStale(lastInboundAt, Date.now())) {
                        console.warn(`[WS] no inbound traffic for over ${LIVENESS_TIMEOUT_MS / 1000}s on a socket reporting OPEN — presumed dead, forcing reconnect`);
                        forceReconnect();
                        return;
                    }
                    // Continuity: the same verdict the off-cycle sends use —
                    // one state machine, recomputed from the live idle/lock
                    // inputs at send time (a locked or suspended session
                    // reports false even if a timer runs late), never a
                    // second timer or a second heartbeat.
                    ws.send(currentHeartbeat());
                }, HEARTBEAT_INTERVAL_MS);
            };

            ws.onmessage = (event) => {
                // ANY inbound byte proves the socket is genuinely alive, which
                // is exactly what the liveness watchdog above needs — this
                // covers presence:ack as a side effect without having to
                // special-case it, since it's just one more message type.
                lastInboundAt = Date.now();
                if (wsRef.current === ws) wsHealthRef.current = { confirmed: true, lastInboundAt };
                // 'cipherline:ws-connected' drives OfflineScreen's reload, so
                // it must mean "the connection actually works", not just "the
                // TCP handshake completed" — those aren't the same thing right
                // after an OS resume/unlock, when Wi-Fi/VPN can still be
                // reassociating: a socket can open, then die again seconds
                // later, before ever completing a round trip. Firing on
                // onopen let that flap trigger OfflineScreen's reload while
                // the network was still bad — a page reload mid-flap racing
                // its own hydration fetches, landing back on a dead socket
                // immediately after. This first inbound message (in practice
                // the presence:ack the heartbeat above just requested) is
                // proof of a real client→server→client round trip, which a
                // bare handshake is not.
                if (!confirmedConnected) {
                    confirmedConnected = true;
                    if (authMode === 'query' && wasProbe) serverLacksHeaderAuth = true;
                    window.dispatchEvent(new CustomEvent('cipherline:ws-connected'));
                }
                try {
                    const msg = JSON.parse(event.data);

                    // The retired server-relayed history sync (an older device asking, or answering): ignored, see
                    // isRetiredHistorySyncFrame. Nothing is prompted, imported or stored.
                    if (isRetiredHistorySyncFrame(msg)) return;

                    // Server rejected a write-like event because the subscription
                    // lapsed (parity with the HTTP 403 subscription_required). Ask
                    // the SubscriptionContext to re-fetch so the read-only UI flips.
                    if (msg.event === 'error' && msg.data?.code === 'subscription_required') {
                        window.dispatchEvent(new CustomEvent('cipherline:subscription-required'));
                        return;
                    }

                    // Continuity (R6): the server's answer to "is one of my
                    // phones attentive" — on every heartbeat ack, and pushed at
                    // once when a phone flips foreground/background. The
                    // notification pipeline reads it (utils/remoteAttention.ts);
                    // a missing field (older server, Redis hiccup) reads as
                    // unknown, which means "notify as before".
                    if (msg.event === 'presence:ack') noteServerCaps(msg.data);
                    if (msg.event === 'presence:ack' || msg.event === 'presence:attention') {
                        applyRemoteAttention(msg.data);
                    }

                    if (msg.event === 'typing:start' || msg.event === 'typing:stop') {
                        const { conversation_id, user_id } = msg.data;
                        if (msg.event === 'typing:start') {
                            const now = Date.now();
                            // Refreshes within TYPING_REFRESH_MIN_MS keep the same state object (no re-render);
                            // older clients still send a start per keystroke.
                            liveTyping.start(conversation_id, user_id, now, TYPING_REFRESH_MIN_MS);
                        } else {
                            liveTyping.stop(conversation_id, user_id);
                        }
                    }

                    if (msg.event === 'message:read') {
                        const { conversation_id, reader_user_id, read_at } = msg.data;
                        if (conversation_id && reader_user_id) {
                            liveReceipts.set(conversation_id, reader_user_id, read_at ?? Date.now());
                            // Continuity — self-read sync: the server now
                            // includes the reader's OWN other devices in this
                            // broadcast (see isSelfReadEvent's doc comment)
                            // specifically so reading on one device clears the
                            // badge everywhere else. Idempotent by design —
                            // this fires even for the reporting device itself
                            // (best-effort server-side exclusion, not
                            // guaranteed), and re-applying "clear this
                            // conversation's badge" a second time is a no-op.
                            if (isSelfReadEvent(reader_user_id, myUserIdRef.current)) {
                                const selfRead = parseSelfReadEvent(msg.data, myUserIdRef.current);
                                if (selfRead) setSelfReadEvents(prev => [...prev, selfRead].slice(-EVENT_QUEUE_CAP));
                            }
                        }
                    }

                    // A roster may have changed: drop any recipient bundle primed
                    // for a message still being typed, so it cannot miss a new
                    // member or device (utils/recipientBundles.ts). Removals are
                    // enforced by the server at send time either way.
                    if (msg.event === 'group:member_added' || msg.event === 'group:updated'
                        || msg.event === 'device:linked' || msg.event === 'friend:removed') {
                        recipientBundles.invalidate();
                    }

                    if (msg.event === 'message:new') {
                        // Server is telling us there are new messages — pull immediately
                        onNewMessageRef.current?.();
                    }

                    if (msg.event === 'channel:message_new') {
                        // Channel message arrives inline — no need for a follow-up REST pull.
                        // Dashboard decrypts it and appends to channel message state.
                        onChannelMessageRef.current?.(msg.data as ChannelMessageEvent);
                    }

                    if (msg.event === 'device:pairing_request') {
                        setPairingRequest({
                            requesting_device_id: msg.data.requesting_device_id,
                            device_name: msg.data.device_name
                        });
                    }

                    // QR-2 — a device was just linked via QR sign-in, fanned
                    // out to the account's OTHER devices. See
                    // parseDeviceLinkedEvent's doc above for why this used to
                    // be a server event with no listener anywhere.
                    if (msg.event === 'device:linked') {
                        const parsed = parseDeviceLinkedEvent(msg.data);
                        // No warning on the device that approved the link: the person just did it here.
                        if (parsed && !isLinkApprovedByThisDevice(parsed.approved_by_device_id, deviceId)) setDeviceLinkedEvent(parsed);
                    }

                    // Device approval (DEVICE_APPROVAL_REQUIRED): a new device is
                    // waiting for approval / a request ended. Consumed by
                    // DeviceApprovalHost and Settings → Devices through the bus.
                    if (msg.event === 'device:approval_pending' || msg.event === 'device:reset_requested' || msg.event === 'device:approval_resolved') {
                        dispatchDeviceApprovalFrame(msg.event, msg.data);
                    }

                    if (msg.event === 'friend:request') {
                        setFriendRequestEvent({ recipient_id: msg.data.recipient_id });
                    }

                    // Someone signed up with MY referral link. Public tag + time only;
                    // consumers subscribe to the bus (utils/referralEvents.ts).
                    if (msg.event === 'referral:redeemed') {
                        const ev = parseReferralRedeemed(msg.data);
                        if (ev) referralRedeemedBus.emit(ev);
                    }

                    if (msg.event === 'user:status_changed') {
                        presenceBus.emit({ kind: 'changed', entry: msg.data as WirePresence });
                        setStatusChangedEvent({
                            user_id: msg.data.user_id,
                            status: msg.data.status,
                            custom_status_text: msg.data.custom_status_text ?? null,
                            custom_status_emoji: msg.data.custom_status_emoji ?? null,
                            game_name: msg.data.game_name ?? null,
                            last_seen_at: msg.data.last_seen_at ?? null,
                            on_mobile: msg.data.on_mobile === true,
                        });
                        // An offline user cannot still be typing — this is the
                        // other half of the stale-"typing…" fix alongside the
                        // expiry in typingStore.ts. Covers the case where the
                        // presence:offline signal (server-side disconnect
                        // detection) beats the 5s expiry, e.g. the app was
                        // force-quit right after a keystroke.
                        if (msg.data.status === 'offline') {
                            liveTyping.clearUser(msg.data.user_id);
                        }
                    }

                    if (msg.event === 'user:friends_status_batch') {
                        const batch = (Array.isArray(msg.data) ? msg.data : []) as WirePresence[];
                        presenceBus.emit({ kind: 'friends_batch', entries: batch });
                        const offlineIds = batch.filter(f => f.status === 'offline').map(f => f.user_id);
                        if (offlineIds.length > 0) {
                            liveTyping.clearUsers(offlineIds);
                        }
                    }

                    // The complete presence picture for our whole audience
                    // (friends, DM/group co-members, server co-members) on
                    // every (re)connect — anyone not listed is offline. What
                    // corrects a non-friend whose change we missed while this
                    // connection was down. Sent only by servers that also do
                    // per-connection auto-away (see useUserStatus).
                    if (msg.event === 'presence:snapshot') {
                        const users = (Array.isArray(msg.data?.users) ? msg.data.users : []) as WirePresence[];
                        presenceBus.emit({ kind: 'snapshot', entries: users, complete: msg.data?.complete === true });
                    }

                    // Our OWN choice changed (status picker on any device,
                    // "show when I'm on mobile") — sent only to our own
                    // sockets. useUserStatus / usePrivacySettings adopt it;
                    // see utils/ownStatusSync.ts.
                    if (msg.event === 'presence:self') {
                        selfPresenceBus.emit(msg.data);
                    }

                    // Another of OUR devices wrote an own-device slot (mutes, themes, ...): a content-free "pull now".
                    // Validated here (slot name only); each sync hook filters on the slot it owns.
                    if (msg.event === 'own_slot:changed') {
                        const slot = msg.data?.slot;
                        if (typeof slot === 'string' && /^[a-z_]{1,32}$/.test(slot)) {
                            window.dispatchEvent(new CustomEvent(OWN_SLOT_CHANGED_EVENT, { detail: { slot } }));
                        }
                    }

                    if (msg.event === 'friend:removed') {
                        setFriendRemovedEvent({
                            removed_by: msg.data.removed_by,
                            other_user_id: msg.data.other_user_id
                        });
                    }
                    if (msg.event === 'call:ended') {
                        setCallEndedEvent({ session_id: msg.data.session_id });
                    }
                    if (msg.event === 'call:solo_kick') {
                        setSoloKickEvent({ session_id: msg.data.session_id });
                    }
                    if (msg.event === 'call:answered_elsewhere') {
                        // Ignore our OWN join's echo. The server emits this
                        // push before the join's HTTP response is serialized,
                        // so on the winning device the frame lands while the
                        // accept flow is still awaiting axios and
                        // globalIncomingCall is still set — which is how
                        // answering on the device you are looking at used to
                        // toast "answered on your other device".
                        if (!isOwnAnswerEcho(msg.data?.device_id, deviceId)) {
                            setAnsweredElsewhereEvent({ session_id: msg.data.session_id });
                        }
                    }
                    // A gift this account bought or received changed state
                    // (paid / accepted / refunded). Id only; the card and the
                    // Settings list re-fetch it through the API.
                    if (msg.event === 'gift:updated') {
                        emitGiftUpdated(msg.data?.gift_id);
                    }
                    if (msg.event === 'friend:accepted') {
                        setFriendAcceptedEvent({
                            requester_id: msg.data.requester_id,
                            recipient_id: msg.data.recipient_id
                        });
                    }
                    if (msg.event === 'group:member_added') {
                        setGroupMemberAddedEvent({
                            conversation_id: msg.data.conversation_id,
                            system_text: msg.data.system_text,
                        });
                    }
                    if (msg.event === 'group:updated') {
                        setGroupUpdatedEvent({
                            conversation_id: msg.data.conversation_id,
                            action: msg.data.action,
                            user_id: msg.data.user_id,
                            username: msg.data.username,
                            system_text: msg.data.system_text,
                            title: msg.data.title,
                            avatar_attachment: msg.data.avatar_attachment,
                        });
                    }
                    if (msg.event === 'user:avatar_updated') {
                        setAvatarUpdatedEvent({
                            user_id: msg.data.user_id,
                            avatar_url: msg.data.avatar_url,
                        });
                    }
                    if (msg.event === 'friend:listening') {
                        // "Listening to ..." from a friend (or another device of yours). Friends-only
                        // server side; validated and expired by the store (utils/integrations/listening.ts).
                        applyListeningEvent(msg.data, myUserIdRef.current ?? null);
                    }
                    if (msg.event === 'friend:watching') {
                        // "Watching ..." - the same store, its own event (older clients never see it).
                        applyWatchingEvent(msg.data, myUserIdRef.current ?? null);
                    }
                    if (msg.event === 'user:high_five' && typeof msg.data?.from_user_id === 'string') {
                        // Delivered, never stored. useProfileMoments decides whether to celebrate (never under DND).
                        window.dispatchEvent(new CustomEvent(HIGH_FIVE_EVENT, {
                            detail: {
                                from_user_id: msg.data.from_user_id,
                                from_username: typeof msg.data.from_username === 'string' ? msg.data.from_username.slice(0, 64) : '',
                                count: typeof msg.data.count === 'number' ? msg.data.count : 0,
                            },
                        }));
                    }
                    if (msg.event === 'user:cosmetics_updated' && typeof msg.data?.user_id === 'string') {
                        const d = msg.data;
                        setCosmeticsUpdatedEvent({
                            user_id: d.user_id,
                            avatar_decoration: typeof d.avatar_decoration === 'string' ? d.avatar_decoration : null,
                            profile_theme: readTheme(d.profile_theme),
                            cosmetic_options: d.cosmetic_options && typeof d.cosmetic_options === 'object' ? d.cosmetic_options : null,
                        });
                    }
                    if (msg.event === 'user:username_updated') {
                        setUsernameUpdatedEvent({
                            user_id: msg.data.user_id,
                            username: msg.data.username,
                            discriminator: msg.data.discriminator ?? null,
                        });
                    }
                    if (msg.event === 'channel:voice_state') {
                        // Join or leave, the participant starts from "nothing
                        // on" — the server clears its copy on both too.
                        if (typeof msg.data?.channel_id === 'string' && typeof msg.data?.user_id === 'string') {
                            clearCallMediaUser(voiceChannelMediaKey(msg.data.channel_id), msg.data.user_id);
                        }
                        voiceStateBus.emit({
                            channel_id: msg.data.channel_id,
                            user_id: msg.data.user_id,
                            action: msg.data.action as 'join' | 'leave',
                            display_name: readDisplayName(msg.data.display_name),
                            avatar_url: readPresenceString(msg.data.avatar_url),
                        });
                    }
                    if (msg.event === 'huddle:call_spawned') {
                        setHuddleSpawnEvent({
                            huddle_id: msg.data.huddle_id,
                            call: msg.data.call,
                        });
                    }
                    if (msg.event === 'huddle:call_destroyed') {
                        if (typeof msg.data?.call_id === 'string') clearCallMediaKey(huddleCallMediaKey(msg.data.call_id));
                        setHuddleDestroyEvent({
                            huddle_id: msg.data.huddle_id,
                            call_id: msg.data.call_id,
                        });
                    }
                    if (msg.event === 'huddle:call_renamed') {
                        setHuddleRenameEvent({
                            huddle_id: msg.data.huddle_id,
                            call_id: msg.data.call_id,
                            name: msg.data.name,
                        });
                    }
                    if (msg.event === 'huddle:participant') {
                        if (typeof msg.data?.call_id === 'string' && typeof msg.data?.user_id === 'string') {
                            clearCallMediaUser(huddleCallMediaKey(msg.data.call_id), msg.data.user_id);
                        }
                        setHuddleParticipantEvent({
                            huddle_id: msg.data.huddle_id,
                            call_id: msg.data.call_id,
                            user_id: msg.data.user_id,
                            action: msg.data.action as 'join' | 'leave',
                            display_name: readDisplayName(msg.data.display_name),
                            avatar_url: readPresenceString(msg.data.avatar_url),
                        });
                    }
                    // Out-of-call camera / screen-share presence. Written straight
                    // into its external store (utils/callMediaPresence) rather
                    // than a one-slot *Event state: several people can toggle in
                    // the same tick, and a one-slot value would drop all but the
                    // last. Already VIEW_CHANNEL-filtered server-side.
                    if (msg.event === 'call:media_state') {
                        applyCallMediaEvent(msg.data);
                    }
                    if (msg.event === 'huddle:force_move') {
                        const fromCallId = parseFromCallId(msg.data.from_call_id);
                        // Arm the marker NOW, synchronously, before any React
                        // state: the old room's PARTICIPANT_REMOVED (if the
                        // server has to fall back to removing us) must already
                        // read as part of this move when CallPane sees it.
                        callTransitions.begin({ kind: 'move', fromCallId, toCallId: msg.data.call_id });
                        setHuddleForceMoveEvent({
                            huddle_id: msg.data.huddle_id,
                            call_id: msg.data.call_id,
                            call_name: msg.data.call_name,
                            livekit_url: msg.data.livekit_url,
                            livekit_token: msg.data.livekit_token,
                            moved_by: msg.data.moved_by,
                            moved_by_name: readDisplayName(msg.data.moved_by_name),
                            from_call_id: fromCallId,
                            server_id: typeof msg.data.server_id === 'string' ? msg.data.server_id : null,
                            guest: msg.data.guest === true,
                            nonce: Date.now(),
                        });
                    }
                    if (msg.event === 'huddle:guest_key') {
                        const gk = parseGuestKeyEvent(msg.data);
                        if (gk) setGuestKeyEvents(prev => [...prev, gk].slice(-EVENT_QUEUE_CAP));
                    }
                    if (msg.event === 'huddle:guest_key_request') {
                        const gr = parseGuestKeyRequestEvent(msg.data);
                        if (gr) setGuestKeyRequestEvents(prev => [...prev, gr].slice(-EVENT_QUEUE_CAP));
                    }
                    if (msg.event === 'huddle:force_disconnect') {
                        const fd = parseForceDisconnect(msg.data);
                        if (fd) {
                            callTransitions.begin({ kind: 'disconnect', fromCallId: fd.call_id, toCallId: null });
                            setHuddleForceDisconnectEvent({ ...fd, nonce: Date.now() });
                        }
                    }
                    if (msg.event === 'server:removed') {
                        setServerRemovedEvent({
                            server_id: msg.data.server_id,
                            reason: msg.data.reason as 'kick' | 'ban',
                        });
                    }
                    if (msg.event === 'server:member_joined') {
                        tapRaidJoin(msg.data?.server_id, msg.data?.user_id); // live raid view: no-op unless open for this server
                        if (typeof msg.data?.server_id === 'string') window.dispatchEvent(new CustomEvent(SERVER_ROSTER_EVENT, { detail: { server_id: msg.data.server_id } }));
                        setServerMemberJoinedEvents(prev => [...prev, {
                            server_id: msg.data.server_id,
                            user_id: msg.data.user_id,
                            ts: Date.now(),
                        }].slice(-EVENT_QUEUE_CAP));
                    }
                    if (msg.event === 'server:permissions_changed') {
                        // The warning mark on the server name re-reads (a bot paused, a moderator stopped or let go).
                        window.dispatchEvent(new CustomEvent(BLOCKED_CHANGED_EVENT, { detail: { server_id: msg.data.server_id } }));
                        // Use Date.now() as the timestamp so repeated permission
                        // events for the same server produce distinct objects —
                        // otherwise React's deps comparison wouldn't fire the
                        // consumer's useEffect a second time.
                        setPermissionsChangedEvent({
                            server_id: msg.data.server_id,
                            ts: Date.now(),
                        });
                    }
                    if (msg.event === 'server:channels_changed') {
                        setChannelsChangedEvent({
                            server_id: msg.data.server_id,
                            ts: Date.now(),
                        });
                    }
                    if (msg.event === 'server:members_changed') {
                        tapRaidRosterChanged(msg.data?.server_id);
                        if (typeof msg.data?.server_id === 'string') window.dispatchEvent(new CustomEvent(SERVER_ROSTER_EVENT, { detail: { server_id: msg.data.server_id } }));
                        setServerMembersChangedEvent({
                            server_id: msg.data.server_id,
                            ts: Date.now(),
                        });
                    }
                    if (msg.event === 'server:updated') {
                        setServerUpdatedEvent({
                            server_id: msg.data.server_id,
                            ts: Date.now(),
                        });
                    }
                    // channel:saves_changed (a message was server-saved or
                    // unsaved without its pin changing) shares this state: the
                    // consumer's only job is "refetch this channel's saved +
                    // pinned lists", which one GET /saves answers for both.
                    if (msg.event === 'channel:pins_changed' || msg.event === 'channel:saves_changed') {
                        setChannelPinsChangedEvent({
                            server_id: msg.data.server_id,
                            channel_id: msg.data.channel_id,
                            ts: Date.now(),
                        });
                    }
                    if (msg.event === 'channel:import_progress' && typeof msg.data?.channel_id === 'string') {
                        setChannelImportEvent({ kind: 'progress', server_id: String(msg.data.server_id ?? ''), channel_id: msg.data.channel_id, ts: Date.now() });
                    }
                    if (msg.event === 'channel:import_removed' && typeof msg.data?.channel_id === 'string'
                        && (typeof msg.data?.import_id === 'string' || typeof msg.data?.import_author_id === 'string')) {
                        setChannelImportEvent({
                            kind: 'removed', server_id: String(msg.data.server_id ?? ''), channel_id: msg.data.channel_id,
                            ...(typeof msg.data.import_id === 'string' ? { import_id: msg.data.import_id } : {}),
                            ...(typeof msg.data.import_author_id === 'string' ? { import_author_id: msg.data.import_author_id } : {}),
                            ...(Number.isFinite(Date.parse(String(msg.data.deleted_at))) ? { deleted_at: Date.parse(String(msg.data.deleted_at)) } : {}),
                            ts: Date.now(),
                        });
                    }
                    if (msg.event === 'import:author_claim' && typeof msg.data?.author_id === 'string') {
                        setImportClaimEvent({
                            server_id: String(msg.data.server_id ?? ''), author_id: msg.data.author_id,
                            claimed_user_id: typeof msg.data.claimed_user_id === 'string' ? msg.data.claimed_user_id : null, ts: Date.now(),
                        });
                    }
                    if (msg.event === 'discord:claims_changed') {
                        setDiscordClaimsEvent({ server_id: String(msg.data?.server_id ?? ''), ts: Date.now() });
                    }
                    // Phase 3b: your Discord link was moved to or away from this
                    // account (a Discord sign-in elsewhere). Metadata only: the
                    // shared link store re-reads /discord/link, which drives
                    // Settings and the "moved to another account" notice.
                    // (A window event, not an import: this hook must not pull the
                    // Discord API module into everything that uses it.)
                    if (msg.event === 'discord:link_changed') {
                        window.dispatchEvent(new CustomEvent(DISCORD_LINK_CHANGED_EVENT));
                        setDiscordClaimsEvent({ server_id: '', ts: Date.now() });
                    }
                    if (msg.event === 'import:message_reported' && typeof msg.data?.message_id === 'string') {
                        setImportReportedEvent({ server_id: String(msg.data.server_id ?? ''), channel_id: String(msg.data.channel_id ?? ''), message_id: msg.data.message_id, ts: Date.now() });
                    }
                    if (msg.event === 'server:emojis_updated') {
                        // The picker's "Other servers" lists ask again on their next open.
                        void import('../utils/otherServerEmojis').then(m => m.markOtherServerEmojisStale());
                        setEmojisChangedEvent({
                            server_id: msg.data.server_id,
                            ts: Date.now(),
                        });
                    }
                    // Stickers: payload is `{ server_id }` only (the list endpoint is
                    // the one place that decides who sees key material), so refetch
                    // that server's list into the shared cache. Only a server whose
                    // list this session already holds — nothing is fetched for one
                    // that was never opened in a picker or a sticker message.
                    // Loaded on demand: this hook must not pull axios into everything that uses it.
                    if (msg.event === 'server:stickers_updated' && typeof msg.data?.server_id === 'string' && token) {
                        const sid = msg.data.server_id as string;
                        void import('../utils/stickers/serverStickers').then(({ refreshServerStickers, stickerListCache }) => {
                            if (stickerListCache.has(sid)) return refreshServerStickers(sid, token);
                        }).catch(() => {});
                    }
                    if (msg.event === 'server:owner_lapsed' || msg.event === 'server:owner_grace_cleared') {
                        setServerGraceStatusEvent({
                            server_id: msg.data.server_id,
                            ts: Date.now(),
                        });
                    }
                    if (msg.event === 'channel:read') {
                        const ev = parseChannelReadEvent(msg.data);
                        if (ev) setChannelReadEvents(prev => [...prev, ev].slice(-EVENT_QUEUE_CAP));
                    }
                    if (msg.event === 'server:channel_key_envelopes_ready') {
                        setChannelKeyEnvelopesReadyEvents(prev => [...prev, {
                            server_id:  msg.data.server_id,
                            channel_id: msg.data.channel_id,
                            epoch:      msg.data.epoch,
                            ts: Date.now(),
                        }].slice(-EVENT_QUEUE_CAP));
                    }
                    if (msg.event === 'server:key_requested') {
                        setKeyRequestedEvents(prev => [...prev, {
                            server_id:           msg.data.server_id,
                            channel_id:          msg.data.channel_id,
                            requester_user_id:   msg.data.requester_user_id,
                            requester_device_id: msg.data.requester_device_id,
                            ts: Date.now(),
                        }].slice(-EVENT_QUEUE_CAP));
                    }
                    // Moderator delete-for-everyone (ban clean-up / purge): ids only. Dashboard drops them from
                    // its message state (utils/modEvents.ts).
                    if (msg.event === 'channel:messages_redacted') {
                        const detail = parseMessagesRedacted(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(MESSAGES_REDACTED_EVENT, { detail }));
                    }
                    // A member reported something to this server's moderators (sent only to moderators).
                    if (msg.event === 'server:mod_report') {
                        const detail = parseModReport(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(MOD_REPORT_EVENT, { detail }));
                    }
                    // Mod inbox pokes (moderators only): an automation's "Tell mods", and a moderation case opened / changed.
                    if (msg.event === 'server:mod_inbox') {
                        const detail = parseModInbox(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(MOD_INBOX_EVENT, { detail }));
                    }
                    // Server Automations (ids only; the words are rendered here from E2EE templates): a welcome / level-up / call-ping notice,
                    // an automation that paused itself (managers), a recurring message running low (managers' devices top it up).
                    if (msg.event === 'server:automation_notice') {
                        const detail = parseAutomationNotice(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(AUTOMATION_NOTICE_EVENT, { detail }));
                    }
                    if (msg.event === 'server:automation_paused') {
                        const detail = parseAutomationPaused(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(AUTOMATION_PAUSED_EVENT, { detail }));
                    }
                    if (msg.event === 'server:schedule_refill') {
                        const detail = parseScheduleRefill(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(SCHEDULE_REFILL_EVENT, { detail }));
                    }
                    if (msg.event === 'server:case') {
                        const detail = parseModCase(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(MOD_CASE_EVENT, { detail }));
                    }
                    // Moderation Phase 2 (protection). Window events, like the two above (utils/safety.ts):
                    //   server:lockdown        every member: banner on / off
                    //   server:safety_alert    moderators: raid detected, lockdown started, someone waiting to join
                    //   server:join_decision   the applicant: approved or declined
                    //   server:safety_changed  managers: another manager edited the settings, refetch
                    //   server:antinuke_alert  the owner and trusted admins: a moderator went over a limit
                    // Moderation Phase 3b (rules): a moderator saved a new signed rule set. A POLL TRIGGER (ids and numbers
                    // only): RulesHost refetches after a random 0-10 s so a large server does not stampede the API.
                    // Bot platform T8: every bot event goes to AppsHost (utils/apps/appsEvents.ts), which checks it is allowed and shaped.
                    if (typeof msg.event === 'string' && APPS_WS_EVENTS.has(msg.event)) {
                        window.dispatchEvent(new CustomEvent<AppsWsDetail>(APPS_WS_EVENT, { detail: { event: msg.event, data: msg.data } }));
                    }
                    // Apps/bots/webhooks dark-launch switch moved (admin): AppsHost asks the access probes again. No payload.
                    if (msg.event === 'apps:access_changed') window.dispatchEvent(new CustomEvent('cipherline:apps-access-changed'));
                    // In-chat apps (contract §7.7, §11.5): every `miniapp:*` push goes to the apps runtime, which validates it.
                    if (typeof msg.event === 'string') dispatchMiniappWs(msg.event, msg.data);
                    if (msg.event === 'server:ruleset') {
                        const detail = parseRulesetEvent(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(RULESET_EVENT, { detail }));
                    }
                    // Moderation 5.3 (automod on moderators' devices): a new flag is waiting. A POLL TRIGGER ({server_id} only, sent to
                    // the moderators who switched automod on): the verifier host claims the work (utils/rules/automodVerifierHost.ts).
                    if (msg.event === 'server:automod_pending') {
                        const detail = parseAutomodPending(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(AUTOMOD_PENDING_EVENT, { detail }));
                    }
                    // Cloud AI connector (docs/plans/cloud-mcp.md section 5): a change set an assistant on the web drafted changed state. A POLL
                    // TRIGGER ({id, status} only, sent to every device of the user): CloudReviewHost refetches the change sets waiting for review.
                    if (msg.event === 'ai:change_set') {
                        const detail = parseAiChangeSetEvent(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(AI_CHANGE_SET_EVENT, { detail }));
                    }
                    // The member experience (SPEC section 9): what moderation did to ME. Sent only to me. Validated here, then
                    // published on the window bus for MemberStateHost (components/modstate), which owns every consequence.
                    if (msg.event === 'member:actioned') {
                        const detail = parseMemberActioned(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(MEMBER_ACTIONED_EVENT, { detail }));
                    }
                    if (msg.event === 'member:warned') {
                        const detail = parseMemberWarned(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(MEMBER_WARNED_EVENT, { detail }));
                    }
                    if (msg.event === 'server:lockdown') {
                        const detail = parseLockdown(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(LOCKDOWN_EVENT, { detail }));
                    }
                    if (msg.event === 'server:safety_alert') {
                        const detail = parseSafetyAlert(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(SAFETY_ALERT_EVENT, { detail }));
                    }
                    if (msg.event === 'server:join_decision') {
                        const detail = parseJoinDecision(msg.data);
                        if (detail) window.dispatchEvent(new CustomEvent(JOIN_DECISION_EVENT, { detail }));
                    }
                    if (msg.event === 'server:safety_changed') {
                        const detail = parseSafetyAlert({ ...(msg.data ?? {}), kind: 'settings_changed' });
                        if (detail) window.dispatchEvent(new CustomEvent(SAFETY_CHANGED_EVENT, { detail }));
                    }
                    if (msg.event === 'server:antinuke_alert') {
                        const d = msg.data ?? {};
                        if (typeof d.server_id === 'string') window.dispatchEvent(new CustomEvent(SAFETY_ALERT_EVENT, { detail: { server_id: d.server_id, kind: 'antinuke', action: String(d.action ?? ''), blocked: !!d.blocked } }));
                    }
                    if (msg.event === 'server:channel_key_rotation_needed') {
                        const epochAtSignal = parseEpochAtSignal(msg.data.epoch_at_signal);
                        setChannelKeyRotationEvents(prev => [...prev, {
                            server_id:  msg.data.server_id,
                            channel_id: msg.data.channel_id,
                            // A kick / ban is told apart from a voluntary leave (API: `cause`), so the epoch is
                            // RECORDED as member_kicked / member_banned instead of collapsing to member_left.
                            reason:     refineRotationReason(msg.data.reason, msg.data.cause),
                            ...(epochAtSignal !== undefined ? { epoch_at_signal: epochAtSignal } : {}),
                            ts: Date.now(),
                        }].slice(-EVENT_QUEUE_CAP));
                    }
                    // Member joined / left / kicked / banned. The server has ALREADY
                    // stored this as a real history row (kind = 'system'); this is the
                    // live twin, handed to Dashboard to merge by id like a message.
                    if (msg.event === 'channel:system_message') {
                        onChannelSystemMessageRef.current?.(msg.data as ChannelSystemMessageEvent);
                    }
                    // The legacy ephemeral twin (usernames, nothing stored). The API
                    // keeps emitting it, and while its row-write flag is off it is the
                    // ONLY signal. Dashboard turns it into a non-persisted line (ids
                    // only) and drops it if the persisted row for the same occurrence
                    // arrives too. No single-slot state: a callback, like the above.
                    if (msg.event === 'channel:system_event') {
                        onLegacySystemEventRef.current?.(msg.data as Record<string, unknown>);
                    }
                    // Content-free by design (no `data` payload) — see
                    // useAnnouncements.ts's docblock for why this re-dispatches
                    // as a window CustomEvent rather than a setXxx state field:
                    // useAnnouncements is mounted separately inside
                    // AnnouncementBanners, not a consumer of this hook's return
                    // value. The event name is inlined (not imported from
                    // useAnnouncements.ts, which is `ANNOUNCEMENTS_CHANGED_EVENT`
                    // there and MUST stay in sync with the string below) because
                    // that module pulls in axios at load time, and axios's
                    // platform-detection code throws under useRealtime.test.ts's
                    // minimal window stub if imported transitively here.
                    if (msg.event === 'announcements:changed') {
                        window.dispatchEvent(new CustomEvent('cipherline:announcements-changed'));
                    }
                    // Admin kill switch: the gateway sends the notice, then
                    // closes with 4503 (handled in onclose below). Re-emitted
                    // as a window event for ClientControlGate, which owns the
                    // blocking screen and the poll for the switch to lift.
                    if (msg.event === 'app:suspended') {
                        dispatchSuspended(toNotice(msg.data));
                    }
                    // Server storage grace (packages/shared/storage-grace.ts):
                    // `{ server_id }` only — a refetch trigger, never the status
                    // itself. Re-emitted as a window event for the shared
                    // status store (utils/serverStorageStatusStore.ts →
                    // SERVER_STORAGE_STATUS_WINDOW_EVENT, inlined here for the
                    // same no-axios reason as above; a test pins the literal).
                    // Boosts put on, taken off or run out (hooks/useServerBoosts.ts).
                    if (msg.event === 'server:boosts_changed' && typeof msg.data?.server_id === 'string') {
                        window.dispatchEvent(new CustomEvent('cipherline:server-boosts-changed', { detail: { server_id: msg.data.server_id } }));
                    }
                    if (msg.event === 'server:storage_status_changed' && typeof msg.data?.server_id === 'string') {
                        window.dispatchEvent(new CustomEvent('cipherline:server-storage-status-changed', {
                            detail: { server_id: msg.data.server_id },
                        }));
                    }
                } catch (e) {
                    console.error('Failed to parse WS message', e);
                }
            };

            ws.onerror = (err) => console.error('WS Error:', err);

            ws.onclose = (ev) => {
                if (authMode === 'header' && !confirmedConnected && ev.code === 1008) probeQueryAuth = true;
                if (heartbeatInterval.current) clearInterval(heartbeatInterval.current);
                if (wsRef.current === ws) {
                    wsRef.current = null;
                    wsHealthRef.current = { ...wsHealthRef.current, confirmed: false };
                }
                // No socket, so no answer about the phone: unknown, not "quiet".
                resetRemoteAttention();

                // Server rejected us as too old — stop reconnecting and let the
                // global upgrade overlay take over the UI. Reconnecting would
                // just loop against the same 4426.
                if (ev.code === WS_CLOSE_UPGRADE_REQUIRED) {
                    dead = true;
                    window.dispatchEvent(new CustomEvent('cipherline:upgrade-required'));
                    return;
                }

                // Server rejected our client attestation. Reconnecting would
                // loop against the same rejection, so stop and surface the
                // upgrade overlay — the remedy is the same (install/update the
                // official build). Should be unreachable for a current official
                // client; only fires for forks or a rotated-out build secret.
                if (ev.code === WS_CLOSE_ATTESTATION_REQUIRED) {
                    dead = true;
                    window.dispatchEvent(new CustomEvent('cipherline:upgrade-required'));
                    return;
                }

                // Admin kill switch. NOT a sign-out and NOT "offline": the
                // blocking shutdown screen takes over (ClientControlGate),
                // and the gate's poll fires APP_RESUMED_EVENT when it lifts,
                // which redials at once (onAppResumed above). The long timer
                // is only a backstop in case that never arrives — each dial
                // during the shutdown is refused before any auth work, so it
                // costs the server nothing. No 'cipherline:ws-disconnected':
                // the offline overlay would be the wrong story.
                if (ev.code === WS_CLOSE_APP_SUSPENDED) {
                    dispatchSuspended();
                    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
                    retryDelay = 120_000;
                    scheduleReconnect();
                    return;
                }

                // Server revoked this session. Stop reconnecting and let
                // AuthContext clear credentials + show login.
                //
                // Only 'Account disabled' means the account itself is blocked.
                // Every other revocation ('Session revoked') is a sign-out the
                // account survives: a password change or "sign out everywhere"
                // on another device, a revoked device, or a support/admin
                // sign-out. The close carries no finer reason, so the message
                // must not guess one (it used to say the password changed).
                if (ev.code === WS_CLOSE_SESSION_REVOKED) {
                    dead = true;
                    const message = sessionRevokedMessage(ev.reason);
                    window.dispatchEvent(new CustomEvent('cipherline:session-revoked', { detail: { message } }));
                    return;
                }

                if (!dead) {
                    // Notify useNetworkStatus so the OfflineScreen overlay can
                    // appear immediately when connectivity is lost (covers the
                    // case where navigator.onLine still reports true — e.g.
                    // Wi-Fi up but router dead / DNS broken / VPN dropped).
                    window.dispatchEvent(new CustomEvent('cipherline:ws-disconnected'));
                    scheduleReconnect();
                }
            };
            } finally {
                // Socket created + handlers wired (or we bailed) — release the
                // in-flight latch. From here the readyState guard prevents dups.
                connecting = false;
            }
        };

        connect();

        return () => {
            dead = true;
            window.removeEventListener(APP_RESUMED_EVENT, onAppResumed);
            window.removeEventListener('online', onOnline);
            document.removeEventListener('visibilitychange', onVisibilityChange);
            if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
            if (heartbeatInterval.current) clearInterval(heartbeatInterval.current);
            wsRef.current?.close();
            wsRef.current = null;
            wsHealthRef.current = { confirmed: false, lastInboundAt: 0 };
            resetRemoteAttention();
        };
    // deviceId is in the deps: a late-arriving deviceId (assigned shortly
    // after boot, once device registration completes) previously never
    // triggered a re-dial, so the gateway couldn't attribute that connection
    // to a specific device until the NEXT natural reconnect. Re-running this
    // effect tears down and reopens the socket, which only happens once in
    // practice — deviceId goes null-or-undefined -> a real id and then stays put.
    }, [token, deviceId]);

    // OS-level wake signal (electron/main.ts powerMonitor 'resume' /
    // 'unlock-screen') — the most reliable trigger there is, so this skips
    // straight to forceReconnect() rather than waiting for the liveness
    // watchdog above to independently notice the same thing up to
    // LIVENESS_TIMEOUT_MS later. Registered once (mount-only, no [token] dep)
    // via forceReconnectRef so it always calls into whichever connect effect
    // is current, even across a token change. No-ops outside Electron.
    useEffect(() => {
        const unsub = window.electronAPI?.onOsResume?.(() => {
            console.log('[WS] OS resume/unlock — forcing reconnect');
            // Freeze log: everything a wake sets off lands in this window.
            setTimeout(beginActivity('resume:wake'), 15_000);
            forceReconnectRef.current();
        });
        return () => unsub?.();
    }, []);

    // Expires stale "typing…" entries even with no further WS traffic for
    // that conversation — the other half of the fix alongside the
    // offline-clear above. `pruneExpiredTyping` is a no-op (returns the same
    // object reference) once nothing is left to expire, so this interval
    // costs a cheap map walk and no re-render the vast majority of the time
    // it fires. A quarter of TYPING_EXPIRY_MS keeps the indicator's worst-case
    // staleness close to the expiry itself rather than to the tick interval.
    // Only while someone IS typing: otherwise this was the app's most frequent
    // idle wakeup (0.8/s, forever) for a map that was empty.
    // The typing expiry timer now lives in utils/liveEventStore.ts (runs only
    // while someone is typing). Leaving the realtime hook (sign-out) forgets
    // every live typing/receipt entry so none leaks to the next account.
    useEffect(() => () => resetLiveEvents(), []);

    // ── Continuity — attention wiring ────────────────────────────────────────
    // Mount-once (no [token] dep), same pattern as the OS-resume effect above:
    // this tracks idle/lock state regardless of connection state
    // (sendAttentionNow itself no-ops without an open socket, so there's
    // nothing unsafe about running it before login), and re-subscribing on
    // every token change would just mean redundant listener churn on every
    // reconnect for no benefit.
    //
    // Focus / blur / minimise / hide are NOT wired here any more. They used to
    // clear attention at once, which made the phone buzz whenever the user
    // switched to another app on the same PC — the opposite of what attention
    // is for (see attentionState.ts). The two things that DO end attention
    // immediately, whatever the idle clock says, are the OS session going away
    // (lock / suspend, below) and the app quitting.
    useEffect(() => {
        const electronAPI = (typeof window !== 'undefined' ? window.electronAPI : undefined);

        // Idle-time polling — reuses the SAME threshold useUserStatus uses for
        // auto-away (utils/idleThreshold.ts: the user's Idle timeout), never a
        // second idle notion. A poll that CHANGES the verdict reports it off
        // the 15 s cadence: attention ending the moment the idle timeout is
        // reached (R2) and returning the moment the user touches the PC again
        // (R1) is the whole point, so neither waits for the next heartbeat.
        // The cadence itself (nextIdlePollDelayMs) sleeps until just after the
        // threshold would be crossed while attentive and polls quickly once
        // idle, so both edges are precise to a second or two. A failed read is
        // "unknown", which is not-attentive (fail conservative).
        const poller = createIdlePoller({
            read: electronAPI?.getSystemIdleTime ? () => electronAPI.getSystemIdleTime() : undefined,
            transform: effectiveIdleSeconds,
            isAttentive: currentAttention,
            onVerdictChange: sendAttentionNow,
            onReading: (secs, at) => publishOsIdleReading(secs, at),
            nextDelayMs: secs => nextIdlePollDelayMs(secs, getPushPresenceThresholdSeconds()),
        });
        idlePollerRef.current = poller;
        const removeLocalInput = installLocalInputTracking();
        const pollNow = () => poller.pollNow();

        // Lock / suspend: report not-attentive AT ONCE. The idle clock cannot
        // do this job (it would have to run out first, and a locked session
        // keeps counting while the user types a password). Unlock / resume:
        // the idle reading from before the sleep or lock is meaningless, so
        // drop it and re-read immediately; the poll reports the new verdict.
        const onPowerSignal = (signal: string) => {
            // Shared fact for the status (idle at once) and the notification
            // gate (silent while locked): utils/sessionLock.ts.
            applySessionPowerSignal(signal);
            powerStateRef.current = reduceSessionPowerState(powerStateRef.current, signal);
            if (!isSessionInUse(powerStateRef.current)) {
                sendAttentionNow(false);
            } else {
                poller.invalidate();
                pollNow();
            }
        };
        const unsubPower = electronAPI?.onOsPowerSignal?.(onPowerSignal);
        // Backstop for a missed unlock edge: input in THIS window proves the
        // session is in use (see noteSessionInteraction).
        const onInteraction = (e: Event) => {
            // Real input only: a synthetic event must not clear "locked".
            if (!e.isTrusted) return;
            if (!noteSessionInteraction()) return;
            powerStateRef.current = SESSION_AVAILABLE;
            poller.invalidate();
            pollNow();
        };
        document.addEventListener('pointerdown', onInteraction, true);
        document.addEventListener('keydown', onInteraction, true);
        // Best-effort last heartbeat before the process dies — see main.ts's
        // 'before-quit' handler for why this can lose the race on a forced
        // quit (harmless: falls back to the pre-existing TTL-expiry behavior).
        const unsubQuit = electronAPI?.onBeforeQuit?.(() => sendAttentionNow(false));

        // First read on mount (not after one interval) so a freshly-opened,
        // actively-used app doesn't sit at the conservative "unknown" default
        // before its first heartbeat can ever report true.
        pollNow();

        return () => {
            poller.dispose();
            if (idlePollerRef.current === poller) idlePollerRef.current = null;
            removeLocalInput();
            unsubPower?.();
            unsubQuit?.();
            document.removeEventListener('pointerdown', onInteraction, true);
            document.removeEventListener('keydown', onInteraction, true);
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // PERF: the composer calls this on EVERY keystroke. Sent as-is, that was
    // ~5-10 WS frames a second while typing — each one fanned out by the
    // server to every member of the conversation, each one a state update and
    // full Dashboard re-render on every receiving client, and each one spent
    // from this socket's gateway token bucket (10/s refill), so fast typing
    // could crowd out real events. One `typing:start` per conversation per
    // TYPING_START_MIN_GAP_MS carries the same information: receivers expire an
    // entry TYPING_EXPIRY_MS (5 s) after the last start, and the composer sends
    // `typing:stop` after 3 s idle, so the longest gap a receiver can see while
    // someone is typing is MIN_GAP + 3 s = 4 s. A stop always goes through and
    // re-arms the next start immediately.
    const lastTypingStartRef = useRef<Map<string, number>>(new Map());
    const sendTypingEvent = useCallback((event: 'typing:start' | 'typing:stop', conversation_id: string) => {
        const decision = typingSendDecision(lastTypingStartRef.current, event, conversation_id, Date.now());
        if (!decision) return;
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ event, data: { conversation_id } }));
        } else if (event === 'typing:start') {
            // Not actually sent — don't let the throttle swallow the next one.
            lastTypingStartRef.current.delete(conversation_id);
        }
    }, []);

    /**
     * `selfOnly` — the user has read receipts OFF. The read still has to reach
     * this user's other devices (or the badge on the phone never clears), but
     * nobody else: the gateway relays a `self_only` read to the sender's own
     * devices alone. An older gateway rejects the unknown field and drops the
     * event — what a receipts-off client sent before (nothing).
     */
    const sendReadReceipt = useCallback((conversation_id: string, last_read_message_id: string, opts?: { selfOnly?: boolean }): boolean => {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
            // `idle_ms`: how long ago this PC last had real input, so the server
            // cancels the phone's pending notification only for a read a person
            // plausibly made (<= 2 min). Omitted when unknown (server: not proven).
            wsRef.current.send(JSON.stringify({
                event: 'message:read',
                data: buildMessageReadData(conversation_id, last_read_message_id, opts, serverAcceptsReadIdleMs() ? getInputIdleMs() : undefined),
            }));
            return true;
        }
        // Reported so the bulk "Mark all as read" can roll its optimistic clear
        // back. ChatPane's per-chat effect ignores the result (it re-sends on
        // the next message/attention change, as before).
        return false;
    }, []);

    // In-chat apps say which app sessions are open (`miniapp:watch`, miniapps/runtime/presence.ts). An older server ignores it.
    useEffect(() => {
        registerMiniappWsSender((event, data) => {
            const ws = wsRef.current;
            if (ws?.readyState !== WebSocket.OPEN) return false;
            ws.send(JSON.stringify({ event, data }));
            return true;
        });
        return () => registerMiniappWsSender(null);
    }, []);

    /** `call:media_report` — MY camera / screen-share state in the call I'm
     *  in (see hooks/useCallMediaReporter). Returns whether it went out. An
     *  older server ignores the unknown event. */
    const sendCallMediaReport = useCallback((report: CallMediaReport): boolean => {
        if (wsRef.current?.readyState !== WebSocket.OPEN) return false;
        wsRef.current.send(JSON.stringify({ event: 'call:media_report', data: report }));
        return true;
    }, []);

    const respondToPairing = useCallback((approved: boolean, requesting_device_id: string, sync_key_b64?: string, iv_b64?: string) => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            const eventTarget = approved ? 'device:pairing_approve' : 'device:pairing_deny';
            wsRef.current.send(JSON.stringify({
                event: eventTarget,
                data: {
                    device_id: requesting_device_id,
                    ...(sync_key_b64 && { sync_key_b64 }),
                    ...(iv_b64 && { iv_b64 })
                }
            }));
            setPairingRequest(null);
        }
    }, []);



    return {
        sendTypingEvent,
        // Exposed for the reconnect resync (Dashboard.tsx). typingStore.ts's
        // expiry (TYPING_EXPIRY_MS, pruned on an interval above) is what
        // guarantees a missed typing:stop never sticks forever, but a fresh
        // socket has no way to know whether a still-live entry is still
        // accurate — so reconnect clears eagerly rather than waiting out the
        // expiry.
        clearTypingUsers: () => liveTyping.clearAll(),
        sendReadReceipt,
        sendCallMediaReport,
        // Continuity — self-read sync (see isSelfReadEvent). Dashboard's
        // consumer clears the conversation's unread/mention badge and does
        // not need to explicitly reset this back to null (one-shot value
        // slot, same convention as every other *Event field here).
        selfReadEvents,
        setSelfReadEvents,
        pairingRequest, setPairingRequest,
        approvalRequest, setApprovalRequest, respondToPairing,
        deviceLinkedEvent,
        friendRemovedEvent, friendAcceptedEvent,
        friendRequestEvent,
        statusChangedEvent,
        sendPresenceIdle,
        sendPresenceGame,
        sendPresenceGameDetail,
        callEndedEvent,
        soloKickEvent,
        answeredElsewhereEvent,
        groupMemberAddedEvent,
        groupUpdatedEvent,
        avatarUpdatedEvent,
        cosmeticsUpdatedEvent,
        usernameUpdatedEvent,
        huddleSpawnEvent,
        huddleDestroyEvent,
        huddleRenameEvent,
        huddleParticipantEvent,
        huddleForceMoveEvent,
        guestKeyEvents,
        setGuestKeyEvents,
        guestKeyRequestEvents,
        setGuestKeyRequestEvents,
        huddleForceDisconnectEvent,
        serverRemovedEvent,
        serverMemberJoinedEvents,
        setServerMemberJoinedEvents,
        permissionsChangedEvent,
        channelsChangedEvent,
        serverUpdatedEvent,
        serverMembersChangedEvent,
        channelPinsChangedEvent,
        channelImportEvent,
        importReportedEvent,
        importClaimEvent,
        discordClaimsEvent,
        emojisChangedEvent,
        serverGraceStatusEvent,
        channelKeyEnvelopesReadyEvents,
        setChannelKeyEnvelopesReadyEvents,
        channelReadEvents,
        setChannelReadEvents,
        keyRequestedEvents,
        setKeyRequestedEvents,
        channelKeyRotationEvents,
        setChannelKeyRotationEvents,
        wsConnectCount,
        getWsHealth,
    };
};
