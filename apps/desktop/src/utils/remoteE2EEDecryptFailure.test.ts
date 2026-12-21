import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { Encryption_Type, Track, RoomEvent } from 'livekit-client';
import {
    watchRemoteE2EE,
    DECRYPT_FAIL_THRESHOLD,
    DECRYPT_FAIL_CLEAR_MS,
    unencryptedDisplayNames,
    type WatchableRoom,
    type WatchableParticipant,
    type RemoteEncryptionSnapshot,
} from './remoteE2EEWatch';
import { isRemoteTrackTrusted, decryptFailingIdentities } from './remoteTrackTrust';
import { reconcileShareAudioSubscriptions } from './screenShareAudioWatch';

const GCM = Encryption_Type.GCM;
const NONE = Encryption_Type.NONE;
const HELPER = 'u1~share-audio';

const pub = (sid: string, encryption: number, source: string = 'microphone') => ({ trackSid: sid, source, trackInfo: { encryption } });
const peer = (identity: string, pubs: ReturnType<typeof pub>[]): WatchableParticipant => ({
    identity,
    trackPublications: new Map(pubs.map(p => [p.trackSid, p])),
});

function fakeRoom(participants: WatchableParticipant[], opts: { encryption?: boolean } = {}) {
    const listeners = new Map<string, Set<(...a: unknown[]) => void>>();
    const kpListeners = new Map<string, Set<() => void>>();
    const keyProvider = {
        on(e: string, l: () => void) { (kpListeners.get(e) ?? kpListeners.set(e, new Set()).get(e)!).add(l); },
        off(e: string, l: () => void) { kpListeners.get(e)?.delete(l); },
    };
    const room = {
        remoteParticipants: new Map(participants.map(p => [p.identity, p])),
        options: opts.encryption === false ? {} : { encryption: { keyProvider } },
        on(e: string, l: (...a: unknown[]) => void) { (listeners.get(e) ?? listeners.set(e, new Set()).get(e)!).add(l); return room; },
        off(e: string, l: (...a: unknown[]) => void) { listeners.get(e)?.delete(l); return room; },
        emit(e: string, ...a: unknown[]) { for (const l of [...(listeners.get(e) ?? [])]) l(...a); },
        setKey() { for (const l of [...(kpListeners.get('setKey') ?? [])]) l(); },
    };
    return room as typeof room & WatchableRoom;
}

/** What the E2EE worker's postMessage leaves us with: a plain Error, message-prefixed, no `.reason`. */
const keyErr = (kind: 'InvalidKey' | 'MissingKey' = 'InvalidKey') => new Error(`${kind}: Decryption failed: boom`);

const failN = (room: ReturnType<typeof fakeRoom>, who: WatchableParticipant, n: number, kind?: 'InvalidKey' | 'MissingKey') => {
    for (let i = 0; i < n; i++) { room.emit(RoomEvent.EncryptionError, keyErr(kind), who); vi.advanceTimersByTime(1000); }
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-05T00:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('labelled GCM but failing to decrypt -> unencrypted', () => {
    it('flags a publisher whose track says GCM once decrypt failures reach the threshold', () => {
        const liar = peer('liar', [pub('t1', GCM)]);
        const room = fakeRoom([liar, peer('ok', [pub('t2', GCM)])]);
        const seen: RemoteEncryptionSnapshot[] = [];
        watchRemoteE2EE(room, s => seen.push(s));
        expect(seen[0].anyUnencrypted).toBe(false); // the label alone says fine

        failN(room, liar, DECRYPT_FAIL_THRESHOLD);

        // Decrypt failure is NOT plaintext: it is named "undecryptable", never "unencrypted" (owner 2026-12-12).
        expect(seen[seen.length - 1]).toEqual({ unencryptedIdentities: [], anyUnencrypted: false, undecryptableIdentities: ['liar'], anyUndecryptable: true });
        expect(decryptFailingIdentities(room).has('liar')).toBe(true);
    });

    it('MissingKey counts the same as InvalidKey', () => {
        const liar = peer('liar', [pub('t1', GCM)]);
        const room = fakeRoom([liar]);
        const seen: RemoteEncryptionSnapshot[] = [];
        watchRemoteE2EE(room, s => seen.push(s));
        failN(room, liar, DECRYPT_FAIL_THRESHOLD, 'MissingKey');
        expect(seen[seen.length - 1].undecryptableIdentities).toEqual(['liar']);
    });
});

describe('normal call and key rotation do not false-alarm', () => {
    it('a clean encrypted call stays quiet', () => {
        const room = fakeRoom([peer('a', [pub('t1', GCM)]), peer('b', [pub('t2', GCM)])]);
        const onChange = vi.fn();
        watchRemoteE2EE(room, onChange);
        vi.advanceTimersByTime(10 * 60_000);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange.mock.calls[0][0].anyUnencrypted).toBe(false);
    });

    it('a rotation blip (1-2 errors, then the new key lands) never reaches the threshold', () => {
        const a = peer('a', [pub('t1', GCM)]);
        const room = fakeRoom([a]);
        const onChange = vi.fn();
        watchRemoteE2EE(room, onChange);
        failN(room, a, DECRYPT_FAIL_THRESHOLD - 1);
        room.setKey(); // the rotated key arrives
        failN(room, a, DECRYPT_FAIL_THRESHOLD - 1); // a second short blip after it
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(decryptFailingIdentities(room).size).toBe(0);
    });

    it('a flagged peer clears the moment a new key lands', () => {
        const a = peer('a', [pub('t1', GCM)]);
        const room = fakeRoom([a]);
        const seen: RemoteEncryptionSnapshot[] = [];
        watchRemoteE2EE(room, s => seen.push(s));
        failN(room, a, DECRYPT_FAIL_THRESHOLD);
        expect(seen[seen.length - 1].anyUndecryptable).toBe(true);
        room.setKey();
        expect(seen[seen.length - 1].anyUndecryptable).toBe(false);
    });

    it('evidence ages out when the errors stop', () => {
        const a = peer('a', [pub('t1', GCM)]);
        const room = fakeRoom([a]);
        const seen: RemoteEncryptionSnapshot[] = [];
        watchRemoteE2EE(room, s => seen.push(s));
        failN(room, a, DECRYPT_FAIL_THRESHOLD);
        expect(seen[seen.length - 1].anyUndecryptable).toBe(true);
        vi.advanceTimersByTime(DECRYPT_FAIL_CLEAR_MS + 100);
        expect(seen[seen.length - 1].anyUndecryptable).toBe(false);
    });

    it('ignores non-key errors, unattributed errors, and our own', () => {
        const a = peer('a', [pub('t1', GCM)]);
        const room = fakeRoom([a]);
        const onChange = vi.fn();
        watchRemoteE2EE(room, onChange);
        for (let i = 0; i < 10; i++) {
            room.emit(RoomEvent.EncryptionError, new Error('InternalError: worker hiccup'), a);
            room.emit(RoomEvent.EncryptionError, keyErr(), undefined);
            room.emit(RoomEvent.EncryptionError, keyErr(), { identity: 'me', isLocal: true });
        }
        expect(onChange).toHaveBeenCalledTimes(1);
    });

    it('dispose clears the shared failing set and listeners', () => {
        const a = peer('a', [pub('t1', GCM)]);
        const room = fakeRoom([a]);
        const dispose = watchRemoteE2EE(room, () => {});
        failN(room, a, DECRYPT_FAIL_THRESHOLD);
        dispose();
        expect(decryptFailingIdentities(room).size).toBe(0);
    });
});

describe('plaintext share-audio helper: named and not played', () => {
    const owner = { identity: 'u1', name: 'Sam' };

    it('is reported by the watch (label NONE) and named after the sharer', () => {
        const room = fakeRoom([peer('u1', [pub('t1', GCM, 'screen_share')]), peer(HELPER, [pub('t2', NONE, 'screen_share_audio')])]);
        const seen: RemoteEncryptionSnapshot[] = [];
        watchRemoteE2EE(room, s => seen.push(s));
        expect(seen[0].unencryptedIdentities).toEqual([HELPER]);
        expect(unencryptedDisplayNames(seen[0].unencryptedIdentities, [owner])).toEqual(["Sam's shared audio"]);
    });

    it('a decrypt-failing helper is named too', () => {
        const helper = peer(HELPER, [pub('t2', GCM, 'screen_share_audio')]);
        const room = fakeRoom([peer('u1', [pub('t1', GCM, 'screen_share')]), helper]);
        const seen: RemoteEncryptionSnapshot[] = [];
        watchRemoteE2EE(room, s => seen.push(s));
        failN(room, helper, DECRYPT_FAIL_THRESHOLD);
        expect(unencryptedDisplayNames(seen[seen.length - 1].undecryptableIdentities, [owner])).toEqual(["Sam's shared audio"]);
    });

    it('names a real participant by display name and drops an identity that has left', () => {
        expect(unencryptedDisplayNames(['u1', 'gone'], [owner])).toEqual(['Sam']);
        expect(unencryptedDisplayNames(['u1'], [{ identity: 'u1', name: '' }])).toEqual(['Unknown']);
    });

    it('is not trusted for playback in an E2EE room, whatever the watcher has seen', () => {
        const room = fakeRoom([]);
        expect(isRemoteTrackTrusted(room, HELPER, pub('t2', NONE, 'screen_share_audio'))).toBe(false);
        expect(isRemoteTrackTrusted(room, HELPER, undefined)).toBe(false);
        expect(isRemoteTrackTrusted(room, HELPER, { trackInfo: {} })).toBe(false);
    });

    it('a GCM-labelled but decrypt-failing publisher is not trusted either', () => {
        const helper = peer(HELPER, [pub('t2', GCM, 'screen_share_audio')]);
        const room = fakeRoom([helper]);
        watchRemoteE2EE(room, () => {});
        expect(isRemoteTrackTrusted(room, HELPER, pub('t2', GCM, 'screen_share_audio'))).toBe(true);
        failN(room, helper, DECRYPT_FAIL_THRESHOLD);
        expect(isRemoteTrackTrusted(room, HELPER, pub('t2', GCM, 'screen_share_audio'))).toBe(false);
    });

    it('a GCM track in a healthy E2EE room is trusted; a non-E2EE room enforces nothing', () => {
        expect(isRemoteTrackTrusted(fakeRoom([]), 'u1', pub('t', GCM, 'screen_share'))).toBe(true);
        expect(isRemoteTrackTrusted(fakeRoom([], { encryption: false }), HELPER, pub('t', NONE))).toBe(true);
    });

    it('the reconciler never subscribes an untrusted share-audio track, even for a watched sharer', () => {
        const setSubscribed = vi.fn();
        const helperPub = { source: Track.Source.ScreenShareAudio, isDesired: false, setSubscribed, trackInfo: { encryption: NONE } };
        const room = fakeRoom([]);
        const p = { identity: HELPER, getTrackPublication: (s: Track.Source) => (s === Track.Source.ScreenShareAudio ? helperPub : undefined) };
        const trust = (id: string, pb: unknown) => isRemoteTrackTrusted(room, id, pb as never);
        reconcileShareAudioSubscriptions([p], new Set(['u1']), 'me', trust);
        expect(setSubscribed).not.toHaveBeenCalled();
        // positive control: without the gate it would have subscribed
        reconcileShareAudioSubscriptions([p], new Set(['u1']), 'me');
        expect(setSubscribed).toHaveBeenCalledWith(true);
    });

    it('an already-received untrusted track is actively unsubscribed', () => {
        const setSubscribed = vi.fn();
        const helperPub = { source: Track.Source.ScreenShareAudio, isDesired: true, setSubscribed };
        const room = fakeRoom([]);
        const p = { identity: HELPER, getTrackPublication: () => helperPub };
        reconcileShareAudioSubscriptions([p], new Set(['u1']), 'me', (id, pb) => isRemoteTrackTrusted(room, id, pb as never));
        expect(setSubscribed).toHaveBeenCalledWith(false);
    });
});

describe('wiring (source pins)', () => {
    const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
    it('playback and video attach go through the trust gate', () => {
        expect(src('../hooks/useParticipantAudio.ts')).toContain('isRemoteTrackTrusted(ssRoom, ssSource.identity, ssPub)');
        expect(src('../components/call/VideoTile.tsx')).toContain('isRemoteTrackTrusted(trustRoom, p.identity, p.getTrackPublication(source))');
        expect(src('../hooks/useScreenShareAudioSubscriptions.ts')).toContain('isRemoteTrackTrusted(room, identity');
    });
    it('the sidebar names helpers via unencryptedDisplayNames', () => {
        expect(src('../components/SidebarConference.tsx')).toContain('unencryptedDisplayNames(unencryptedIdentities ?? [], participants)');
    });
});

describe('never accept unencrypted media (owner 2026-12-12)', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e2eeRoom: any = { options: { encryption: {} } };
    it('mic/camera not labelled GCM is not playable in an E2EE room; GCM and keyless rooms are unaffected', async () => {
        const { isRemoteMediaLabelledEncrypted } = await import('./remoteTrackTrust');
        expect(isRemoteMediaLabelledEncrypted(e2eeRoom, { trackInfo: { encryption: GCM } })).toBe(true);
        expect(isRemoteMediaLabelledEncrypted(e2eeRoom, { trackInfo: { encryption: NONE } })).toBe(false);
        expect(isRemoteMediaLabelledEncrypted(e2eeRoom, { trackInfo: {} })).toBe(false);
        expect(isRemoteMediaLabelledEncrypted({}, { trackInfo: { encryption: NONE } })).toBe(true);
    });
    it('the mic and camera playback paths call the gate', () => {
        const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
        expect(src('../hooks/useParticipantAudio.ts')).toContain('isRemoteMediaLabelledEncrypted(micRoom, micPub)');
        expect(src('../components/call/VideoTile.tsx')).toContain('isRemoteMediaLabelledEncrypted(trustRoom');
    });
});
