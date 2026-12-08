/**
 * Screen-share AUDIO follows the viewer's watch decision — and nothing else.
 *
 * A screen share is opt-in to view (ScreenShareGate's "Watch"), and the set of
 * shares this client is watching is SidebarConference's `subscribedScreenshares`
 * (also published as `watching_shares` for the viewer count — see
 * utils/stopWatchingScreenshare.ts). The share's audio has to obey that same
 * set, per sharer:
 *
 *   - RECEIVE it (LiveKit subscription) only while watching. The room joins
 *     with LiveKit's default `autoSubscribe: true`, so every ScreenShareAudio
 *     publication arrives subscribed for EVERY participant the moment it is
 *     published. The only thing that undid that used to be a render-timed
 *     effect inside ScreenShareGate — which does nothing while the gate is not
 *     mounted (share hidden, panel not showing, share on the focus stage) and
 *     misses a publication that lands after the gate's last render (toggle
 *     audio on mid-share, a republish, a reconnect).
 *   - PLAY it only while watching. Playback used to be keyed on "a screen-share
 *     VideoTile is mounted" (`screenShareSubscribed: isScreenShare`), and a
 *     share VideoTile can be mounted for a share nobody chose to watch: the
 *     focused-stream banner renders whatever `focusedStream` says, and its
 *     auto-advance (utils/pickNextFocus.ts) picks remote shares purely on
 *     "has a live track" — which autoSubscribe makes true for every share.
 *     When the stream you had focused ended, the stage jumped to a share you
 *     never opened and played its audio.
 *
 * So the subscription is reconciled here from the watch set alone (one owner,
 * event-driven, not render-timed), and the playback decision is a separate,
 * explicit predicate the tiles ask. Mic audio is never touched.
 *
 * Pure — structural types only — so the decisions are testable without LiveKit.
 */
import { Track } from 'livekit-client';
import { shareAudioOwnerIdentity } from './shareAudioHelper';

/** Structural slice of a LiveKit RemoteTrackPublication. */
export interface ShareAudioPublicationLike {
    /**
     * LiveKit's own "does the client want this track" flag
     * (`RemoteTrackPublication.isDesired` — `subscribed !== false`, so it is
     * true for an autoSubscribed publication nobody has touched yet). Compared
     * against instead of `isSubscribed`, which stays false until the SFU has
     * actually delivered the track: keying on it would re-send the same
     * request on every pass while one is in flight.
     */
    readonly isDesired: boolean;
    setSubscribed(subscribed: boolean): void;
}

/** Structural slice of a LiveKit RemoteParticipant. */
export interface ShareAudioParticipantLike {
    identity: string;
    // `unknown`: LiveKit types the result as the base TrackPublication, which
    // has neither isDesired nor setSubscribed — narrowed below.
    getTrackPublication(source: Track.Source): unknown;
    /**
     * Every publication, so a share-audio track a client published under the
     * WRONG source (see {@link isShareAudioPublication}) is found too. Optional:
     * the by-source lookup alone still covers every client that follows the
     * contract.
     */
    readonly trackPublications?: ReadonlyMap<string, unknown>;
}

/**
 * Name a share-audio track carries when its publisher did not (or could not)
 * tag it with Track.Source.ScreenShareAudio: desktop publishes 'screen-audio',
 * LiveKit's own default is 'screen_share_audio'.
 */
const SHARE_AUDIO_NAME = /^screen[-_ ]?(share[-_ ]?)?audio$/i;

/**
 * Whether a publication is a screen share's audio. By SOURCE first (the
 * contract); additionally an audio track with an UNKNOWN source whose name says
 * it is share audio. Desktop never plays such a track (its playback chains key
 * on Microphone / ScreenShareAudio), but it would still be received, so it is
 * held to the same watch rule instead of arriving for everyone. A track under
 * Microphone is never matched here: it is the voice.
 */
export function isShareAudioPublication(pub: unknown): boolean {
    if (!pub || typeof pub !== 'object') return false;
    const p = pub as { source?: Track.Source; kind?: unknown; name?: unknown };
    if (p.source === Track.Source.ScreenShareAudio) return true;
    return p.source === Track.Source.Unknown
        && (p.kind === undefined || p.kind === Track.Kind.Audio)
        && typeof p.name === 'string' && SHARE_AUDIO_NAME.test(p.name);
}

/**
 * Whether this client wants `identity`'s share audio at all: only a REMOTE
 * sharer this client is watching. Your own share is never received back (and
 * is never in the watch set — the local participant is not in the remote
 * roster the set is built from — but this is the rule, not the accident).
 */
export function wantsShareAudio(
    identity: string,
    watched: ReadonlySet<string>,
    localIdentity?: string,
): boolean {
    // A phone's share-audio helper connection (`<userId>~share-audio`) carries its sharer's share audio:
    // it follows the SHARER's watch decision (and the sharer being yourself).
    const owner = shareAudioOwnerIdentity(identity) ?? identity;
    return owner !== localIdentity && identity !== localIdentity && watched.has(owner);
}

/**
 * Whether a tile should PLAY share audio for the participant it shows.
 *
 * `useParticipantAudio`'s screen-share chain runs only when this is true. A
 * share tile existing is not enough — it has to be a remote share this client
 * is watching. Camera tiles and your own share never play share audio.
 */
export function shouldPlayShareAudio(opts: {
    isLocal: boolean;
    isScreenShareTile: boolean;
    watched: boolean;
}): boolean {
    return !opts.isLocal && opts.isScreenShareTile && opts.watched;
}

export interface ShareAudioReconcileResult {
    /** Identities whose share audio was just requested. */
    subscribed: string[];
    /** Identities whose share audio was just released. */
    unsubscribed: string[];
}

function asPublication(v: unknown): ShareAudioPublicationLike | null {
    if (!v || typeof v !== 'object') return null;
    const pub = v as Partial<ShareAudioPublicationLike>;
    if (typeof pub.setSubscribed !== 'function' || typeof pub.isDesired !== 'boolean') return null;
    return pub as ShareAudioPublicationLike;
}

/**
 * Make every remote participant's ScreenShareAudio subscription match the
 * watch set: subscribed iff watched. Idempotent — a publication already in the
 * wanted state is left alone, so running this on every relevant room event
 * sends nothing in steady state. Never touches any other source (the share's
 * VIDEO subscription is still driven by the Watch / stop-watching paths; the
 * microphone is never gated).
 */
export function reconcileShareAudioSubscriptions(
    participants: Iterable<ShareAudioParticipantLike>,
    watched: ReadonlySet<string>,
    localIdentity?: string,
    /** E2EE gate: a share-audio publication this rejects is never received, watched or not (utils/remoteTrackTrust.ts). */
    isTrusted?: (identity: string, pub: unknown) => boolean,
): ShareAudioReconcileResult {
    const result: ShareAudioReconcileResult = { subscribed: [], unsubscribed: [] };
    for (const p of participants) {
        if (p.identity === localIdentity) continue;
        const candidates = new Set<unknown>([p.getTrackPublication(Track.Source.ScreenShareAudio)]);
        for (const other of p.trackPublications?.values() ?? []) {
            if (isShareAudioPublication(other)) candidates.add(other);
        }
        const wantAny = wantsShareAudio(p.identity, watched, localIdentity);
        for (const c of candidates) {
            const pub = asPublication(c);
            const want = wantAny && (!isTrusted || !pub || isTrusted(p.identity, c));
            if (!pub || pub.isDesired === want) continue;
            try {
                pub.setSubscribed(want);
                (want ? result.subscribed : result.unsubscribed).push(p.identity);
            } catch (e) {
                console.warn('[ScreenShareAudio] subscription update failed', p.identity, e);
            }
        }
    }
    return result;
}

/**
 * Room events after which a ScreenShareAudio publication can be in the wrong
 * subscription state and must be reconciled. Kept as data so the wiring test
 * can pin it.
 *
 *  - TrackPublished: a share (or "toggle audio on") lands; autoSubscribe has
 *    already asked the SFU for it.
 *  - TrackSubscribed: the track arrived — also how a FULL reconnect shows up,
 *    which rebuilds publications with autoSubscribe's `isDesired: true`.
 *  - ParticipantConnected: someone joins already sharing.
 *  - Reconnected: belt and braces after a resume.
 */
export const SHARE_AUDIO_RECONCILE_EVENTS = [
    'trackPublished',
    'trackSubscribed',
    'participantConnected',
    'reconnected',
] as const;

/** Structural slice of a LiveKit Room — just what the reconciler touches. */
export interface ShareAudioRoomLike {
    remoteParticipants: ReadonlyMap<string, ShareAudioParticipantLike>;
    localParticipant?: { identity: string } | null;
    on(event: string, fn: () => void): unknown;
    off(event: string, fn: () => void): unknown;
}

/**
 * Reconcile now, and again after every {@link SHARE_AUDIO_RECONCILE_EVENTS}
 * event, against whatever `getWatched()` returns at that moment. Returns the
 * disposer. The handler ignores the event's arguments: a full pass is a
 * handful of map lookups and is idempotent, so there is nothing to gain from
 * special-casing which publication fired.
 */
export function attachShareAudioReconciler(
    room: ShareAudioRoomLike,
    getWatched: () => ReadonlySet<string>,
    isTrusted?: (identity: string, pub: unknown) => boolean,
): () => void {
    const run = () => {
        reconcileShareAudioSubscriptions(room.remoteParticipants.values(), getWatched(), room.localParticipant?.identity, isTrusted);
    };
    for (const ev of SHARE_AUDIO_RECONCILE_EVENTS) room.on(ev, run);
    run();
    return () => {
        for (const ev of SHARE_AUDIO_RECONCILE_EVENTS) room.off(ev, run);
    };
}
