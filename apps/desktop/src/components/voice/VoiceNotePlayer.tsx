/**
 * The voice-note player: the sent / received bubble, the composer's review
 * step, and the compact row in Pins.
 *
 *   ( ▶ )  ▂▅▇▆▃▂▅▇█▆▄▂▁▃▅▆▅▃   0:04 / 0:12   [1.5x]
 *
 * - The bars are the SENDER's waveform (validated by parseVoiceNote), resampled
 *   to the width available (ResizeObserver); the played part fills in Lume.
 *   The length shown comes from the decoded audio once it is known; the
 *   sender's `duration_ms` is only used until then (it is untrusted).
 * - Click or drag anywhere on the bars to scrub (pointer capture). Keyboard on
 *   the bars (role=slider): Space / Enter play-pause, ← / → 5 s, Home / End.
 * - One note plays at a time, and the next consecutive voice note starts when
 *   this one ends (utils/voiceNote/playback.ts).
 * - A coral dot marks a RECEIVED note until it has been played on this device
 *   (local only; nothing is sent anywhere).
 * - Plays through the output device picked in Voice & Video (outputSinkRef).
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pause, Play } from 'lucide-react';
import { formatVoiceDuration, resampleVoiceWaveform, type ParsedVoiceNote } from '@cipherline/shared';
import { outputSinkRef } from '../../utils/audioOutput';
import {
    advanceVoicePlayback, claimVoicePlayback, getVoiceSpeed, isVoiceNotePlayed, markVoiceNotePlayed,
    nextVoiceSpeed, onVoicePlayedChange, onVoiceSpeedChange, registerVoicePlayer, releaseVoicePlayback,
    setVoiceSpeed, speedLabel, takeAutoplay, type VoiceSpeed,
} from '../../utils/voiceNote/playback';
import { bar, barsThatFit, fitCanvas } from './waveCanvas';
import { getTheme, subscribeTheme, themeColor } from '../../theme/engine';
import '../../styles/voice-notes.css';
import { t } from '../../i18n';

export interface VoiceNotePlayerProps {
    /** The decrypted audio (object URL); null while it is still loading. */
    src: string | null;
    voice: ParsedVoiceNote;
    /** Stable id for one-at-a-time playback and the played mark (the message id). */
    playerKey: string;
    /** Sent by this account (Lume tint; never the "not played" dot). */
    own?: boolean;
    variant?: 'bubble' | 'review' | 'compact';
    /** Download / decrypt progress (0-100) while `src` is null; undefined = indeterminate. */
    loadingProgress?: number;
    /** The next consecutive voice note in the same chat, started when this one ends. */
    nextKey?: string | null;
    /** The audio element could not decode it: the caller shows the ordinary file card. */
    onMediaError?: () => void;
    /** The audio's metadata is in (the feed uses it to keep its bottom anchor). */
    onLoaded?: () => void;
}

const BAR_W = 3;
const BAR_GAP = 2;
const MIN_BAR = 3;
const SKIP_MS = 5000;

const VoiceNotePlayer: React.FC<VoiceNotePlayerProps> = ({
    src, voice, playerKey, own = false, variant = 'bubble', loadingProgress, nextKey = null, onMediaError, onLoaded,
}) => {
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const attachAudio = useCallback((el: HTMLAudioElement | null) => { audioRef.current = el; outputSinkRef(el); }, []);
    const waveRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const [playing, setPlaying] = useState(false);
    const [posMs, setPosMs] = useState(0);
    const [realMs, setRealMs] = useState<number | null>(null);
    const [speed, setSpeedState] = useState<VoiceSpeed>(() => getVoiceSpeed());
    // Redraw the bars when the theme changes (canvas colours are resolved at draw time).
    const theme = useSyncExternalStore(subscribeTheme, getTheme);
    const tracksPlayed = !own && variant !== 'review';
    const played = useSyncExternalStore(onVoicePlayedChange, () => !tracksPlayed || isVoiceNotePlayed(playerKey));
    const [hoverFrac, setHoverFrac] = useState<number | null>(null);
    const [waveW, setWaveW] = useState(0);
    const dragging = useRef(false);

    const totalMs = realMs ?? voice.durationMs;
    const ready = !!src;

    // ── Speed (shared by every player; remembered on this device) ──────────
    useEffect(() => onVoiceSpeedChange(setSpeedState), []);
    useEffect(() => { if (audioRef.current) audioRef.current.playbackRate = speed; }, [speed, src]);

    // ── Playback control ───────────────────────────────────────────────────
    const play = useCallback((): boolean => {
        const a = audioRef.current;
        if (!a || !a.src) return false;
        a.playbackRate = getVoiceSpeed();
        const p = a.play();
        if (p && typeof p.catch === 'function') p.catch(() => { /* interrupted by a pause: fine */ });
        return true;
    }, []);
    const pause = useCallback(() => { audioRef.current?.pause(); }, []);
    const toggle = useCallback(() => {
        const a = audioRef.current;
        if (!a || !ready) return;
        if (a.paused) play(); else pause();
    }, [ready, play, pause]);

    useEffect(() => registerVoicePlayer(playerKey, { play, pause }), [playerKey, play, pause]);
    // Queued by the note above (auto-advance) while this one was still decrypting.
    useEffect(() => { if (src && takeAutoplay(playerKey)) play(); }, [src, playerKey, play]);
    useEffect(() => () => releaseVoicePlayback(playerKey), [playerKey]);

    // Position while playing (rAF; only the one playing note runs this).
    useEffect(() => {
        if (!playing) return;
        let raf = 0;
        const tick = () => {
            const a = audioRef.current;
            if (a && !dragging.current) setPosMs(a.currentTime * 1000);
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [playing]);

    const seekMs = useCallback((ms: number) => {
        const clamped = Math.max(0, Math.min(totalMs, ms));
        setPosMs(clamped);
        const a = audioRef.current;
        if (a && ready) { try { a.currentTime = clamped / 1000; } catch { /* not seekable yet */ } }
    }, [totalMs, ready]);

    // ── Bars ───────────────────────────────────────────────────────────────
    useLayoutEffect(() => {
        const el = waveRef.current;
        if (!el) return;
        const measure = () => setWaveW(el.clientWidth);
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    useEffect(() => {
        const canvas = canvasRef.current;
        const box = waveRef.current;
        if (!canvas || !box || waveW <= 0) return;
        const h = box.clientHeight;
        const ctx = fitCanvas(canvas, waveW, h);
        if (!ctx) return;
        const n = barsThatFit(waveW, BAR_W, BAR_GAP);
        const heights = resampleVoiceWaveform(voice.waveform, n);
        const step = BAR_W + BAR_GAP;
        const used = n * step - BAR_GAP;
        const x0 = 0;
        const base = themeColor('text');
        const lume = themeColor('lume');
        const drawAll = (color: string, alpha: number) => {
            ctx.fillStyle = color;
            ctx.globalAlpha = alpha;
            for (let i = 0; i < n; i++) bar(ctx, x0 + i * step, BAR_W, Math.max(MIN_BAR, heights[i] * (h - 2)), h);
            ctx.globalAlpha = 1;
        };
        drawAll(base, ready ? 0.3 : 0.16);
        const frac = totalMs > 0 ? Math.max(0, Math.min(1, posMs / totalMs)) : 0;
        const split = x0 + frac * used;
        if (hoverFrac !== null && ready) {
            const hx = x0 + hoverFrac * used;
            if (hx > split) {
                ctx.save(); ctx.beginPath(); ctx.rect(split, 0, hx - split, h); ctx.clip();
                drawAll(lume, 0.42); ctx.restore();
            }
        }
        if (split > 0) {
            ctx.save(); ctx.beginPath(); ctx.rect(0, 0, split, h); ctx.clip();
            drawAll(lume, 1); ctx.restore();
        }
    }, [waveW, voice.waveform, posMs, totalMs, hoverFrac, ready, theme]);

    const fracAt = (clientX: number): number => {
        const el = waveRef.current;
        if (!el) return 0;
        const r = el.getBoundingClientRect();
        return r.width > 0 ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0;
    };

    const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!ready || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
        dragging.current = true;
        seekMs(fracAt(e.clientX) * totalMs);
    };
    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const f = fracAt(e.clientX);
        if (dragging.current) seekMs(f * totalMs);
        else if (ready) setHoverFrac(f);
    };
    const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!dragging.current) return;
        dragging.current = false;
        try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* released */ }
    };

    const onWaveKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!ready) return;
        let handled = true;
        switch (e.key) {
            case ' ': case 'Enter': toggle(); break;
            case 'ArrowLeft': case 'ArrowDown': seekMs(posMs - SKIP_MS); break;
            case 'ArrowRight': case 'ArrowUp': seekMs(posMs + SKIP_MS); break;
            case 'Home': seekMs(0); break;
            case 'End': seekMs(totalMs); break;
            default: handled = false;
        }
        if (handled) { e.preventDefault(); e.stopPropagation(); }
    };

    const started = playing || posMs > 0;
    const ringR = 19.5;
    const ringC = 2 * Math.PI * ringR;
    const pct = typeof loadingProgress === 'number' ? Math.max(0, Math.min(100, loadingProgress)) : null;

    return (
        <div
            className="vn-player"
            data-voice-note=""
            data-variant={variant}
            data-own={own ? 'true' : 'false'}
            data-playing={playing ? 'true' : 'false'}
            aria-busy={!ready || undefined}
        >
            <button
                type="button"
                className="vn-play"
                onClick={toggle}
                disabled={!ready}
                aria-label={!ready ? t('Loading voice message') : playing ? t('Pause voice message') : t('Play voice message')}
                title={!ready ? t('Decrypting…') : playing ? t('Pause') : t('Play')}
            >
                {playing
                    ? <Pause size={variant === 'bubble' ? 16 : 14} fill="currentColor" strokeWidth={0} />
                    : <Play size={variant === 'bubble' ? 16 : 14} fill="currentColor" strokeWidth={0} style={{ marginLeft: 2 }} />}
                {!ready && (
                    <svg className="vn-ring" viewBox="0 0 42 42" data-indeterminate={pct === null ? 'true' : 'false'} aria-hidden="true">
                        <circle className="vn-ring-track" cx="21" cy="21" r={ringR} />
                        <circle
                            className="vn-ring-fill" cx="21" cy="21" r={ringR}
                            strokeDasharray={ringC}
                            strokeDashoffset={pct === null ? ringC * 0.72 : ringC * (1 - pct / 100)}
                            transform="rotate(-90 21 21)"
                        />
                    </svg>
                )}
                {tracksPlayed && !played && <span className="vn-unplayed" aria-hidden="true" data-testid="vn-unplayed" />}
            </button>

            <div
                ref={waveRef}
                className="vn-wave"
                role="slider"
                tabIndex={ready ? 0 : -1}
                aria-label={t('Voice message position')}
                aria-disabled={!ready || undefined}
                aria-valuemin={0}
                aria-valuemax={Math.max(1, Math.round(totalMs / 1000))}
                aria-valuenow={Math.round(posMs / 1000)}
                aria-valuetext={t('{posMs} of {totalMs}', { posMs: formatVoiceDuration(posMs), totalMs: formatVoiceDuration(totalMs) })}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onPointerLeave={() => setHoverFrac(null)}
                onKeyDown={onWaveKey}
            >
                <canvas ref={canvasRef} aria-hidden="true" />
            </div>

            <div className="vn-meta">
                <span className="vn-clock" aria-hidden="true">
                    {started
                        ? <>{formatVoiceDuration(posMs)}<span className="vn-clock-total"> / {formatVoiceDuration(totalMs)}</span></>
                        : formatVoiceDuration(totalMs)}
                </span>
                {variant !== 'compact' && (
                    <button
                        type="button"
                        className="vn-speed"
                        data-fast={speed !== 1 ? 'true' : 'false'}
                        onClick={() => setVoiceSpeed(nextVoiceSpeed(speed))}
                        aria-label={t('Playback speed {speedLabel}', { speedLabel: speedLabel(speed) })}
                        title={t('Playback speed')}
                    >
                        {speedLabel(speed)}
                    </button>
                )}
            </div>

            {src && (
                <audio
                    ref={attachAudio}
                    src={src}
                    preload="metadata"
                    onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d) && d > 0) setRealMs(d * 1000);
                        onLoaded?.();
                    }}
                    onDurationChange={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d) && d > 0) setRealMs(d * 1000);
                    }}
                    onPlay={() => {
                        setPlaying(true);
                        claimVoicePlayback(playerKey);
                        if (tracksPlayed) markVoiceNotePlayed(playerKey);
                    }}
                    onPause={() => { setPlaying(false); releaseVoicePlayback(playerKey); }}
                    onEnded={(e) => {
                        setPlaying(false);
                        setPosMs(0);
                        try { e.currentTarget.currentTime = 0; } catch { /* ignore */ }
                        releaseVoicePlayback(playerKey);
                        advanceVoicePlayback(nextKey);
                    }}
                    onError={() => onMediaError?.()}
                />
            )}
        </div>
    );
};

export default VoiceNotePlayer;
