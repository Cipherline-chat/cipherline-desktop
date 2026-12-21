/**
 * The file-shelf encoder (contract §8.2 steps 2-3, security-review M14). This is the interface P5's upload path calls
 * before it encrypts and uploads; nothing else in the host should touch the parts below.
 *
 *   const out = await encodeForShelf(bytes, { accept: manifest.files.accept, maxBytes, maxAudioSeconds });
 *   // out.bytes is a fresh file; out.class / out.mime / out.seconds go into the sealed file_meta record.
 *
 * Rules it keeps:
 *   - The type comes from the bytes (sniff), never the file name or the picker's mime.
 *   - Programs, scripts, archives and documents are refused, as is anything unrecognised.
 *   - A class the app's manifest does not `accept` is refused.
 *   - What is stored is ALWAYS a fresh encode (Opus/WebM or WebP), never the input bytes, even if the input was
 *     already Opus or WebP: that is what strips hidden payloads, metadata and polyglot tails.
 *   - Re-encoding failing fails the upload.
 */
import { EncodeError } from './errors';
import { sniff, type Sniffed } from './sniff';
import { encodeAudio, opusEncoderAvailable, OPUS_WEBM_MIME } from './audio';
import { encodeImage } from './image';

export { EncodeError } from './errors';
export type { EncodeErrorCode } from './errors';
export { sniff } from './sniff';
export { opusEncoderAvailable } from './audio';

export type ShelfClass = 'audio' | 'image';

export interface ShelfEncodeOptions {
    /** The manifest's `files.accept`. */
    accept: readonly ShelfClass[];
    /** The manifest's `files.max_bytes` (already capped by the plan, §8.4). Applies to the OUTPUT. */
    maxBytes: number;
    /** The manifest's `files.max_audio_seconds`; audio is trimmed to it. Default 10. */
    maxAudioSeconds?: number;
}

export interface ShelfFile {
    class: ShelfClass;
    mime: typeof OPUS_WEBM_MIME | 'image/webp';
    bytes: Uint8Array;
    /** Audio only. */
    seconds?: number;
    /** Image only. */
    width?: number;
    height?: number;
}

export function classify(s: Sniffed, accept: readonly ShelfClass[]): ShelfClass {
    if (s.kind === 'program') throw new EncodeError('program', s.what);
    if (s.kind === 'unknown') throw new EncodeError('unknown_type');
    if (!accept.includes(s.kind)) throw new EncodeError('not_accepted', s.kind);
    return s.kind;
}

export async function encodeForShelf(input: ArrayBuffer, opts: ShelfEncodeOptions): Promise<ShelfFile> {
    const s = sniff(input);
    const cls = classify(s, opts.accept);
    let out: ShelfFile;
    if (cls === 'audio') {
        const a = await encodeAudio(input, { maxSeconds: opts.maxAudioSeconds ?? 10 });
        out = { class: 'audio', mime: a.mime, bytes: a.bytes, seconds: a.seconds };
    } else {
        const img = await encodeImage(input, s.kind === 'image' ? s.mime : 'application/octet-stream');
        out = { class: 'image', mime: img.mime, bytes: img.bytes, width: img.width, height: img.height };
    }
    if (out.bytes.byteLength > opts.maxBytes) throw new EncodeError('output_too_big');
    return out;
}

/** Whether this engine can re-encode audio at all (P5 can grey out "Add sounds" when it cannot). */
export const canEncodeAudio = opusEncoderAvailable;
