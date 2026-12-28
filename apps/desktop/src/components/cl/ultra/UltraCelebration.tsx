/**
 * "You're Ultra": the full-screen moment after buying or upgrading to Ultra (desktop apps and the website's
 * account page). Crystal shards gather, the gem slams in with a flash and shockwaves, then turns into the badge
 * of a holographic member card that spins in; the title, the unlocks and the button follow.
 *
 * Text comes in as props (each caller owns its translations). Esc, "Skip" and a click during the intro work
 * like ProWelcome: a click jumps to the finished frame. Reduced motion shows that frame straight away.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UltraGem } from './UltraGem';
import { UltraIcon } from './UltraIcon';
import { CARD_MS, drawUltraFx } from './fx';
import './ultra-celebration.css';

/** When the button has finished rising. */
export const ULTRA_INTRO_MS = 5200;
const EXIT_MS = 300;
/** The plan's wordmark on the card: a name, not translated. */
const WORDMARK = 'ULTRA';

export interface UltraPerk { icon: React.ReactNode; title: string; detail: string }

export interface UltraCelebrationProps {
    onClose: () => void;
    /** Printed on the card. */
    name: string;
    /** "DEC 2026". */
    since: string;
    title: React.ReactNode;
    subtitle: string;
    perks: ReadonlyArray<UltraPerk>;
    text: { cta: string; skip: string; member: string; since: string };
    mark: string;
    reduced?: boolean;
    /** The caller fills this with "close", for its own Escape handling. */
    closeRef?: React.MutableRefObject<(() => void) | null>;
}

type Phase = 'intro' | 'rest' | 'closing';

export const UltraCelebration: React.FC<UltraCelebrationProps> = ({
    onClose, name, since, title, subtitle, perks, text, mark, reduced = false, closeRef,
}) => {
    const [phase, setPhase] = useState<Phase>(reduced ? 'rest' : 'intro');
    const phaseRef = useRef(phase);
    const go = useCallback((p: Phase) => { phaseRef.current = p; setPhase(p); }, []);
    const rootRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const sceneRef = useRef<HTMLDivElement>(null);
    const ctaRef = useRef<HTMLButtonElement>(null);
    const skipped = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        const back = document.activeElement as HTMLElement | null;
        rootRef.current?.focus({ preventScroll: true });
        return () => {
            if (timer.current) clearTimeout(timer.current);
            if (back?.isConnected) back.focus?.({ preventScroll: true });
        };
    }, []);

    // The particle layer. Skipped entirely with reduced motion, or where there is no canvas.
    useEffect(() => {
        const canvas = canvasRef.current;
        if (reduced || !canvas) return;
        const ctx = canvas.getContext?.('2d');
        if (!ctx) return;
        const start = performance.now();
        let frame = 0;
        const draw = () => {
            const w = window.innerWidth, h = window.innerHeight;
            const dpr = Math.min(2, window.devicePixelRatio || 1);
            if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
                canvas.width = Math.round(w * dpr);
                canvas.height = Math.round(h * dpr);
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const r = sceneRef.current?.getBoundingClientRect();
            drawUltraFx(ctx, w, h, performance.now() - start + skipped.current, r ? r.top + r.height / 2 : h * 0.36);
            frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(frame);
    }, [reduced]);

    useEffect(() => {
        if (phase !== 'intro') return;
        const t = setTimeout(() => go('rest'), ULTRA_INTRO_MS);
        return () => clearTimeout(t);
    }, [phase, go]);

    useEffect(() => {
        if (phase !== 'rest') return;
        const a = document.activeElement;
        if (!a || a === document.body || a === rootRef.current) ctaRef.current?.focus({ preventScroll: true });
    }, [phase]);

    const close = useCallback(() => {
        if (phaseRef.current === 'closing') return;
        go('closing');
        timer.current = setTimeout(onClose, EXIT_MS);
    }, [onClose, go]);
    useEffect(() => {
        if (!closeRef) return;
        closeRef.current = close;
        return () => { closeRef.current = null; };
    }, [close, closeRef]);

    const fastForward = () => {
        const root = rootRef.current;
        if (root && typeof root.getAnimations === 'function') {
            for (const a of root.getAnimations({ subtree: true })) {
                if (a.effect?.getTiming().iterations !== Infinity) { try { a.finish(); } catch { /* already done */ } }
            }
        }
        skipped.current += CARD_MS + 3000;
        go('rest');
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Tab') {
            // Only the dialog's own buttons; there is at most Skip and the button.
            e.preventDefault();
            const items = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('button:not([tabindex="-1"])') ?? []);
            const i = items.indexOf(document.activeElement as HTMLButtonElement);
            items[(i + (e.shiftKey ? items.length - 1 : 1)) % (items.length || 1)]?.focus();
            return;
        }
        if ((e.key === 'Enter' || e.key === ' ') && e.target === rootRef.current) {
            e.preventDefault();
            if (phaseRef.current === 'intro') fastForward(); else close();
        }
    };

    const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (phaseRef.current === 'intro') { fastForward(); return; }
        if (!(e.target as HTMLElement).closest('.ucel-scene, .ucel-title, .ucel-sub, .ucel-perks, button')) close();
    };

    // Pointer tilt of the card, and the foil follows it.
    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const scene = sceneRef.current;
        if (reduced || phaseRef.current !== 'rest' || !scene) return;
        const r = scene.getBoundingClientRect();
        const dx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (window.innerWidth / 2)));
        const dy = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (window.innerHeight / 2)));
        scene.style.setProperty('--ucel-ry', `${(dx * 12).toFixed(2)}deg`);
        scene.style.setProperty('--ucel-rx', `${(-dy * 12).toFixed(2)}deg`);
        scene.style.setProperty('--ucel-foil', `${(50 + dx * 45).toFixed(1)}%`);
    };

    return createPortal(
        <div ref={rootRef} className="ucel" data-phase={phase} data-reduced={reduced ? '' : undefined} role="dialog"
            aria-modal="true" aria-labelledby="ucel-title" aria-describedby="ucel-sub ucel-perks" tabIndex={-1}
            onKeyDown={onKeyDown} onClick={onClick} onPointerMove={onPointerMove}>
            <div className="ucel-veil" aria-hidden="true" />
            <div className="ucel-rays" aria-hidden="true" />
            <div className="ucel-waves" aria-hidden="true"><i className="ucel-wave" /><i className="ucel-wave" /><i className="ucel-wave" /></div>
            <canvas ref={canvasRef} className="ucel-canvas" aria-hidden="true" />
            <div className="ucel-flash" aria-hidden="true" />
            {phase === 'intro' && (
                <button type="button" className="ucel-skip" onClick={(e) => { e.stopPropagation(); close(); }}>{text.skip}</button>
            )}
            <div className="ucel-stage">
                <div className="ucel-scene" ref={sceneRef} aria-hidden="true">
                    <div className="ucel-halo" />
                    <div className="ucel-tilt">
                        <div className="ucel-card">
                            <div className="ucel-card-in">
                                <div className="ucel-card-top">
                                    <div className="ucel-brand"><img src={mark} alt="" draggable={false} />Cipherline</div>
                                    <div className="ucel-medal"><UltraIcon size={24} /></div>
                                </div>
                                <div className="ucel-card-word">{WORDMARK}</div>
                                <div className="ucel-card-bot">
                                    <div><small>{text.member}</small><b>{name}</b></div>
                                    <div><small>{text.since}</small><b>{since}</b></div>
                                </div>
                            </div>
                            <div className="ucel-foil" />
                            <div className="ucel-sheen" />
                        </div>
                    </div>
                    <div className="ucel-gem"><UltraGem /></div>
                </div>
                <h2 id="ucel-title" className="ucel-title">{title}</h2>
                <p id="ucel-sub" className="ucel-sub">{subtitle}</p>
                <ul id="ucel-perks" className="ucel-perks">
                    {perks.map((p, i) => (
                        <li key={p.title} className="ucel-perk" style={{ ['--i' as string]: i }}>
                            {p.icon}
                            <div className="ucel-perk-t">{p.title}</div>
                            <div className="ucel-perk-s">{p.detail}</div>
                        </li>
                    ))}
                </ul>
                <button ref={ctaRef} type="button" className="ucel-cta" tabIndex={phase === 'rest' ? 0 : -1}
                    onClick={(e) => { e.stopPropagation(); close(); }}>{text.cta}</button>
            </div>
        </div>,
        document.body,
    );
};

export default UltraCelebration;
