import { describe, expect, it } from 'vitest';
import { sniff } from './sniff';
import { classify, EncodeError } from './index';
import { integratedLoudness, planGain, applyGain, samplePeak, PEAK_CEILING, TARGET_LUFS, MAX_BOOST_DB } from './loudness';
import { downmix, trimClip } from './pcm';
import { muxOpusWebm, opusHead, parseWebm } from './webm';

const bytes = (...parts: Array<string | number[]>): Uint8Array => {
    const out: number[] = [];
    for (const p of parts) {
        if (typeof p === 'string') for (const c of p) out.push(c.charCodeAt(0));
        else out.push(...p);
    }
    while (out.length < 32) out.push(0);
    return new Uint8Array(out);
};

describe('sniff: the type comes from the bytes (M14)', () => {
    const table: Array<[string, Uint8Array, string]> = [
        ['Windows EXE (named .opus by the uploader)', bytes('MZ', [0x90, 0, 3]), 'program'],
        ['ELF', bytes([0x7f, 0x45, 0x4c, 0x46]), 'program'],
        ['Mach-O 64', bytes([0xcf, 0xfa, 0xed, 0xfe]), 'program'],
        ['fat Mach-O', bytes([0xca, 0xfe, 0xba, 0xbe]), 'program'],
        ['shell script', bytes('#!/bin/sh\n'), 'program'],
        ['zip', bytes([0x50, 0x4b, 0x03, 0x04]), 'program'],
        ['rar', bytes('Rar!'), 'program'],
        ['7z', bytes([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), 'program'],
        ['gzip', bytes([0x1f, 0x8b, 8]), 'program'],
        ['msi / ole', bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'program'],
        ['lnk', bytes([0x4c, 0, 0, 0, 1, 0x14, 2, 0]), 'program'],
        ['wasm', bytes([0, 0x61, 0x73, 0x6d]), 'program'],
        ['pdf', bytes('%PDF-1.7'), 'program'],
        ['wav', bytes('RIFF', [0, 0, 0, 0], 'WAVE'), 'audio:wav'],
        ['aiff', bytes('FORM', [0, 0, 0, 0], 'AIFF'), 'audio:aiff'],
        ['ogg', bytes('OggS'), 'audio:ogg'],
        ['flac', bytes('fLaC'), 'audio:flac'],
        ['webm', bytes([0x1a, 0x45, 0xdf, 0xa3]), 'audio:webm'],
        ['m4a', bytes([0, 0, 0, 0x20], 'ftypM4A '), 'audio:mp4'],
        ['mp3 with ID3', bytes('ID3', [4, 0]), 'audio:mp3'],
        ['mp3 frame', bytes([0xff, 0xfb, 0x90, 0x64]), 'audio:mp3'],
        ['aac adts', bytes([0xff, 0xf1, 0x50, 0x80]), 'audio:aac'],
        ['png', bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image:png'],
        ['jpeg', bytes([0xff, 0xd8, 0xff, 0xe0]), 'image:jpeg'],
        ['gif', bytes('GIF89a'), 'image:gif'],
        ['webp', bytes('RIFF', [0, 0, 0, 0], 'WEBP'), 'image:webp'],
        ['avif', bytes([0, 0, 0, 0x1c], 'ftypavif'), 'image:avif'],
        ['heic (unsupported brand)', bytes([0, 0, 0, 0x18], 'ftypheic'), 'unknown'],
        ['html', bytes('<!doctype html>'), 'unknown'],
        ['svg', bytes('<svg xmlns='), 'unknown'],
        ['random', bytes([0x12, 0x34, 0x56, 0x78]), 'unknown'],
        ['too short', new Uint8Array([0xff]), 'unknown'],
        ['bad mp3 sync (reserved bitrate)', bytes([0xff, 0xfb, 0xf0, 0x64]), 'unknown'],
    ];
    it.each(table)('%s', (_name, b, want) => {
        const s = sniff(b);
        const got = s.kind === 'audio' || s.kind === 'image' ? `${s.kind}:${s.format}` : s.kind;
        expect(got).toBe(want);
    });

    it('a polyglot that starts as a program is a program even with an audio header later', () => {
        const b = new Uint8Array(64);
        b.set([0x4d, 0x5a], 0);
        b.set([0x4f, 0x67, 0x67, 0x53], 16); // 'OggS' further in
        expect(sniff(b).kind).toBe('program');
    });

    it('reads only the first bytes of a big buffer', () => {
        const big = new Uint8Array(5_000_000);
        big.set([0x4f, 0x67, 0x67, 0x53]);
        expect(sniff(big.buffer)).toMatchObject({ kind: 'audio', format: 'ogg' });
    });
});

describe('classify: accept list and refusals', () => {
    it('refuses a program with the program code', () => {
        expect(() => classify(sniff(bytes('MZ')), ['audio'])).toThrowError(EncodeError);
        try { classify(sniff(bytes('MZ')), ['audio']); } catch (e) { expect((e as EncodeError).code).toBe('program'); }
    });
    it('refuses an image when the app only takes audio', () => {
        try { classify(sniff(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), ['audio']); expect.unreachable(); } catch (e) { expect((e as EncodeError).code).toBe('not_accepted'); }
    });
    it('refuses unknown bytes', () => {
        try { classify(sniff(bytes('hello')), ['audio', 'image']); expect.unreachable(); } catch (e) { expect((e as EncodeError).code).toBe('unknown_type'); }
    });
    it('accepts audio for an audio shelf', () => {
        expect(classify(sniff(bytes('OggS')), ['audio'])).toBe('audio');
    });
});

const SR = 48000;
const sine = (freq: number, amp: number, seconds: number) => {
    const n = Math.round(seconds * SR);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = amp * Math.sin(2 * Math.PI * freq * i / SR);
    return x;
};

describe('loudness (BS.1770-4)', () => {
    it('a 997 Hz sine at -20 dBFS peak reads about -23 LUFS (the reference point)', () => {
        // BS.1770 reference: a 0 dBFS-RMS-ish 1 kHz tone reads -3.01 LUFS per 0 dBFS peak in one channel.
        const l = integratedLoudness(sine(997, Math.pow(10, -20 / 20), 5));
        expect(l).toBeGreaterThan(-23.3);
        expect(l).toBeLessThan(-22.7);
    });
    it('is -Infinity for silence', () => {
        expect(integratedLoudness(new Float32Array(SR))).toBe(-Infinity);
    });
    it('measures clips shorter than one 400 ms block', () => {
        const l = integratedLoudness(sine(997, 0.5, 0.15));
        expect(Number.isFinite(l)).toBe(true);
    });
    it('gates out the silence around a short sound (edge blocks still count a little)', () => {
        const x = new Float32Array(SR * 4);
        x.set(sine(997, 0.1, 1), SR);
        const withPad = integratedLoudness(x);
        const alone = integratedLoudness(sine(997, 0.1, 1));
        expect(Math.abs(withPad - alone)).toBeLessThan(1.5);
    });
});

describe('planGain: too-loud sounds are turned down to -16 LUFS, never clipped (M14, T19)', () => {
    it('a square-ish "earrape" clip at full scale comes down to the target', () => {
        const x = sine(400, 1, 3).map(v => Math.sign(v) * 0.999) as Float32Array;
        const plan = planGain(x);
        expect(plan.lufsIn).toBeGreaterThan(-3);
        applyGain(x, plan.gain);
        expect(integratedLoudness(x)).toBeCloseTo(TARGET_LUFS, 0);
        expect(samplePeak(x)).toBeLessThanOrEqual(PEAK_CEILING + 1e-6);
    });
    it('a quiet clip is raised, but its peak stays under -1 dBFS', () => {
        const x = sine(997, 0.05, 2);
        const plan = planGain(x);
        expect(plan.gain).toBeGreaterThan(1);
        applyGain(x, plan.gain);
        expect(samplePeak(x)).toBeLessThanOrEqual(PEAK_CEILING + 1e-6);
        expect(integratedLoudness(x)).toBeLessThanOrEqual(TARGET_LUFS + 0.1);
    });
    it('never boosts more than MAX_BOOST_DB', () => {
        const plan = planGain(sine(997, 0.0005, 2));
        expect(plan.gainDb).toBeLessThanOrEqual(MAX_BOOST_DB + 1e-9);
    });
    it('a spiky clip is limited by its peak, not pushed to clip', () => {
        const x = sine(997, 0.02, 2);
        x[1000] = 0.99;
        const plan = planGain(x);
        applyGain(x, plan.gain);
        expect(samplePeak(x)).toBeLessThanOrEqual(PEAK_CEILING + 1e-6);
    });
    it('silence gets no gain', () => {
        expect(planGain(new Float32Array(SR)).gain).toBe(1);
    });
});

describe('pcm', () => {
    it('downmix averages channels', () => {
        const m = downmix([new Float32Array([1, 0.5]), new Float32Array([0, 0.5])]);
        expect(Array.from(m)).toEqual([0.5, 0.5]);
    });
    it('trims leading and trailing silence', () => {
        const x = new Float32Array(SR * 3);
        x.set(sine(440, 0.5, 1), SR);
        const r = trimClip(x, SR, 10);
        expect(r.cut).toBe(false);
        expect(r.leadingSeconds).toBeGreaterThan(0.99);
        expect(r.samples.length / SR).toBeLessThan(1.1);
    });
    it('an over-length sound is cut to the cap with a fade (M14)', () => {
        const r = trimClip(sine(440, 0.5, 15), SR, 10);
        expect(r.cut).toBe(true);
        expect(r.samples.length).toBe(10 * SR);
        expect(Math.abs(r.samples[r.samples.length - 1])).toBeLessThan(1e-3);
    });
});

describe('webm writer', () => {
    const packets = Array.from({ length: 2000 }, (_, i) => ({ timestampUs: i * 20_000, data: new Uint8Array([0xfc, i & 0xff, 1, 2]) }));
    it('writes a WebM with one mono A_OPUS track and every packet', () => {
        const file = muxOpusWebm(packets.slice(0, 500), { durationSeconds: 10 });
        const p = parseWebm(file)!;
        expect(p).toMatchObject({ docType: 'webm', codecId: 'A_OPUS', channels: 1, sampleRate: 48000, blocks: 500, otherTopLevel: 0 });
        expect(new TextDecoder().decode(p.codecPrivate!.subarray(0, 8))).toBe('OpusHead');
    });
    it('splits clusters so long files keep int16 block times', () => {
        const file = muxOpusWebm(packets, { durationSeconds: 40 });
        expect(parseWebm(file)!.blocks).toBe(2000);
    });
    it('uses the encoder description when given', () => {
        const head = opusHead(356);
        const p = parseWebm(muxOpusWebm(packets.slice(0, 5), { durationSeconds: 0.1, codecPrivate: head }))!;
        expect(Array.from(p.codecPrivate!)).toEqual(Array.from(head));
    });
    it('the reader notices bytes smuggled after the segment', () => {
        const file = muxOpusWebm(packets.slice(0, 5), { durationSeconds: 0.1 });
        const tail = new Uint8Array(file.length + 4);
        tail.set(file); tail.set([0x50, 0x4b, 3, 4], file.length);
        expect(parseWebm(tail)!.otherTopLevel).toBeGreaterThan(0);
    });
});
