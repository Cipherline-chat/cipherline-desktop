import React from 'react';
import { Track, type AudioTrack, type LocalVideoTrack, type RemoteVideoTrack, type TrackPublication } from 'livekit-client';
import {
    summarizeSender, summarizeReceiver, fpsTone, captureLimitHint, h264ProfileFromFmtp, bandwidthHint, formatLayers,
    paddingHint, probeHevc, formatHevc, type HevcSupport,
    type SenderHudStats, type ReceiverHudStats, type SenderSnapshot, type ReceiverSnapshot, type StatsEntry,
    type CaptureVerdict,
} from '../../utils/streamStatsHud';
import { getCameraPublishState, subscribeCameraPublishState } from '../../utils/cameraPublish';
import { applyNativeToSenderHud, getNativeShareLive } from '../../utils/nativeShareLive';
import { copyText } from '../../utils/clipboard';
import { getCallEvents, formatCallEvents, type CallEvent } from '../../utils/callEventLog';
import { estimateAvSync, type AvSyncEstimate, type AvSyncSnapshot, type AvSyncVerdict } from '../../utils/avSync';
import { recordAvSyncEstimate } from '../../utils/avSyncMonitor';
import { getRemotePlaybackInfo } from '../../hooks/useParticipantAudio';
import {
    useScreenShareSession, parseCaptureTiming,
    type CaptureTiming, type ScreenShareSession,
} from '../../utils/screenShareDiagnostics';
import * as i18n from '../../i18n';

/**
 * Live stream-stats overlay (Settings → Advanced → "Stream stats overlay").
 *
 * On YOUR share it shows the sender side — what the capturer delivered, what
 * the encoder produced, with which encoder (hardware or software), the
 * bitrate against its cap and the link estimate, and what (if anything) is
 * holding quality back. On someone else's it shows the receiver side — what
 * arrived, what was dropped, which decoder. Reading the two side by side
 * locates a frame-rate shortfall in one hop instead of guessing.
 *
 * Polls the track's own getStats() once a second while mounted; it is only
 * mounted while the overlay is switched on.
 */

const TONE: Record<'ok' | 'warn' | 'bad' | 'neutral', string> = {
    ok: 'text-green-400',
    warn: 'text-amber-300',
    bad: 'text-red-400',
    neutral: 'text-white/90',
};

const fmtFps = (v?: number) => (v === undefined ? '—' : i18n.t('{v} fps', { v: Math.round(v) }));
const fmtRes = (w?: number, h?: number) => (w && h ? `${w}×${h}` : '—');
const fmtMbps = (v?: number) => (v === undefined ? '—' : `${v < 10 ? v.toFixed(1) : Math.round(v)}`);

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <div className="flex gap-2 leading-[1.35]">
        <span className="w-[62px] shrink-0 text-white/45">{label}</span>
        <span className="min-w-0 truncate">{children}</span>
    </div>
);

const HwBadge: React.FC<{ hw: boolean | null }> = ({ hw }) => (
    hw === null
        ? <span className="text-white/45">?</span>
        : <span className={hw ? 'text-green-400' : 'text-amber-300'}>{(hw ? i18n.t('HW') : i18n.t('SW'))}</span>
);

interface SenderCaps { maxFramerate?: number; maxBitrate?: number; degradation?: string }

function readSenderCaps(track: LocalVideoTrack): SenderCaps {
    try {
        const p = track.sender?.getParameters();
        const enc = p?.encodings?.reduce<RTCRtpEncodingParameters | undefined>(
            (best, e) => (e.active !== false && (!best || (e.maxBitrate ?? 0) > (best.maxBitrate ?? 0)) ? e : best),
            undefined,
        );
        return { maxFramerate: enc?.maxFramerate, maxBitrate: enc?.maxBitrate, degradation: p?.degradationPreference };
    } catch {
        return {};
    }
}

const VERDICT_TONE: Record<CaptureVerdict, string> = {
    ok: 'text-green-400',
    display: 'text-white/90',
    throttle: 'text-amber-300',
    timer: 'text-amber-300',
    unchanged: 'text-amber-300',
    pipeline: 'text-amber-300',
    capturer: 'text-amber-300',
    encoder: 'text-amber-300',
    network: 'text-amber-300',
    unknown: 'text-white/45',
};

const BACKEND_LABEL: Record<string, string> = {
    get wgc() { return i18n.t('WGC'); }, get dxgi() { return i18n.t('DXGI'); }, pipewire: 'PipeWire', x11: 'X11', macos: 'macOS', unknown: '?',
};

const yn = (v: boolean | undefined) => (v === undefined ? '?' : v ? '✓' : '✗');

/** Screen-share-only rows: the OS/Chromium side that getStats() cannot show. */
const ShareRows: React.FC<{ session: ScreenShareSession }> = ({ session }) => {
    const m = session.main;
    const hw = session.hw;
    const gpuText = m?.gpus.length
        ? m.gpus.map(g => g.name ?? `${g.vendor} ${g.deviceId.toString(16)}`).join(' + ')
        : '—';
    return (
        <>
            <Row label="source">
                {m ? m.sourceKind : '—'}
                {(m?.displayHz ? (m.displayHzSource && m.displayHzSource !== 'matched' && m.displayHzSource !== 'shared' ? i18n.t(' · ≈{displayHz} Hz ·', { displayHz: Math.round(m.displayHz) }) : i18n.t(' · {displayHz} Hz ·', { displayHz: Math.round(m.displayHz) })) : i18n.t(' · ? Hz ·'))}{' '}{m ? BACKEND_LABEL[m.capturer.backend] ?? m.capturer.backend : '?'}
                {m?.capturer.why ? <span className="text-white/45">{` (${m.capturer.why})`}</span> : null}
            </Row>
            <Row label="codec">
                <span className="text-white/60">{session.codecReason}</span>
            </Row>
            <Row label="gpu">
                <span className="text-white/60">{gpuText}</span>
                {m?.videoEncode && m.videoEncode !== 'enabled'
                    ? <span className="text-amber-300">{' '}{i18n.t('· HW encode {videoEncode}', { videoEncode: m.videoEncode })}</span>
                    : null}
            </Row>
            <Row label={i18n.t('hw enc')}>
                {hw
                    ? <span className="text-white/60">
                        {i18n.t('H264-CB {h264} · High {h264High} · VP9 {vp9} · VP8 {vp8}', { h264: yn(hw.h264), h264High: yn(hw.h264High), vp9: yn(hw.vp9), vp8: yn(hw.vp8) })}
                    </span>
                    : <span className="text-white/45">{i18n.t('probe unavailable')}</span>}
            </Row>
        </>
    );
};

const AV_TONE: Record<AvSyncVerdict, string> = {
    ok: 'text-green-400',
    'audio-late': 'text-amber-300',
    'audio-early': 'text-amber-300',
    unknown: 'text-white/45',
};

/** "+92±30ms audio late" — sign: + = audio behind video. */
const fmtAv = (e: AvSyncEstimate): string => {
    const o = Math.round(e.offsetMs);
    const unc = e.uncertaintyMs > 0 ? `±${Math.round(e.uncertaintyMs)}` : '';
    const what = o > 0 ? 'audio late' : o < 0 ? 'audio early' : 'in sync';
    return (o > 0 ? i18n.t('+{o}{unc}ms {what}', { o, unc, what }) : i18n.t('{o}{unc}ms {what}', { o, unc, what }));
};

const encryptionLabel = (pub: TrackPublication | undefined): { text: string; ok: boolean } | null => {
    // Encryption_Type: 0 NONE, 1 GCM, 2 CUSTOM — what the SFU recorded for this
    // publication, i.e. the server's view, not this client's belief.
    const e = (pub as unknown as { trackInfo?: { encryption?: number } } | undefined)?.trackInfo?.encryption;
    if (e === undefined) return null;
    return e === 0 ? { text: i18n.t('OFF'), ok: false } : { text: e === 1 ? i18n.t('GCM') : 'on', ok: true };
};

/**
 * "Call log" — the tail of utils/callEventLog.ts (privacy-safe decisions:
 * codecs, layers, switches, freezes, ICE route types…), collapsed by default,
 * with "Copy call log" for bug reports. The overlay itself ignores the
 * pointer; this section opts back in and keeps its clicks off the tile (whose
 * click toggles focus).
 */
const CALL_LOG_TAIL = 50;
const CallLogSection: React.FC = () => {
    const [open, setOpen] = React.useState(false);
    const [events, setEvents] = React.useState<CallEvent[]>([]);
    const [copied, setCopied] = React.useState(false);
    React.useEffect(() => {
        if (!open) return;
        const read = () => setEvents(getCallEvents().slice(-CALL_LOG_TAIL));
        read();
        const id = setInterval(read, 1000);
        return () => clearInterval(id);
    }, [open]);
    const stop = (e: React.SyntheticEvent) => e.stopPropagation();
    const copy = (e: React.MouseEvent) => {
        e.stopPropagation();
        void copyText(formatCallEvents(getCallEvents())).then(ok => {
            if (!ok) return;
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        });
    };
    return (
        <div className="pointer-events-auto mt-1" onClick={stop} onPointerDown={stop} onMouseDown={stop}>
            <div className="flex gap-2">
                <button type="button" className="p-0 bg-transparent border-0 text-white/60 hover:text-white cursor-pointer font-mono text-[10.5px]" onClick={e => { e.stopPropagation(); setOpen(o => !o); }}>
                    {(open ? i18n.t('▾ Call log') : i18n.t('▸ Call log'))}</button>
                <button type="button" className="p-0 bg-transparent border-0 text-white/45 hover:text-white cursor-pointer font-mono text-[10.5px]" onClick={copy}>
                    {(copied ? i18n.t('copied') : i18n.t('Copy call log'))}
                </button>
            </div>
            {open && (
                <div className="max-h-[180px] overflow-y-auto mt-0.5 text-white/75 leading-[1.3]">
                    {events.length === 0 ? <span className="text-white/45">{i18n.t('no events yet')}</span> : formatCallEvents(events).split('\n').map((line, i) => (
                        <div key={i} className="whitespace-nowrap">{line}</div>
                    ))}
                </div>
            )}
        </div>
    );
};

export const StreamStatsHud: React.FC<{
    track: LocalVideoTrack | RemoteVideoTrack;
    isLocal: boolean;
    publication?: TrackPublication;
    /** Remote only: the audio that should line up with this video (mic for a
     *  camera, screen-share audio for a share) — enables the A/V-sync row. */
    audioTrack?: AudioTrack;
    /** Remote only: whose audio chain to read the playback path from. Stays
     *  in-process; the A/V-sync monitor logs a placeholder, never this. */
    identity?: string;
}> = ({ track, isLocal, publication, audioTrack, identity }) => {
    const [sender, setSender] = React.useState<SenderHudStats | null>(null);
    const [caps, setCaps] = React.useState<SenderCaps>({});
    const [receiver, setReceiver] = React.useState<ReceiverHudStats | null>(null);
    const [avSync, setAvSync] = React.useState<AvSyncEstimate | null>(null);
    // What the CAPTURE was asked for — the track's own settings, i.e. the
    // frame rate Chromium's capturer was configured with (not the encoder cap).
    const [captureReqFps, setCaptureReqFps] = React.useState<number | undefined>(undefined);
    const [timing, setTiming] = React.useState<CaptureTiming | null>(null);
    // performance.now() of the last stats poll — read in render instead of
    // calling performance.now() there (render must stay pure).
    const [polledAt, setPolledAt] = React.useState<number | undefined>(undefined);

    const isShare = isLocal && publication?.source === Track.Source.ScreenShare;
    const [hevc, setHevc] = React.useState<HevcSupport | null>(null);
    React.useEffect(() => {
        if (!isLocal) return;
        let cancelled = false;
        void probeHevc().then(h => { if (!cancelled) setHevc(h); });
        return () => { cancelled = true; };
    }, [isLocal]);
    const isCamera = isLocal && publication?.source === Track.Source.Camera;
    const camState = React.useSyncExternalStore(subscribeCameraPublishState, getCameraPublishState, () => null);
    const sessionAll = useScreenShareSession();
    const session = isShare ? sessionAll : null;
    const captureLogOn = !!session?.main?.captureLog;

    // Chromium's per-frame capture timing (Settings → Advanced → Capture timing log).
    React.useEffect(() => {
        if (!captureLogOn || !window.electronAPI?.getScreenCaptureTiming) return;
        let cancelled = false;
        const poll = async () => {
            try {
                const t = parseCaptureTiming(await window.electronAPI!.getScreenCaptureTiming!());
                if (!cancelled) setTiming(t);
            } catch { /* keep last */ }
        };
        void poll();
        const id = setInterval(poll, 2000);
        return () => { cancelled = true; clearInterval(id); };
    }, [captureLogOn]);

    React.useEffect(() => {
        let cancelled = false;
        let prevS: SenderSnapshot | null = null;
        let prevR: ReceiverSnapshot | null = null;
        let prevAv: AvSyncSnapshot | null = null;
        const isShareTile = publication?.source === Track.Source.ScreenShare;
        const poll = async () => {
            try {
                const report = await track.getRTCStatsReport();
                if (cancelled || !report) return;
                const now = performance.now();
                setPolledAt(now);
                if (isLocal) {
                    const r = summarizeSender(report as unknown as Iterable<StatsEntry>, prevS, now);
                    prevS = r.snapshot;
                    // A native (hardware) share's sender carries a stand-in track: show the helper's own numbers for the share tile.
                    setSender(isShareTile ? applyNativeToSenderHud(r.stats, getNativeShareLive()) : r.stats);
                    setCaps(readSenderCaps(track as LocalVideoTrack));
                    const fr = track.mediaStreamTrack?.getSettings?.().frameRate;
                    setCaptureReqFps(typeof fr === 'number' && fr > 0 ? fr : undefined);
                } else {
                    const r = summarizeReceiver(report as unknown as Iterable<StatsEntry>, prevR, now);
                    prevR = r.snapshot;
                    setReceiver(r.stats);
                    // A/V sync: this video's jitter buffer + decode vs the
                    // matching audio's jitter buffer + playback path.
                    const playback = identity ? getRemotePlaybackInfo(identity, isShareTile ? 'screen' : 'mic') : null;
                    const aReport = audioTrack && playback ? await audioTrack.getRTCStatsReport() : undefined;
                    if (cancelled) return;
                    if (aReport && playback) {
                        const av = estimateAvSync(
                            aReport as unknown as Iterable<StatsEntry>,
                            report as unknown as Iterable<StatsEntry>,
                            playback, prevAv,
                        );
                        prevAv = av.snapshot;
                        setAvSync(av.estimate);
                        if (av.estimate && identity) {
                            recordAvSyncEstimate(identity, isShareTile ? 'screen_share' : 'camera', av.estimate);
                        }
                    } else {
                        setAvSync(null);
                    }
                }
            } catch { /* track ended between polls — next tick or unmount */ }
        };
        void poll();
        const id = setInterval(poll, 1000);
        return () => { cancelled = true; clearInterval(id); };
    }, [track, isLocal, audioTrack, identity, publication]);

    const enc = encryptionLabel(publication);
    // The bar a share is measured against is the rate it should SEND. The
    // capturer is deliberately asked for more (captureFrameRateFor), so the
    // track's own frameRate is headroom, not the target.
    const reqFps = session?.requestedFps ?? captureReqFps ?? caps.maxFramerate;
    // Labelled "req" only when something actually REQUESTED a rate (the
    // share's target, else the capture track's own setting) — never the
    // encoder cap, which already has its own "/ N" on the encoded row.
    const shownReq = session?.requestedFps ?? captureReqFps;
    const hint = isShare && sender
        ? captureLimitHint({
            captureFps: sender.captureFps,
            requestedFps: reqFps,
            displayHz: session?.main?.displayHz,
            encodedFps: sender.encodedFps,
            limitation: sender.limitation,
            timing,
        })
        : null;
    const bwHint = isLocal && sender
        ? bandwidthHint({
            limitation: sender.limitation,
            availableMbps: sender.availableMbps,
            encodedWidth: sender.encodedWidth, encodedHeight: sender.encodedHeight,
            captureWidth: sender.captureWidth, captureHeight: sender.captureHeight,
            rttMs: sender.rttMs,
            ageSec: session?.startedAt !== undefined && polledAt !== undefined ? (polledAt - session.startedAt) / 1000 : undefined,
        })
        : null;
    const h264Profile = sender?.codec === 'H264' ? h264ProfileFromFmtp(sender.codecFmtp) : undefined;
    const pad = isLocal && sender
        ? paddingHint({
            sendMbps: sender.sendMbps,
            capMbps: caps.maxBitrate !== undefined ? caps.maxBitrate / 1e6 : undefined,
            encodedFps: sender.encodedFps,
            targetFps: isShare ? reqFps : undefined,
            unchangedRatio: isShare ? timing?.unchangedRatio ?? null : null,
        })
        : null;

    return (
        <div className="font-mono text-[10.5px] text-white/90 flex flex-col gap-[1px] min-w-[210px]">
            {isLocal ? (
                sender ? (
                    <>
                        <Row label="capture">
                            <span className={TONE[fpsTone(sender.captureFps, reqFps)]}>{fmtFps(sender.captureFps)}</span>
                            {shownReq ? <span className="text-white/45">{' '}{i18n.t('/ req {shownReq}', { shownReq: Math.round(shownReq) })}</span> : null}
                            {captureReqFps && shownReq && Math.round(captureReqFps) > Math.round(shownReq)
                                ? <span className="text-white/45">{' '}{i18n.t('(asks {captureReqFps})', { captureReqFps: Math.round(captureReqFps) })}</span>
                                : null}
                            {' '}<span className="text-white/60">{fmtRes(sender.captureWidth, sender.captureHeight)}</span>
                        </Row>
                        {session && <ShareRows session={session} />}
                        {timing && (
                            <Row label="grab">
                                <span className="text-white/60">
                                    {i18n.t('{captureMs}ms · every {periodMs}ms{value} · no-new {round}%{value2}{value3}', { captureMs: timing.captureMs, periodMs: timing.periodMs, value: timing.intervalMs !== undefined ? ` (real ${timing.intervalMs}ms)` : '', round: Math.round(timing.unchangedRatio * 100), value2: timing.maxCpuPercent !== undefined ? ` · cpu cap ${timing.maxCpuPercent}%` : '', value3: timing.wgcScreenAllowed !== undefined ? ` · chromium WGC-screen ${timing.wgcScreenAllowed ? 'on' : 'off (DXGI)'}` : '' })}
                                </span>
                            </Row>
                        )}
                        <Row label="encoded">
                            <span className={TONE[fpsTone(sender.encodedFps, caps.maxFramerate)]}>{fmtFps(sender.encodedFps)}</span>
                            {caps.maxFramerate ? <span className="text-white/45"> / {caps.maxFramerate}</span> : null}
                            {' '}<span className="text-white/60">{fmtRes(sender.encodedWidth, sender.encodedHeight)}</span>
                        </Row>
                        {sender.paused && (
                            <Row label="encoder">
                                <span className="text-amber-300">{i18n.t('idle · nobody is watching')}</span>
                            </Row>
                        )}
                        <Row label="encoder">
                            {sender.codec ?? '—'}{h264Profile ? ` ${h264Profile}` : ''}{sender.scalabilityMode ? ` ${sender.scalabilityMode}` : ''}{' · '}
                            <HwBadge hw={sender.hardware} />{' '}
                            <span className="text-white/60">{sender.encoder ?? 'hidden'}</span>
                        </Row>
                        {isCamera && camState && (
                            <Row label="camera">
                                <span className="text-white/90">{camState.capture.width}×{camState.capture.height}@{Math.round(camState.capture.frameRate)}</span>
                                <span className="text-white/45"> · {camState.tier} · {camState.codec.reason}</span>
                            </Row>
                        )}
                        {formatLayers(sender.layers) && (
                            <Row label="layers"><span className="text-white/75">{formatLayers(sender.layers)}</span></Row>
                        )}
                        {pad && (
                            <Row label="static"><span className={pad.padding ? 'text-amber-300' : 'text-green-400'}>{pad.text}</span></Row>
                        )}
                        {hevc && (
                            <Row label="h265"><span className="text-white/60">{formatHevc(hevc)}</span></Row>
                        )}
                        <Row label="bitrate">
                            {fmtMbps(sender.sendMbps)}
                            <span className="text-white/45"> {' '}{i18n.t('/ cap {mbps}', { mbps: fmtMbps(caps.maxBitrate !== undefined ? caps.maxBitrate / 1e6 : undefined) })}</span>
                            <span className="text-white/45"> {' '}{i18n.t('· link {availableMbps} Mbps', { availableMbps: fmtMbps(sender.availableMbps) })}</span>
                        </Row>
                        <Row label="limit">
                            <span className={sender.limitation && sender.limitation !== 'none' ? 'text-amber-300' : 'text-green-400'}>
                                {sender.limitation ?? '—'}
                            </span>
                            <span className="text-white/45">
                                {' '}{(sender.encodeMs !== undefined ? i18n.t('· enc {encodeMs}ms · kf', { encodeMs: sender.encodeMs.toFixed(1) }) : i18n.t('· enc — · kf'))}{' '}{sender.keyFramesEncoded ?? '—'}
                                {' '}{i18n.t('· rs')}{' '}{sender.resolutionChanges ?? '—'}
                            </span>
                        </Row>
                        <Row label="mode">
                            <span className={caps.degradation === 'maintain-framerate' ? 'text-white/90' : 'text-amber-300'}>
                                {caps.degradation ?? '—'}
                            </span>
                            {enc && <span className={enc.ok ? 'text-green-400' : 'text-red-400'}>{' '}{i18n.t('· e2ee {encText}', { encText: enc.text })}</span>}
                            {sender.rttMs !== undefined && <span className="text-white/45">{' '}{i18n.t('· rtt {rttMs}ms', { rttMs: Math.round(sender.rttMs) })}</span>}
                        </Row>
                        {hint && hint.verdict !== 'unknown' && (
                            <Row label="limited">
                                <span className={VERDICT_TONE[hint.verdict]}>{hint.text}</span>
                            </Row>
                        )}
                        {bwHint && (
                            // Separate from `limited`: capture and bandwidth can
                            // both bite at once (frame rate from the capturer,
                            // resolution from the link) — name both.
                            <Row label="bw">
                                <span className="text-amber-300">{bwHint}</span>
                            </Row>
                        )}
                    </>
                ) : <span className="text-white/50">{i18n.t('stats…')}</span>
            ) : (
                receiver ? (
                    <>
                        <Row label="received">
                            {/* No colour: the viewer can't know what rate the sharer asked for. */}
                            <span className="text-white/90">{fmtFps(receiver.fps)}</span>
                            {' '}<span className="text-white/60">{fmtRes(receiver.width, receiver.height)}</span>
                        </Row>
                        <Row label="decoder">
                            {receiver.codec ?? '—'}{' · '}<HwBadge hw={receiver.hardware} />{' '}
                            <span className="text-white/60">{receiver.decoder ?? 'hidden'}</span>
                        </Row>
                        <Row label="bitrate">
                            {(receiver.lossPct !== undefined ? i18n.tx('{recvMbps} Mbps<span> · loss {lossPct}%</span>', { recvMbps: fmtMbps(receiver.recvMbps), lossPct: receiver.lossPct.toFixed(1) }, { span: (chunks) => <span className={(receiver.lossPct ?? 0) >= 1 ? 'text-amber-300' : 'text-white/45'}>{chunks}</span> }) : i18n.tx('{recvMbps} Mbps<span> · loss —</span>', { recvMbps: fmtMbps(receiver.recvMbps) }, { span: (chunks) => <span className={(receiver.lossPct ?? 0) >= 1 ? 'text-amber-300' : 'text-white/45'}>{chunks}</span> }))}
                        </Row>
                        <Row label="dropped">
                            <span className={(receiver.droppedPerSec ?? 0) >= 1 ? 'text-amber-300' : 'text-white/90'}>
                                {(receiver.droppedPerSec !== undefined ? i18n.t('{droppedPerSec}/s', { droppedPerSec: receiver.droppedPerSec.toFixed(0) }) : i18n.t('—'))}
                            </span>
                            <span className="text-white/45">
                                {' '}{i18n.t('· total')}{' '}{receiver.framesDropped ?? '—'}{' '}{i18n.t('· freezes')}{' '}{receiver.freezes ?? '—'}
                            </span>
                        </Row>
                        <Row label="latency">
                            <span className="text-white/60">
                                {(receiver.jitterBufferMs !== undefined ? (receiver.decodeMs !== undefined ? i18n.t('jitter buf {jitterBufferMs}ms · dec {decodeMs}ms', { jitterBufferMs: Math.round(receiver.jitterBufferMs), decodeMs: receiver.decodeMs.toFixed(1) }) : i18n.t('jitter buf {jitterBufferMs}ms · dec —', { jitterBufferMs: Math.round(receiver.jitterBufferMs) })) : (receiver.decodeMs !== undefined ? i18n.t('jitter buf — · dec {decodeMs}ms', { decodeMs: receiver.decodeMs.toFixed(1) }) : i18n.t('jitter buf — · dec —')))}
                            </span>
                            {enc && <span className={enc.ok ? 'text-green-400' : 'text-red-400'}>{' '}{i18n.t('· e2ee {encText}', { encText: enc.text })}</span>}
                        </Row>
                        {avSync && (
                            // Receive-side estimate: the sender's own capture
                            // and voice-processing latency happen before RTP
                            // and are invisible here. + = audio behind video.
                            <Row label="a/v">
                                <span className={AV_TONE[avSync.verdict]}>{fmtAv(avSync)}</span>
                                <span className="text-white/45">
                                    {' '}{(avSync.path === 'element' ? i18n.t('· direct · a {audioPathMs} / v {videoPathMs}ms', { audioPathMs: Math.round(avSync.audioPathMs), videoPathMs: Math.round(avSync.videoPathMs) }) : i18n.t('· web audio · a {audioPathMs} / v {videoPathMs}ms', { audioPathMs: Math.round(avSync.audioPathMs), videoPathMs: Math.round(avSync.videoPathMs) }))}
                                </span>
                            </Row>
                        )}
                    </>
                ) : <span className="text-white/50">{i18n.t('stats…')}</span>
            )}
            <CallLogSection />
        </div>
    );
};
