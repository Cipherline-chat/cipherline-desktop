/**
 * In-chat apps ("miniapps"), renderer side: the names the host UI and the bridge router use, taken from the shared
 * contract (`Miniapps` in `@cipherline/shared`, packages/shared/miniapps; docs/plans/apps/contract.md). Only the
 * renderer-local pieces live here: the feature header, the limits in the shape the host code reads, and the chat card.
 */
import { Miniapps } from '@cipherline/shared';

export type Layout = Miniapps.Layout;
export type Capability = Miniapps.Capability;
export type ActionDecl = Miniapps.ActionDecl;
export type SettingDecl = Miniapps.SettingDecl;
export type FileShelfDecl = Miniapps.FileShelfDecl;
export type MiniappManifest = Miniapps.MiniappManifest;
export type AppUserId = Miniapps.AppUserId;
export type MiniappErrorCode = Miniapps.MiniappErrorCode;
export type BridgeReq = Miniapps.Req;
export type BridgeRes = Miniapps.Res;
export type Platform = 'desktop' | 'phone';

export const CAPABILITIES = Miniapps.CAPABILITIES;
export const APP_ID_RE = Miniapps.APP_ID_RE;
export const BUILTIN_APP_IDS = Miniapps.FIRST_PARTY_APP_IDS;
export const MiniappError = Miniapps.MiniappError;
export type MiniappError = Miniapps.MiniappError;

/** contract §11.3: the header that makes the API include `kind='app'` channels. */
export const MINIAPPS_FEATURE_HEADER = 'X-CL-Features';
export const MINIAPPS_FEATURE_VALUE = 'miniapps1';

export interface SessionInfo {
    id: string;
    mode: 'shared' | 'private';
    title?: string;
    players: AppUserId[];
    spectators: boolean;
    created_by: AppUserId;
}

/** contract §6.3. */
export interface AppContext {
    app: { id: string; version: string; release_id: string };
    install_id: string;
    session: SessionInfo;
    /** `can_manage` and `surface` go only to apps whose manifest has `settings_page` (contract §5.5). */
    me: { id: AppUserId; actions: string[]; can_manage?: boolean };
    surface?: 'settings';
    platform: 'desktop';
    layout: Layout;
    locale: string;
    theme: { mode: 'dark' | 'light'; tokens: Record<string, string> };
    limits: { event_bytes: number; snapshot_bytes: number; file_bytes: number };
    features: string[];
}

/** contract §6.4. */
export type HostEventName =
    | 'state.event' | 'state.reset' | 'members.changed' | 'actions.changed' | 'settings.changed' | 'session.changed'
    | 'files.changed' | 'call.changed' | 'media.state' | 'web.state' | 'web.sites' | 'visibility' | 'theme.changed' | 'fullscreen.changed'
    | 'topic.event' | 'topic.changed' | 'topic.redacted' | 'topic.removed' | 'inbox.changed'
    | 'host.closing' | 'open'
    | 'verify.changed';

/** contract §4.4, §7.5, §9: the limits the renderer host enforces, read from the shared table. */
const M = Miniapps.MiniappLimits;
export const LIMITS = {
    bridgeMessageBytes: M.BRIDGE_MESSAGE_BYTES,
    bridgeRatePerSec: M.BRIDGE_REQUESTS_PER_SECOND,
    bridgeBurst: M.BRIDGE_REQUEST_BURST,
    eventRatePerSec: M.EVENTS_PER_SECOND,
    eventBurst: M.EVENT_BURST,
    eventPlainBytes: M.EVENT_PLAINTEXT_BYTES,
    snapshotBytes: M.SNAPSHOT_BYTES,
    concurrentFrames: M.CONCURRENT_FRAMES,
    hiddenUnloadMs: M.HIDDEN_UNLOAD_SECONDS * 1000,
    handshakeMs: M.HELLO_TIMEOUT_MS,
    fullscreenActivationMs: M.FULLSCREEN_ACTIVATION_WINDOW_MS,
    cardActivationMs: M.CARD_ACTIVATION_WINDOW_MS,
    cardIntervalMs: M.CARD_MIN_INTERVAL_MS,
    cardPayloadBytes: M.CARD_PAYLOAD_BYTES,
    prefsBytes: M.PREFS_BYTES,
    cacheDefaultBytes: M.CACHE_DEFAULT_BYTES,
    cacheMinBytes: M.CACHE_MIN_BYTES,
    cacheMaxBytes: M.CACHE_MAX_BYTES,
    /** §7.4: how many events a saved state must cover. `Late`: by someone who does not manage the app, or whose view lacks entries. */
    snapshotEvents: 200,
    snapshotEventsLate: 2000,
    snapshotBytesLate: 10 * 1024 * 1024,
} as const;

/** Bridge majors this host speaks (sent in `hello`). */
export const BRIDGE_MAJORS = [Miniapps.MINIAPP_BRIDGE_VERSION] as const;

/** contract §9.5: the chat content an app card travels as. */
export interface MiniappCardContent {
    type: 'miniapp_card';
    install_id: string;
    app_id: string;
    session_id?: string;
    title: string;
    body: string;
    image?: string;
    /** `payload` is the app's JSON payload (≤ 1 KB), carried as its JSON text. */
    button: { label: string; payload: string };
}
