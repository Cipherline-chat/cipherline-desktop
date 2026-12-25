/**
 * What a file really is, read from its first bytes (contract §8.2 step 2, security-review M14).
 *
 * The name and the mime type the picker reports are never trusted: an EXE renamed `.opus` is a program. Programs and
 * archives are recognised first, so a polyglot that also starts like something harmless is still refused when its
 * first bytes say "program". Anything we do not recognise is refused too (allow-list, not deny-list).
 *
 * Pure and synchronous: no DOM, safe to unit-test in Node.
 */

export type AudioFormat = 'wav' | 'aiff' | 'mp3' | 'aac' | 'ogg' | 'flac' | 'webm' | 'mp4';
export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp' | 'avif';

export type Sniffed =
    | { kind: 'audio'; format: AudioFormat; mime: string }
    | { kind: 'image'; format: ImageFormat; mime: string }
    | { kind: 'program'; what: string }
    | { kind: 'unknown' };

/** How many leading bytes `sniff` looks at. */
export const SNIFF_BYTES = 64;

const ascii = (b: Uint8Array, at: number, s: string): boolean => {
    if (b.length < at + s.length) return false;
    for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
    return true;
};
const bytesAt = (b: Uint8Array, at: number, sig: readonly number[]): boolean => {
    if (b.length < at + sig.length) return false;
    for (let i = 0; i < sig.length; i++) if (b[at + i] !== sig[i]) return false;
    return true;
};

/** Signatures of things that run, install or unpack. Checked before anything else. */
const PROGRAMS: ReadonlyArray<{ what: string; test: (b: Uint8Array) => boolean }> = [
    { what: 'Windows program', test: b => ascii(b, 0, 'MZ') },
    { what: 'Linux program', test: b => bytesAt(b, 0, [0x7f, 0x45, 0x4c, 0x46]) },
    { what: 'Mac program', test: b => [[0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe]].some(s => bytesAt(b, 0, s)) },
    { what: 'script', test: b => ascii(b, 0, '#!') },
    { what: 'archive', test: b => bytesAt(b, 0, [0x50, 0x4b, 0x03, 0x04]) || bytesAt(b, 0, [0x50, 0x4b, 0x05, 0x06]) || bytesAt(b, 0, [0x50, 0x4b, 0x07, 0x08]) },
    { what: 'archive', test: b => ascii(b, 0, 'Rar!') || bytesAt(b, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) || bytesAt(b, 0, [0x1f, 0x8b]) || ascii(b, 0, 'xar!') },
    { what: 'installer', test: b => bytesAt(b, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) },
    { what: 'shortcut', test: b => bytesAt(b, 0, [0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00]) },
    { what: 'WebAssembly', test: b => bytesAt(b, 0, [0x00, 0x61, 0x73, 0x6d]) },
    { what: 'Android program', test: b => ascii(b, 0, 'dex\n') },
    { what: 'Java program', test: b => bytesAt(b, 0, [0xca, 0xfe, 0xd0, 0x0d]) },
    { what: 'document', test: b => ascii(b, 0, '%PDF') },
];

const MP4_AUDIO_BRANDS = new Set(['M4A ', 'M4B ', 'M4P ', 'mp41', 'mp42', 'isom', 'iso2', 'iso4', 'iso5', 'iso6', 'dash', 'MSNV', 'F4A ', '3gp4', '3gp5', '3g2a']);

/** Identify a file from its first bytes. Never throws. */
export function sniff(input: ArrayBuffer | Uint8Array): Sniffed {
    const b = input instanceof Uint8Array ? input.subarray(0, SNIFF_BYTES) : new Uint8Array(input, 0, Math.min(SNIFF_BYTES, input.byteLength));
    if (b.length < 4) return { kind: 'unknown' };

    for (const p of PROGRAMS) if (p.test(b)) return { kind: 'program', what: p.what };

    // Images
    if (bytesAt(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: 'image', format: 'png', mime: 'image/png' };
    if (bytesAt(b, 0, [0xff, 0xd8, 0xff])) return { kind: 'image', format: 'jpeg', mime: 'image/jpeg' };
    if (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')) return { kind: 'image', format: 'gif', mime: 'image/gif' };
    if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return { kind: 'image', format: 'webp', mime: 'image/webp' };

    // Audio in RIFF / IFF containers
    if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE')) return { kind: 'audio', format: 'wav', mime: 'audio/wav' };
    if (ascii(b, 0, 'RF64') && ascii(b, 8, 'WAVE')) return { kind: 'audio', format: 'wav', mime: 'audio/wav' };
    if (ascii(b, 0, 'FORM') && (ascii(b, 8, 'AIFF') || ascii(b, 8, 'AIFC'))) return { kind: 'audio', format: 'aiff', mime: 'audio/aiff' };

    if (ascii(b, 0, 'OggS')) return { kind: 'audio', format: 'ogg', mime: 'audio/ogg' };
    if (ascii(b, 0, 'fLaC')) return { kind: 'audio', format: 'flac', mime: 'audio/flac' };
    // EBML: WebM / Matroska. decodeAudioData takes only the audio track out of it.
    if (bytesAt(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'audio', format: 'webm', mime: 'audio/webm' };

    // ISO-BMFF: the brand says audio (m4a and friends) or AVIF.
    if (ascii(b, 4, 'ftyp')) {
        const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
        if (brand === 'avif' || brand === 'avis') return { kind: 'image', format: 'avif', mime: 'image/avif' };
        if (MP4_AUDIO_BRANDS.has(brand)) return { kind: 'audio', format: 'mp4', mime: 'audio/mp4' };
        return { kind: 'unknown' };
    }

    // MP3: an ID3 tag, or an MPEG audio frame header (11 sync bits, a real layer, a real bitrate).
    if (ascii(b, 0, 'ID3')) return { kind: 'audio', format: 'mp3', mime: 'audio/mpeg' };
    if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) {
        const layer = (b[1] >> 1) & 0x03;
        const version = (b[1] >> 3) & 0x03;
        const bitrate = (b[2] >> 4) & 0x0f;
        const rate = (b[2] >> 2) & 0x03;
        if (layer === 0 && (b[1] & 0xf6) === 0xf0) return { kind: 'audio', format: 'aac', mime: 'audio/aac' }; // ADTS
        if (layer !== 0 && version !== 1 && bitrate !== 0x0f && bitrate !== 0 && rate !== 0x03) return { kind: 'audio', format: 'mp3', mime: 'audio/mpeg' };
    }
    return { kind: 'unknown' };
}
