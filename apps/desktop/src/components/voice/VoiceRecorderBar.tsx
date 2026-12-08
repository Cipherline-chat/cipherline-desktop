/**
 * The composer while a voice note is being made. It covers the input pill
 * (the typed draft stays mounted underneath and comes back untouched).
 *
 *   recording:  [🗑]  ● 0:07  ▁▂▅▇▆▃▁▂▅▇█▆▄▂ ←scrolls in   [■] [➤]
 *   review:     [🗑]  (▶) ▂▅▇▆▃▂▅▇█▆▄▂▁▃▅▆  0:12 [1x]        [➤]
 *
 * The live bars are the REAL microphone levels (20 ms peaks from the recorder's
 * AudioWorklet tap), on the same dB scale as the stored waveform.
 * Esc deletes (a take of 10 s or more asks for a second Esc), Enter sends,
 * stop goes to review. A failed send keeps the take here with the reason and
 * a Retry: a recording is never lost to a failure.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Info, MicOff, Send, Trash2 } from 'lucide-react';
import { VOICE_NOTE_MAX_MS, VOICE_NOTE_WARN_MS, formatVoiceDuration, parseVoiceNote } from '@cipherline/shared';
import { LiveBars, FRAME_MS } from '../../utils/voiceNote/levels';
import {
    recorderErrorKind, recorderErrorText, startVoiceRecording, type VoiceRecording,
} from '../../utils/voiceNote/recorder';
import { voiceMetaOf, type VoiceTake } from '../../utils/voiceNote/take';
import { bar, fitCanvas } from './waveCanvas';
import { themeColor } from '../../theme/engine';
import { useEscape } from '../../hooks/useEscape';
import VoiceNotePlayer from './VoiceNotePlayer';
import '../../styles/voice-notes.css';
import * as i18n from '../../i18n';

export interface VoiceRecorderBarProps {
    /** Send the take (the attachment pipeline). Reject with an Error whose message is shown under Retry. */
    onSend: (take: VoiceTake) => Promise<void>;
    /** The bar is done (sent, deleted, too short). */
    onClose: () => void;
    /** Upload progress (0-100) while sending, when the pipeline reports one. */
    sendProgress?: number | null;
    /** A short notice for the app's toast ("too short"). */
    onNotice?: (text: string) => void;
    /** This device joined a call: a running recording stops (kept, in review). */
    inCall?: boolean;
}

type Phase = 'starting' | 'recording' | 'stopping' | 'review' | 'sending' | 'error';
type Strip = { tone: 'error' | 'warn' | 'info'; text: string; action?: { label: string; run: () => void } } | null;

const FRAMES_PER_BAR = 3;          // one bar per 60 ms
const LIVE_BAR_W = 3;
const LIVE_GAP = 2;
const ESC_CONFIRM_FROM_MS = 10_000;

const VoiceRecorderBar: React.FC<VoiceRecorderBarProps> = ({ onSend, onClose, sendProgress = null, onNotice, inCall = false }) => {
    const rootRef = useRef<HTMLDivElement | null>(null);
    const recRef = useRef<VoiceRecording | null>(null);
    const barsRef = useRef(new LiveBars(FRAMES_PER_BAR, 400));
    const lastFrameAt = useRef(0);
    const liveBoxRef = useRef<HTMLDivElement | null>(null);
    const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);

    const [phase, setPhase] = useState<Phase>('starting');
    const [elapsedS, setElapsedS] = useState(0);
    const [warned, setWarned] = useState(false);
    const [take, setTake] = useState<VoiceTake | null>(null);
    const [takeUrl, setTakeUrl] = useState<string | null>(null);
    const [strip, setStrip] = useState<Strip>(null);
    const [escArmed, setEscArmed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const phaseRef = useRef<Phase>('starting');
    phaseRef.current = phase;

    // ── Start (and restart after "Try again") ─────────────────────────────
    // A restart begins from a clean bar (reset here, not in the effect below).
    const retry = useCallback(() => {
        setPhase('starting');
        setElapsedS(0);
        setWarned(false);
        setStrip(null);
        setAttempt(n => n + 1);
    }, []);
    const finishRef = useRef<(why: 'cap' | 'unplugged' | 'user') => Promise<VoiceTake | null>>(async () => null);
    useEffect(() => {
        let alive = true;
        barsRef.current = new LiveBars(FRAMES_PER_BAR, 400);
        startVoiceRecording({
            onFrame: (_peak, ms) => {
                barsRef.current.push(_peak);
                lastFrameAt.current = performance.now();
                const s = Math.floor(ms / 1000);
                setElapsedS(prev => (prev === s ? prev : s));
            },
            onWarn: () => {
                setWarned(true);
                setStrip({ tone: 'warn', text: i18n.t('{round} seconds left. Recording stops at {VOICE_NOTE_MAX_MS}.', { round: Math.round((VOICE_NOTE_MAX_MS - VOICE_NOTE_WARN_MS) / 1000), VOICE_NOTE_MAX_MS: formatVoiceDuration(VOICE_NOTE_MAX_MS) }) });
            },
            onCap: () => { void finishRef.current('cap'); },
            onTrackEnded: () => { void finishRef.current('unplugged'); },
        }).then(rec => {
            if (!alive) { rec.cancel(); return; }
            recRef.current = rec;
            setPhase('recording');
        }).catch(err => {
            if (!alive) return;
            const kind = recorderErrorKind(err);
            console.warn('[voice-note] could not start recording:', kind, err instanceof Error ? err.message : err);
            setPhase('error');
            setStrip({ tone: 'error', text: recorderErrorText(kind), action: { label: i18n.t('Try again'), run: retry } });
        });
        return () => {
            alive = false;
            recRef.current?.cancel();
            recRef.current = null;
        };
    }, [attempt, retry]);

    // The review player's URL lives as long as the take.
    useEffect(() => {
        if (!take) { setTakeUrl(null); return; }
        const u = URL.createObjectURL(take.blob);
        setTakeUrl(u);
        return () => URL.revokeObjectURL(u);
    }, [take]);

    useLayoutEffect(() => { rootRef.current?.focus({ preventScroll: true }); }, []);

    // ── Stop → review ──────────────────────────────────────────────────────
    const finish = useCallback(async (why: 'cap' | 'unplugged' | 'user'): Promise<VoiceTake | null> => {
        const rec = recRef.current;
        if (!rec || phaseRef.current !== 'recording') return null;
        recRef.current = null;
        setPhase('stopping');
        try {
            const t = await rec.stop();
            if (!t) {
                onNotice?.(i18n.t('Too short to send: hold the recording a little longer.'));
                onClose();
                return null;
            }
            setTake(t);
            setPhase('review');
            if (why === 'cap') setStrip({ tone: 'info', text: i18n.t('Reached the {VOICE_NOTE_MAX_MS} limit. Your recording is kept: listen back, then send.', { VOICE_NOTE_MAX_MS: formatVoiceDuration(VOICE_NOTE_MAX_MS) }) });
            else if (why === 'unplugged') setStrip({ tone: 'warn', text: i18n.t('Your microphone disconnected. The recording so far is kept.') });
            else if (t.silent) setStrip({ tone: 'warn', text: i18n.t('We didn’t hear anything. Check your microphone in Settings → Voice & Video.') });
            else setStrip(null);
            return t;
        } catch (err) {
            console.warn('[voice-note] could not finish the recording:', err instanceof Error ? err.message : err);
            setPhase('error');
            setStrip({ tone: 'error', text: i18n.t('Couldn’t save that recording. Try recording it again.'), action: { label: i18n.t('Record again'), run: retry } });
            return null;
        }
    }, [onClose, onNotice, retry]);
    finishRef.current = finish;
    // A call took the mic over: stop here and keep what was recorded.
    useEffect(() => { if (inCall && phase === 'recording') void finish('user'); }, [inCall, phase, finish]);

    const send = useCallback(async (t: VoiceTake) => {
        // Defensive: what goes out must pass the same validator every reader runs.
        if (!parseVoiceNote({ mime: t.mime, voice: voiceMetaOf(t) })) {
            setStrip({ tone: 'error', text: i18n.t('This recording can’t be sent. Try recording it again.') });
            return;
        }
        setPhase('sending');
        setStrip(null);
        try {
            await onSend(t);
            onClose();
        } catch (err) {
            const text = err instanceof Error && err.message ? err.message : i18n.t('Couldn’t send your voice message.');
            setPhase('review');
            setStrip({ tone: 'error', text, action: { label: i18n.t('Retry'), run: () => { void send(t); } } });
        }
    }, [onSend, onClose]);

    const onSendClick = useCallback(async () => {
        if (phaseRef.current === 'recording') {
            const t = await finish('user');
            if (t) void send(t);
        } else if (phaseRef.current === 'review' && take) {
            void send(take);
        }
    }, [finish, send, take]);

    const discard = useCallback(() => {
        recRef.current?.cancel();
        recRef.current = null;
        setTake(null);
        onClose();
    }, [onClose]);

    // Esc (through the app's one Escape owner, utils/escapeStack): delete; a
    // longer take asks twice. While sending there is nothing to back out of,
    // so the press is declined and falls through.
    const escTimer = useRef<number | null>(null);
    useEffect(() => () => { if (escTimer.current) window.clearTimeout(escTimer.current); }, []);
    useEscape(() => {
        if (phase === 'sending') return false;
        const longTake = (take?.durationMs ?? elapsedS * 1000) >= ESC_CONFIRM_FROM_MS;
        if (longTake && !escArmed) {
            setEscArmed(true);
            if (escTimer.current) window.clearTimeout(escTimer.current);
            escTimer.current = window.setTimeout(() => setEscArmed(false), 2500);
            return;
        }
        discard();
    });
    // Enter on the bar itself sends.
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            const t = e.target as HTMLElement;
            // A focused control answers Enter itself (the play button, the slider, Retry...).
            if (t !== rootRef.current) return;
            e.preventDefault();
            e.stopPropagation();
            void onSendClick();
        }
    };

    // ── Live waveform (rAF while recording) ───────────────────────────────
    useEffect(() => {
        if (phase !== 'recording' && phase !== 'starting') return;
        let raf = 0;
        const draw = () => {
            raf = requestAnimationFrame(draw);
            const box = liveBoxRef.current;
            const canvas = liveCanvasRef.current;
            if (!box || !canvas) return;
            const w = box.clientWidth;
            const h = box.clientHeight;
            const ctx = fitCanvas(canvas, w, h);
            if (!ctx) return;
            const lb = barsRef.current;
            const done = lb.snapshot();
            const pend = lb.pending();
            // Smooth: advance between worklet messages by the wall clock (at most one frame).
            const since = lastFrameAt.current ? Math.min(FRAME_MS, performance.now() - lastFrameAt.current) : 0;
            const progress = Math.min(1, pend.progress + (phase === 'recording' ? since / FRAME_MS / FRAMES_PER_BAR : 0));
            const step = LIVE_BAR_W + LIVE_GAP;
            ctx.fillStyle = themeColor('lume');
            const minH = 3;
            const draw1 = (x: number, v: number) => {
                if (x < -LIVE_BAR_W || x > w) return;
                bar(ctx, x, LIVE_BAR_W, Math.max(minH, v * (h - 2)), h);
            };
            // The bar being built slides in at the right edge; finished ones march left.
            const right = w - LIVE_BAR_W;
            draw1(right + (1 - progress) * step, pend.height);
            for (let k = done.length - 1, i = 1; k >= 0; k--, i++) {
                const x = right - (i - (1 - progress)) * step;
                if (x < -step) break;
                draw1(x, done[k]);
            }
        };
        raf = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(raf);
    }, [phase]);

    const recording = phase === 'recording' || phase === 'starting' || phase === 'stopping';
    const busy = phase === 'sending' || phase === 'stopping';
    const timeMs = elapsedS * 1000;
    const remainingS = Math.max(0, Math.ceil((VOICE_NOTE_MAX_MS - timeMs) / 1000));
    const shownStrip: Strip = escArmed
        ? { tone: 'warn', text: i18n.t('Press Esc again to delete this recording.') }
        : strip;

    return (
        <div
            ref={rootRef}
            className="vn-bar"
            data-phase={phase}
            tabIndex={-1}
            role="group"
            aria-label={i18n.t('Voice message')}
            onKeyDown={onKeyDown}
            data-testid="voice-recorder-bar"
        >
            {shownStrip && (
                <div className="vn-strip" data-tone={shownStrip.tone} role={shownStrip.tone === 'error' ? 'alert' : 'status'}>
                    <span className="vn-strip-ico">
                        {shownStrip.tone === 'info' ? <Info size={14} /> : <AlertTriangle size={14} />}
                    </span>
                    <span className="vn-strip-text">{shownStrip.text}</span>
                    {shownStrip.action && (
                        <button type="button" className="vn-strip-act" onClick={shownStrip.action.run}>{shownStrip.action.label}</button>
                    )}
                </div>
            )}

            <button
                type="button"
                className="vn-btn vn-btn--del"
                onClick={discard}
                disabled={phase === 'sending'}
                aria-label={i18n.t('Delete voice message')}
                title={i18n.t('Delete (Esc)')}
            >
                <Trash2 size={17} />
            </button>

            {phase === 'error' ? (
                <div className="vn-rec" style={{ flex: '1 1 auto', minWidth: 0, color: 'var(--cl-muted)' }}>
                    <MicOff size={16} style={{ color: 'var(--cl-flash-text)', flex: 'none' }} aria-hidden="true" />
                    <span style={{ fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{i18n.t('Microphone unavailable')}</span>
                </div>
            ) : recording ? (
                <>
                    <div className="vn-rec">
                        <span className="vn-dot" data-idle={phase !== 'recording' ? 'true' : 'false'} aria-hidden="true" />
                        <span className="vn-time" data-warn={warned ? 'true' : 'false'} role="timer" aria-live="off" aria-label={i18n.t('Recording, {timeMs}', { timeMs: formatVoiceDuration(timeMs) })}>
                            {formatVoiceDuration(timeMs)}
                        </span>
                    </div>
                    <div className="vn-live" ref={liveBoxRef} aria-hidden="true" title={warned ? i18n.t('{remainingS}s left', { remainingS }) : undefined}>
                        <canvas ref={liveCanvasRef} />
                    </div>
                    <button
                        type="button"
                        className="vn-btn vn-btn--stop"
                        onClick={() => { void finish('user'); }}
                        disabled={phase !== 'recording'}
                        aria-label={i18n.t('Stop recording')}
                        title={i18n.t('Stop and listen back')}
                    >
                        <span className="vn-stop-sq" />
                    </button>
                </>
            ) : take && (
                <div className="vn-review">
                    <VoiceNotePlayer
                        src={takeUrl}
                        voice={{ durationMs: take.durationMs, waveform: take.waveform }}
                        playerKey="voice-note-review"
                        own
                        variant="review"
                    />
                </div>
            )}

            {phase !== 'error' && (
                <button
                    type="button"
                    className="cl-send-btn"
                    onClick={() => { void onSendClick(); }}
                    disabled={busy || phase === 'starting'}
                    aria-label={phase === 'sending' ? i18n.t('Sending voice message') : i18n.t('Send voice message')}
                    title={phase === 'sending' ? (sendProgress !== null ? i18n.t('Sending… {sendProgress}%', { sendProgress: Math.round(sendProgress) }) : i18n.t('Sending…')) : i18n.t('Send (Enter)')}
                >
                    {phase === 'sending'
                        ? <span className="vn-spin" aria-hidden="true" />
                        : <Send className="cl-ico w-[17px] h-[17px]" style={{ marginRight: 1, marginTop: 1 }} />}
                </button>
            )}
        </div>
    );
};

export default VoiceRecorderBar;
