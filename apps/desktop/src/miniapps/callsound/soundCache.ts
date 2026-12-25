/**
 * Decoded sounds, in memory, so a press does not read, decrypt and decode the file again. Least recently used goes first.
 * One cache per call (the publisher owns it): nothing decoded outlives the call.
 */
import { SOUND_CACHE_MAX_BYTES } from './policy';

/** A sound of an app's shelf: `key` names the file (install + file id; a file's audio never changes), `load` opens it. */
export interface SoundSource { key: string; load(): Promise<ArrayBuffer> }

const sizeOf = (b: AudioBuffer): number => (b.length || 0) * (b.numberOfChannels || 1) * 4;

export class DecodedSounds {
    private readonly done = new Map<string, AudioBuffer>(); // insertion order = least recently used first
    private readonly pending = new Map<string, Promise<AudioBuffer>>();
    private bytes = 0;
    private readonly decode: (data: ArrayBuffer) => Promise<AudioBuffer>;
    private readonly maxBytes: number;

    constructor(decode: (data: ArrayBuffer) => Promise<AudioBuffer>, maxBytes = SOUND_CACHE_MAX_BYTES) {
        this.decode = decode;
        this.maxBytes = maxBytes;
    }

    get(sound: SoundSource): Promise<AudioBuffer> {
        const hit = this.done.get(sound.key);
        if (hit) { this.done.delete(sound.key); this.done.set(sound.key, hit); return Promise.resolve(hit); }
        let p = this.pending.get(sound.key);
        if (!p) {
            p = sound.load()
                .then(data => this.decode(data.slice(0))) // decoding detaches its input
                .then(buffer => { this.keep(sound.key, buffer); return buffer; })
                .finally(() => { this.pending.delete(sound.key); });
            this.pending.set(sound.key, p);
        }
        return p;
    }

    /** Decode ahead, one at a time, until the memory is full: what is already here is never pushed out. */
    async prepare(sounds: readonly SoundSource[], stop: () => boolean): Promise<void> {
        for (const s of sounds) {
            if (stop() || this.bytes >= this.maxBytes * 0.9) return;
            if (this.done.has(s.key)) continue;
            await this.get(s).catch(() => undefined); // a press on it will say what is wrong
        }
    }

    has(key: string): boolean { return this.done.has(key); }
    clear(): void { this.done.clear(); this.pending.clear(); this.bytes = 0; }

    private keep(key: string, buffer: AudioBuffer): void {
        const size = sizeOf(buffer);
        if (size > this.maxBytes) return;
        this.done.set(key, buffer);
        this.bytes += size;
        for (const [k, b] of this.done) {
            if (this.bytes <= this.maxBytes) break;
            this.done.delete(k);
            this.bytes -= sizeOf(b);
        }
    }
}
