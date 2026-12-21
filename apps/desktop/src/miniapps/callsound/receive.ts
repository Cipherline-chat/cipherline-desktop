/**
 * Other people's soundboard sounds, played for me at MY soundboard volume (contract §9.3).
 *
 * The normal playback chains (hooks/useParticipantAudio) only play Microphone and ScreenShareAudio, so a
 * `miniapp_sound` track would arrive and never be heard; this is its player. Per remote publication:
 *   - gain 0 (soundboard off, me deafened, or that person muted to 0) → setSubscribed(false): not even received;
 *   - otherwise subscribed, attached to an <audio> element on the chosen speaker, volume = the gain.
 * A phone sends its sounds from a second, hidden connection (`<userId>~share-audio`): they are its OWNER's sounds, at the owner's volume.
 * A track that is not labelled encrypted is never played, like a microphone (utils/remoteTrackTrust.ts).
 * The speaker's voice is untouched: turning the soundboard off never changes their mic chain.
 */
import { RoomEvent, Track, type RemoteParticipant, type RemoteTrackPublication, type Room } from 'livekit-client';
import secureLocalStore from '../../utils/secureLocalStore';
import { applyOutputDevice, unregisterOutputDeviceTarget } from '../../utils/audioOutput';
import { shareAudioOwnerIdentity } from '../../utils/shareAudioHelper';
import { isRemoteMediaLabelledEncrypted } from '../../utils/remoteTrackTrust';
import { isMiniappSoundPublication, listenerGain } from './policy';
import { getSoundboardVolume, subscribeSoundboardVolume } from './soundboardVolume';

/** The per-person volume VideoTile keeps (`cipherline_vol_mic_<identity>`, 0-2). */
function personVolume(identity: string): number {
    try {
        const raw = secureLocalStore.getItem(`cipherline_vol_mic_${identity}`);
        if (raw === null) return 1;
        const v = parseFloat(raw);
        return Number.isFinite(v) ? v : 1;
    } catch { return 1; }
}

interface Entry { pub: RemoteTrackPublication; identity: string; el: HTMLAudioElement | null }

export class MiniappSoundReceiver {
    private readonly entries = new Map<string, Entry>(); // key: participant identity + track sid
    private deafened = false;
    private readonly offs: Array<() => void> = [];

    private readonly room: Room;

    constructor(room: Room) {
        this.room = room;
        const sync = () => this.syncAll();
        const evs = [RoomEvent.TrackPublished, RoomEvent.TrackUnpublished, RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed,
            RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.Reconnected] as const;
        for (const ev of evs) { room.on(ev, sync); this.offs.push(() => { room.off(ev, sync); }); }
        this.offs.push(subscribeSoundboardVolume(sync));
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && typeof window.removeEventListener === 'function') {
            window.addEventListener('cipherline-volume-change', sync);
            this.offs.push(() => window.removeEventListener('cipherline-volume-change', sync));
        }
        this.syncAll();
    }

    setDeafened(d: boolean): void {
        if (d === this.deafened) return;
        this.deafened = d;
        this.syncAll();
    }

    /** Current gain for one person's soundboard (tests, and the strip if it ever shows it). */
    gainFor(identity: string): number {
        return listenerGain({ soundboardVolume: getSoundboardVolume(), personVolume: personVolume(identity), deafened: this.deafened });
    }

    dispose(): void {
        for (const off of this.offs.splice(0)) off();
        for (const e of this.entries.values()) this.detach(e);
        this.entries.clear();
    }

    private syncAll(): void {
        const seen = new Set<string>();
        for (const p of this.room.remoteParticipants.values()) {
            for (const pub of p.trackPublications.values()) {
                if (!isMiniappSoundPublication(pub as RemoteTrackPublication)) continue;
                const key = `${p.identity}|${pub.trackSid}`;
                seen.add(key);
                this.syncOne(key, p, pub as RemoteTrackPublication);
            }
        }
        for (const [key, e] of this.entries) if (!seen.has(key)) { this.detach(e); this.entries.delete(key); }
    }

    private syncOne(key: string, p: RemoteParticipant, pub: RemoteTrackPublication): void {
        let e = this.entries.get(key);
        if (!e) { e = { pub, identity: p.identity, el: null }; this.entries.set(key, e); }
        e.pub = pub;
        const owner = shareAudioOwnerIdentity(p.identity) ?? p.identity;
        const mine = owner === this.room.localParticipant?.identity; // my own phone connection: I already heard it
        const gain = mine || !isRemoteMediaLabelledEncrypted(this.room, pub) ? 0 : this.gainFor(owner);
        if (gain <= 0) {
            this.detach(e);
            if (pub.isDesired) pub.setSubscribed(false);
            return;
        }
        if (!pub.isDesired) pub.setSubscribed(true);
        const track = pub.track;
        if (!track || track.kind !== Track.Kind.Audio) return; // arrives with TrackSubscribed → syncAll again
        if (!e.el) {
            const el = track.attach() as HTMLAudioElement;
            el.autoplay = true;
            applyOutputDevice(el);
            e.el = el;
        }
        e.el.volume = gain;
    }

    private detach(e: Entry): void {
        if (!e.el) return;
        try { e.pub.track?.detach(e.el); } catch { /* track already gone */ }
        unregisterOutputDeviceTarget(e.el);
        e.el.srcObject = null;
        e.el.remove();
        e.el = null;
    }
}
