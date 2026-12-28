import { describe, it, expect, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    shareStartKbps, shareMinKbps, rearmShareFloor, withVideoStartBitrate, availableOutgoingBps, installShareStartBitrate,
    readUplinkHintKbps, nextUplinkHint, recordUplinkSample, __resetUplinkHintThrottleForTests, UPLINK_HINT_KEY, UPLINK_HINT_TTL_MS,
    SHARE_START_CAP_KBPS, type PublisherTransportLike, type StartBitrateParticipant,
} from './shareStartBitrate';

const events: [string, Record<string, unknown>][] = [];
vi.mock('./callEventLog', () => ({ logCallEvent: (e: string, d: Record<string, unknown>) => { events.push([e, d]); } }));

// Trimmed from a real LiveKit v1.9.12 publisher answer (harness, livekit-client
// 2.18.8 single-PC mode): a downstream video section (mid 3, sendonly from the
// SFU) and the screen share's upstream section (mid 8). ICE/DTLS lines dropped.
const SHARE_SECTION = [
    'm=video 9 UDP/TLS/RTP/SAVPF 109 115 96 45 98 35 99 46 116 114 97 36',
    'c=IN IP4 0.0.0.0',
    'a=rtpmap:109 H264/90000',
    'a=rtpmap:115 H264/90000',
    'a=rtpmap:96 VP8/90000',
    'a=rtpmap:45 AV1/90000',
    'a=rtpmap:98 VP9/90000',
    'a=rtpmap:35 VP9/90000',
    'a=rtpmap:99 rtx/90000',
    'a=rtpmap:46 rtx/90000',
    'a=rtpmap:116 rtx/90000',
    'a=rtpmap:114 rtx/90000',
    'a=rtpmap:97 rtx/90000',
    'a=rtpmap:36 rtx/90000',
    'a=fmtp:109 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
    'a=fmtp:115 level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f',
    'a=fmtp:45 level-idx=5;profile=0;tier=0',
    'a=fmtp:98 profile-id=0',
    'a=fmtp:35 profile-id=2',
    'a=fmtp:99 apt=98',
    'a=fmtp:46 apt=45',
    'a=fmtp:116 apt=115',
    'a=fmtp:114 apt=109',
    'a=fmtp:97 apt=96',
    'a=fmtp:36 apt=35',
    'a=rtcp-fb:109 transport-cc',
    'a=setup:active',
    'a=mid:8',
    'a=recvonly',
    'a=rtcp-mux',
];
const DOWN_SECTION = [
    'm=video 9 UDP/TLS/RTP/SAVPF 96 98 109 97',
    'c=IN IP4 0.0.0.0',
    'a=rtpmap:96 VP8/90000',
    'a=rtpmap:98 VP9/90000',
    'a=rtpmap:109 H264/90000',
    'a=rtpmap:97 rtx/90000',
    'a=fmtp:98 profile-id=0',
    'a=fmtp:109 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
    'a=fmtp:97 apt=96',
    'a=mid:3',
    'a=sendonly',
];
const AUDIO_SECTION = ['m=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', 'a=mid:0', 'a=sendonly'];
const HEAD = ['v=0', 'o=- 1 2 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE 0 3 8'];
const ANSWER = [...HEAD, ...AUDIO_SECTION, ...DOWN_SECTION, ...SHARE_SECTION, ''].join('\r\n');

describe('shareStartKbps', () => {
    it('starts at half the share ceiling, capped', () => {
        expect(shareStartKbps(9_000_000, null)).toBe(4_500);          // 1080p30 H.264
        expect(shareStartKbps(2_500_000, null)).toBe(1_250);          // 720p30 VP8
        expect(shareStartKbps(54_000_000, null)).toBe(SHARE_START_CAP_KBPS); // source 60 H.264
    });
    it('the cap is true half for the biggest Windows/Mac ceilings (4K / 1440p60, 18-25 Mbps)', () => {
        for (const max of [18_000_000, 22_400_000, 24_600_000]) expect(shareStartKbps(max, null)! * 1000).toBeGreaterThanOrEqual(max * 0.48);
    });
    it('never lowers an estimate that is already at or above the target', () => {
        expect(shareStartKbps(36_000_000, SHARE_START_CAP_KBPS * 1000)).toBeNull();
        expect(shareStartKbps(36_000_000, 20_000_000)).toBeNull();
        expect(shareStartKbps(36_000_000, SHARE_START_CAP_KBPS * 1000 - 1000)).toBe(SHARE_START_CAP_KBPS);
    });
    it('control: the low estimate a mic-only connection reports is raised', () => {
        expect(shareStartKbps(36_000_000, 352_000)).toBe(SHARE_START_CAP_KBPS);
    });
    it('rejects nonsense ceilings', () => {
        for (const bad of [0, -1, NaN, Infinity]) expect(shareStartKbps(bad, null)).toBeNull();
    });
});

describe('withVideoStartBitrate', () => {
    const lines = (sdp: string) => sdp.split('\r\n');

    it('adds the start bitrate to every primary codec of the share section, and only there', () => {
        const r = withVideoStartBitrate(ANSWER, '8', 8000);
        expect(r.result).toBe('applied');
        const out = lines(r.sdp);
        expect(out).toContain('a=fmtp:109 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f;x-google-start-bitrate=8000');
        expect(out).toContain('a=fmtp:115 level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f;x-google-start-bitrate=8000');
        expect(out).toContain('a=fmtp:45 level-idx=5;profile=0;tier=0;x-google-start-bitrate=8000');
        // VP8 has no fmtp line: one is created right after its rtpmap.
        const vp8 = out.indexOf('a=rtpmap:96 VP8/90000', out.indexOf('a=mid:3') + 1);
        expect(out[vp8 + 1]).toBe('a=fmtp:96 x-google-start-bitrate=8000');
        // rtx lines and everything outside the section are untouched.
        for (const l of out) if (/apt=/.test(l)) expect(l).not.toContain('x-google');
        const before = lines(ANSWER);
        const shareStart = before.indexOf(SHARE_SECTION[0]);
        expect(out.slice(0, shareStart)).toEqual(before.slice(0, shareStart));
        expect(out.length).toBe(before.length + 1);
    });
    it('control: the unmunged answer carries no start bitrate at all', () => {
        expect(ANSWER).not.toContain('x-google-start-bitrate');
    });
    it('is idempotent — a section that already has one is left alone', () => {
        const once = withVideoStartBitrate(ANSWER, '8', 8000).sdp;
        const twice = withVideoStartBitrate(once, '8', 4000);
        expect(twice.result).toBe('present');
        expect(twice.sdp).toBe(once);
    });
    it('H.265 (capable Windows/Mac GPUs): the send codec\'s fmtp gets the attribute, rtx does not', () => {
        const sdp = ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 117 118', 'a=rtpmap:117 H265/90000', 'a=rtpmap:118 rtx/90000',
            'a=fmtp:117 level-id=120;profile-id=1;tier-flag=0;tx-mode=SRST', 'a=fmtp:118 apt=117', 'a=mid:4', ''].join('\r\n');
        const r = withVideoStartBitrate(sdp, '4', 9000);
        expect(r.result).toBe('applied');
        expect(r.sdp).toContain('a=fmtp:117 level-id=120;profile-id=1;tier-flag=0;tx-mode=SRST;x-google-start-bitrate=9000');
        expect(r.sdp).toContain('a=fmtp:118 apt=117\r\n');
    });
    it('leaves a VP9 send section to LiveKit\'s own rule', () => {
        const vp9First = ANSWER.replace(SHARE_SECTION[0], 'm=video 9 UDP/TLS/RTP/SAVPF 98 109 115 96 45 35 99 46 116 114 97 36');
        const r = withVideoStartBitrate(vp9First, '8', 8000);
        expect(r).toEqual({ sdp: vp9First, result: 'vp9' });
    });
    it('does nothing for an unknown mid or a non-video mid', () => {
        expect(withVideoStartBitrate(ANSWER, '42', 8000)).toEqual({ sdp: ANSWER, result: 'no-section' });
        expect(withVideoStartBitrate(ANSWER, '0', 8000)).toEqual({ sdp: ANSWER, result: 'no-section' });
    });
    it('keeps LF-only line endings', () => {
        const lf = ANSWER.replace(/\r\n/g, '\n');
        const r = withVideoStartBitrate(lf, '8', 2000);
        expect(r.result).toBe('applied');
        expect(r.sdp).not.toContain('\r');
        expect(r.sdp).toContain('a=fmtp:96 x-google-start-bitrate=2000\n');
    });
});

describe('availableOutgoingBps', () => {
    it('reads the selected candidate pair', () => {
        const stats = new Map<string, unknown>([
            ['T', { type: 'transport', selectedCandidatePairId: 'P2' }],
            ['P1', { type: 'candidate-pair', id: 'P1', nominated: true, availableOutgoingBitrate: 100 }],
            ['P2', { type: 'candidate-pair', id: 'P2', availableOutgoingBitrate: 352_000 }],
        ]);
        expect(availableOutgoingBps(stats)).toBe(352_000);
    });
    it('falls back to the nominated pair, and to null', () => {
        expect(availableOutgoingBps([{ type: 'candidate-pair', id: 'P', nominated: true, availableOutgoingBitrate: 5 }])).toBe(5);
        expect(availableOutgoingBps([{ type: 'candidate-pair', id: 'P', nominated: false }])).toBeNull();
    });
});

// ── installShareStartBitrate against a fake LiveKit participant/transport ────

function fakes(estimateBps: number | null = 352_000) {
    const shareSender = { id: 'share' } as unknown as RTCRtpSender;
    const camSender = { id: 'cam' } as unknown as RTCRtpSender;
    const applied: string[] = [];
    const offerIds: number[] = [];
    const transport: PublisherTransportLike = {
        async setRemoteDescription(sd, offerId) { applied.push(sd.sdp ?? ''); offerIds.push(offerId); return true; },
        getTransceivers: () => [
            { sender: camSender, mid: '3' } as unknown as RTCRtpTransceiver,
            { sender: shareSender, mid: '8' } as unknown as RTCRtpTransceiver,
        ],
        getStats: async () => new Map<string, unknown>(estimateBps === null ? [] : [
            ['P', { type: 'candidate-pair', id: 'P', nominated: true, availableOutgoingBitrate: estimateBps }],
        ]) as unknown as RTCStatsReport,
    };
    const listeners: Array<(s: RTCRtpSender, t: { source?: string }) => void> = [];
    const participant: StartBitrateParticipant = {
        engine: { pcManager: { publisher: transport } },
        on: (_e, cb) => { listeners.push(cb); },
        off: (_e, cb) => { listeners.splice(listeners.indexOf(cb), 1); },
    };
    const emit = (s: RTCRtpSender, source: string) => listeners.forEach(l => l(s, { source }));
    const cameraOn = () => { (camSender as unknown as { track: unknown }).track = { kind: 'video' }; };
    return { participant, transport, applied, offerIds, emit, shareSender, camSender, listeners, cameraOn };
}
const answer = (): RTCSessionDescriptionInit => ({ type: 'answer', sdp: ANSWER });

describe('installShareStartBitrate', () => {
    it('munges the answer that follows a screen-share sender, once', async () => {
        const f = fakes();
        const log = vi.fn();
        installShareStartBitrate(f.participant, () => 36_000_000, log);
        f.emit(f.shareSender, 'screen_share');
        await f.transport.setRemoteDescription(answer(), 7);
        await f.transport.setRemoteDescription(answer(), 8);
        expect(f.applied[0]).toContain(`a=fmtp:96 x-google-start-bitrate=${SHARE_START_CAP_KBPS}`);
        expect(f.applied[1]).toBe(ANSWER);           // later renegotiations untouched
        expect(f.offerIds).toEqual([7, 8]);          // offerId passed through
        expect(log).toHaveBeenCalledWith(expect.stringContaining(`start bitrate ${SHARE_START_CAP_KBPS} kbps (estimate was 352 kbps)`));
    });
    it('control: a camera sender arms nothing', async () => {
        const f = fakes();
        installShareStartBitrate(f.participant, () => 36_000_000, () => {});
        f.emit(f.camSender, 'camera');
        await f.transport.setRemoteDescription(answer(), 1);
        expect(f.applied[0]).toBe(ANSWER);
    });
    it('does not lower an estimate that is already high', async () => {
        const f = fakes(20_000_000);
        f.cameraOn();
        installShareStartBitrate(f.participant, () => 36_000_000, () => {});
        f.emit(f.shareSender, 'screen_share');
        await f.transport.setRemoteDescription(answer(), 1);
        expect(f.applied[0]).toBe(ANSWER);
    });
    it('with no other video the reading is not a measurement: the start bitrate is set anyway (report 0522f8ae, "enough" at 58 Mbps)', async () => {
        const f = fakes(58_556_000);
        installShareStartBitrate(f.participant, () => 36_000_000, () => {});
        f.emit(f.shareSender, 'screen_share');
        await f.transport.setRemoteDescription(answer(), 1);
        expect(f.applied[0]).toContain(`x-google-start-bitrate=${SHARE_START_CAP_KBPS}`);
    });
    it('a stats read that never answers does not hold the negotiation (treated as unknown)', async () => {
        const f = fakes();
        f.transport.getStats = () => new Promise<RTCStatsReport>(() => {});
        installShareStartBitrate(f.participant, () => 36_000_000, () => {});
        f.emit(f.shareSender, 'screen_share');
        const t0 = Date.now();
        await f.transport.setRemoteDescription(answer(), 1);
        expect(Date.now() - t0).toBeLessThan(1000);
        expect(f.applied[0]).toContain(`x-google-start-bitrate=${SHARE_START_CAP_KBPS}`);
    });
    it('does nothing while no share ceiling is known', async () => {
        const f = fakes();
        installShareStartBitrate(f.participant, () => null, () => {});
        f.emit(f.shareSender, 'screen_share');
        await f.transport.setRemoteDescription(answer(), 1);
        expect(f.applied[0]).toBe(ANSWER);
    });
    it('a stale arm (publish never answered) expires', async () => {
        const f = fakes();
        let t = 0;
        installShareStartBitrate(f.participant, () => 36_000_000, () => {}, () => t);
        f.emit(f.shareSender, 'screen_share');
        t = 60_000;
        await f.transport.setRemoteDescription(answer(), 1);
        expect(f.applied[0]).toBe(ANSWER);
    });
    it('a problem report shows what became of it: applied, already enough, too late, failed', async () => {
        const run = async (est: number, o: { late?: boolean; fail?: boolean } = {}) => {
            const f = fakes(est); let t = 0; events.length = 0;
            f.cameraOn();
            installShareStartBitrate(f.participant, () => 36_000_000, () => {}, () => t);
            f.emit(f.shareSender, 'screen_share');
            if (o.late) t = 60_000;
            if (o.fail) f.transport.getTransceivers = () => { throw new Error('closed'); };
            await f.transport.setRemoteDescription(answer(), 1);
            await f.transport.setRemoteDescription(answer(), 2);          // a later renegotiation reports nothing more
            return events.map(([e, d]) => ({ e, ...d }));
        };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await run(305_000)).toEqual([{ e: 'share_start_rate', result: 'applied', was_kbps: 305, start_kbps: SHARE_START_CAP_KBPS }]);
        expect(await run(20_000_000)).toEqual([{ e: 'share_start_rate', result: 'enough', was_kbps: 20_000 }]);
        expect(await run(305_000, { late: true })).toEqual([{ e: 'share_start_rate', result: 'late' }]);
        expect(await run(305_000, { fail: true })).toEqual([{ e: 'share_start_rate', result: 'error' }]);
        warn.mockRestore();
    });
    it('never breaks the negotiation if the lookup throws', async () => {
        const f = fakes();
        installShareStartBitrate(f.participant, () => 36_000_000, () => {});
        f.transport.getTransceivers = () => { throw new Error('closed'); };
        f.emit(f.shareSender, 'screen_share');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await expect(f.transport.setRemoteDescription(answer(), 1)).resolves.toBe(true);
        expect(f.applied[0]).toBe(ANSWER);
        warn.mockRestore();
    });
    it('unsubscribes', () => {
        const f = fakes();
        const off = installShareStartBitrate(f.participant, () => 1, () => {});
        expect(f.listeners).toHaveLength(1);
        off();
        expect(f.listeners).toHaveLength(0);
    });
});

// ── livekit-client 2.18.8 facts this relies on (fails loudly on an upgrade) ──

function livekitSrc(rel: string): string {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 8; i++) {
        const p = join(dir, 'node_modules', 'livekit-client', 'src', rel);
        if (existsSync(p)) return readFileSync(p, 'utf8');
        dir = dirname(dir);
    }
    throw new Error(`livekit-client source not found: ${rel}`);
}

describe('livekit-client facts', () => {
    const pct = livekitSrc('room/PCTransport.ts');
    const lp = livekitSrc('room/participant/LocalParticipant.ts');
    it('its own start-bitrate munge is VP9/AV1 (SVC) only — the gap this module fills', () => {
        expect(pct).toMatch(/if \(!isSVCCodec\(trackbr\.codec\)\) \{\s*return true;\s*\}/);
        expect(pct).toContain('x-google-start-bitrate');
    });
    it('answers reach the connection through PCTransport.setRemoteDescription(sd, offerId)', () => {
        expect(pct).toMatch(/async setRemoteDescription\(sd: RTCSessionDescriptionInit, offerId: number\): Promise<boolean>/);
    });
    it('localSenderCreated fires synchronously before the negotiation that carries the new sender', () => {
        const i = lp.indexOf('this.emit(ParticipantEvent.LocalSenderCreated, track.sender, track);');
        const j = lp.indexOf('await this.engine.negotiate();', i);
        expect(i).toBeGreaterThan(0);
        expect(j).toBeGreaterThan(i);
    });
});

describe('uplink hint (start at what this connection carried last time)', () => {
    it('a fast link starts a 20 Mbps share near its ceiling instead of at half', () => {
        // 2026-12-12: 50 Mbps uplink, 1440p90 H.265 ceiling 20.2 Mbps: 10.1 Mbps blind start -> 17.2 Mbps with the hint.
        expect(shareStartKbps(20_240_000, 8_565_000, null)).toBe(10_120);
        expect(shareStartKbps(20_240_000, 8_565_000, 50_000)).toBe(17_204);
    });
    it('a slow or unknown hint changes nothing (never below the blind start)', () => {
        expect(shareStartKbps(20_240_000, null, 4_000)).toBe(10_120);
        expect(shareStartKbps(20_240_000, null, null)).toBe(10_120);
        expect(shareStartKbps(20_240_000, null, NaN)).toBe(10_120);
        expect(shareStartKbps(20_240_000, null, -5)).toBe(10_120);
    });
    it('still never lowers an estimate already at the target', () => {
        expect(shareStartKbps(20_240_000, 20_000_000, 50_000)).toBeNull();
    });
    it('a hint can raise a small ceiling only up to 85 % of it', () => {
        expect(shareStartKbps(2_500_000, null, 100_000)).toBe(2_125);
    });
    it('reads a stored hint only while fresh', () => {
        const now = 1_000_000_000_000;
        const store = (v: string | null) => (k: string) => (k === UPLINK_HINT_KEY ? v : null);
        expect(readUplinkHintKbps(store(JSON.stringify({ kbps: 40_000, at: now - 1000 })), now)).toBe(40_000);
        expect(readUplinkHintKbps(store(JSON.stringify({ kbps: 40_000, at: now - UPLINK_HINT_TTL_MS - 1 })), now)).toBeNull();
        expect(readUplinkHintKbps(store('not json'), now)).toBeNull();
        expect(readUplinkHintKbps(store(JSON.stringify({ kbps: -1, at: now })), now)).toBeNull();
        expect(readUplinkHintKbps(store(null), now)).toBeNull();
    });
    it('keeps the larger of the new reading and the faded old one', () => {
        expect(JSON.parse(nextUplinkHint(null, 30_000, 5)!)).toEqual({ kbps: 30_000, at: 5 });
        expect(JSON.parse(nextUplinkHint(40_000, 1_000, 5)!).kbps).toBe(38_000); // a dead-capture reading barely moves it
        expect(JSON.parse(nextUplinkHint(10_000, 50_000, 5)!).kbps).toBe(50_000);
        expect(nextUplinkHint(40_000, NaN, 5)).toBeNull();
        expect(nextUplinkHint(40_000, 0, 5)).toBeNull();
    });
    it('writes at most every 30 s', () => {
        __resetUplinkHintThrottleForTests();
        const writes: string[] = [];
        const read = () => null;
        const write = (_k: string, v: string) => { writes.push(v); };
        recordUplinkSample(read, write, 50_000, 100_000);
        recordUplinkSample(read, write, 60_000, 110_000);
        recordUplinkSample(read, write, 60_000, 131_000);
        expect(writes.length).toBe(2);
    });
});

describe('delay-dip floor (x-google-min-bitrate)', () => {
    it('no floor without a remembered link, or when the remembered link is small', () => {
        expect(shareMinKbps(23_000_000, null)).toBeNull();
        expect(shareMinKbps(23_000_000, 0)).toBeNull();
        expect(shareMinKbps(23_000_000, 4_000)).toBeNull(); // 30 % of 4 Mbps = 1.2 Mbps, below the 1.5 Mbps floor minimum
    });
    it('a clean 41 Mbps link under a 23 Mbps ceiling gets 30 % of the ceiling', () => {
        expect(shareMinKbps(23_000_000, 41_000)).toBe(6900);
    });
    it('the floor never exceeds 30 % of what the link carried', () => {
        expect(shareMinKbps(23_000_000, 25_000)).toBe(6900);
        expect(shareMinKbps(23_000_000, 20_000)).toBe(6000);
    });
    it('tiny ceilings give no floor', () => {
        expect(shareMinKbps(3_000_000, 50_000)).toBeNull();
    });
    it('adds the floor next to (or instead of) the start bitrate', () => {
        const both = withVideoStartBitrate(ANSWER, '8', 8000, 2200);
        expect(both.result).toBe('applied');
        expect(both.sdp).toContain('x-google-start-bitrate=8000;x-google-min-bitrate=2200');
        const onlyMin = withVideoStartBitrate(ANSWER, '8', null, 2200);
        expect(onlyMin.result).toBe('applied');
        expect(onlyMin.sdp).toContain('x-google-min-bitrate=2200');
        expect(onlyMin.sdp).not.toContain('x-google-start-bitrate');
        expect(withVideoStartBitrate(ANSWER, '8', null, null).result).toBe('present');
    });
});

describe('rearmShareFloor (mid-share collapse, report 5bb01fe7)', () => {
    it('asks for a fresh offer and puts start bitrate + floor on the next answer, from what the link recently carried', async () => {
        const f = fakes(8_600_000);
        const negotiate = vi.fn();
        f.transport.negotiate = negotiate;
        installShareStartBitrate(f.participant, () => 23_000_000, () => {});
        f.emit(f.shareSender, 'screen_share');
        await f.transport.setRemoteDescription(answer(), 1);              // the share's own start answer
        expect(rearmShareFloor(f.participant, f.shareSender, 23_000_000, 57_000)).toBe(true);
        expect(negotiate).toHaveBeenCalledTimes(1);
        await f.transport.setRemoteDescription(answer(), 2);
        expect(f.applied[1]).toContain('x-google-start-bitrate=19550');   // 0.85 x ceiling (0.6 x 57 Mbps is higher)
        expect(f.applied[1]).toContain('x-google-min-bitrate=6900');      // 0.3 x ceiling
        await f.transport.setRemoteDescription(answer(), 3);
        expect(f.applied[2]).toBe(ANSWER);                                // once
    });
    it('does nothing where the start munge was never installed or LiveKit cannot renegotiate', () => {
        const f = fakes();
        expect(rearmShareFloor(f.participant, f.shareSender, 23_000_000, 57_000)).toBe(false);
        installShareStartBitrate(f.participant, () => 23_000_000, () => {});
        f.emit(f.shareSender, 'screen_share');
        expect(rearmShareFloor(f.participant, f.shareSender, 23_000_000, 57_000)).toBe(false); // no negotiate()
    });
});
