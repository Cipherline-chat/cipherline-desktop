import React, { useEffect, useRef } from 'react';
import type { ItemOptions } from '../../../utils/profileCosmetics';
import type { HSL } from '../colour';
import { rng } from '../geometry';
import type { FxEnv, FxProgram } from './engine';
import { FX_AVATAR_SELECTOR, measureAvatar } from './measure';

/** The frame loop for one effect program on one card (policy: engine.ts). */

// ── the component ────────────────────────────────────────────────────────────

const reducedMotion = (): boolean =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

interface Probe { frames: number; ms: number; avgMs: number; maxMs: number; avatar?: { x: number; y: number; r: number } }
const probe = (): Probe | null => {
    const w = window as unknown as { __pcFxProbe?: boolean; __pcFxStats?: Probe };
    if (!w.__pcFxProbe) return null;
    if (!w.__pcFxStats) w.__pcFxStats = { frames: 0, ms: 0, avgMs: 0, maxMs: 0 };
    return w.__pcFxStats;
};

export const EffectCanvas: React.FC<{
    program: FxProgram;
    /** Restart key: the effect id + its options + tint (a change re-seeds the simulation). */
    seed: number;
    tint: HSL;
    opts: ItemOptions;
    image: CanvasImageSource | null;
    imageRound: boolean;
    /** false = stop requesting frames and keep the last one (a resting, non-looping effect). */
    running?: boolean;
}> = ({ program, seed, tint, opts, image, imageRound, running = true }) => {
    const runningRef = useRef(running);
    const syncRef = useRef<() => void>(() => {});
    // `running` flips without re-seeding the simulation: just re-evaluate the loop.
    useEffect(() => { runningRef.current = running; syncRef.current(); }, [running]);
    const ref = useRef<HTMLCanvasElement>(null);
    const overRef = useRef<HTMLCanvasElement>(null);
    const optsKey = JSON.stringify(opts);
    const tintKey = `${tint.h}|${tint.s}|${tint.l}`;

    useEffect(() => {
        const canvas = ref.current;
        const host = canvas?.parentElement ?? null;
        if (!canvas || !host) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        // A `lowRes` program draws into a SMALL visible canvas that CSS stretches
        // to the card: the compositor upscales it on the GPU for free (bilinear),
        // with no full-size blit. Its crisp `after` pass gets its own full-res canvas.
        const over = program.after ? overRef.current : null;
        const octx = over?.getContext('2d') ?? null;
        const card = host.parentElement;
        const root = document.documentElement;
        let env: FxEnv | null = null;
        let state: unknown = null;
        let raf = 0;
        let last = 0;
        let acc = 0;
        let t = 0;
        let visible = true;
        let dpr = 1;
        let scale = 1;
        let sized = '';
        const frameMin = 1 / (program.fps ?? 60) - 0.002;

        const draw = (dt: number) => {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.setTransform(scale, 0, 0, scale, 0, 0);
            if (program.blur) ctx.filter = `blur(${program.blur}px)`;
            program.frame(ctx, state, t, dt, env!);
            ctx.filter = 'none';
            if (over && octx && program.after) {
                octx.setTransform(1, 0, 0, 1, 0, 0);
                octx.clearRect(0, 0, over.width, over.height);
                octx.setTransform(dpr, 0, 0, dpr, 0, 0);
                program.after(octx, state, t, dt, env!);
            }
        };
        let broken = false;
        const render = (dt: number) => {
            if (!env || broken) return;
            const pr = probe();
            const t0 = pr ? performance.now() : 0;
            try {
                draw(dt);
            } catch (e) {
                // A cosmetic must never take the card down: stop, clear, show nothing.
                broken = true;
                cancelAnimationFrame(raf);
                raf = 0;
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                console.warn('[profile effect] stopped:', e);
                return;
            }
            if (pr) {
                const ms = performance.now() - t0;
                pr.frames++; pr.ms += ms; pr.avgMs = pr.ms / pr.frames; pr.maxMs = Math.max(pr.maxMs, ms);
            }
        };

        const setup = () => {
            const w = host.clientWidth, h = host.clientHeight;
            if (w < 2 || h < 2) return false;
            dpr = Math.min(2, window.devicePixelRatio || 1);
            const key = `${w}x${h}@${dpr}`;
            if (key === sized) { remeasure(); return true; }
            sized = key;
            scale = program.lowRes ?? dpr;
            canvas.width = Math.max(1, Math.ceil(w * scale));
            canvas.height = Math.max(1, Math.ceil(h * scale));
            if (over) { over.width = Math.round(w * dpr); over.height = Math.round(h * dpr); }
            const av = measureAvatar(card, w, h);
            env = { w, h, avatar: { x: av.x, y: av.y, r: av.r }, banner: av.banner, tint, opts, image, imageRound, pointer: env?.pointer ?? (program.pointer ? { x: 0, y: 0, active: false } : undefined) };
            const pr = probe();
            if (pr) pr.avatar = env.avatar;
            try { state = program.init(env, rng(seed)); } catch (e) { broken = true; console.warn('[profile effect] stopped:', e); return true; }
            // Pre-roll so a fresh card shows a settled, spread-out field.
            const pre = program.preroll ?? 0;
            t = 0;
            ctx.setTransform(scale, 0, 0, scale, 0, 0);
            try {
                for (let s = 0; s < pre; s += 1 / 30) { t += 1 / 30; program.frame(ctx, state, t, 1 / 30, env); }
            } catch (e) { broken = true; console.warn('[profile effect] stopped:', e); return true; }
            render(0);
            return true;
        };

        /** The avatar moved without the card resizing (data arrived, a font loaded): follow it, in place. */
        function remeasure() {
            if (!env) return;
            const av = measureAvatar(card, env.w, env.h);
            env.avatar.x = av.x; env.avatar.y = av.y; env.avatar.r = av.r; env.banner = av.banner;
        }
        let sinceMeasure = 0;
        const running = () => raf !== 0;
        // Pause only when the WINDOW is not in front (data-cl-window, utils/idleMotion.ts) - never
        // for input idleness (owner rule: a card you are reading keeps playing).
        const shouldRun = () => !broken && runningRef.current && !reducedMotion() && !document.hidden && root.getAttribute('data-cl-window') !== 'inactive' && visible && !!env;
        const loop = (now: number) => {
            raf = requestAnimationFrame(loop);
            const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
            last = now;
            acc += dt;
            if (acc < frameMin) return;
            const step = Math.min(0.05, acc);
            acc = 0;
            t += step;
            // Cheap (layout reads on a clean layout) and catches any shift no observer reports.
            sinceMeasure += step;
            if (sinceMeasure > 1) { sinceMeasure = 0; remeasure(); }
            render(step);
        };
        const sync = () => {
            if (shouldRun()) {
                if (!running()) { last = 0; acc = 0; raf = requestAnimationFrame(loop); }
            } else if (running()) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
        };

        setup();
        sync();
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { if (setup()) sync(); }) : null;
        ro?.observe(host);
        const avEl = card?.querySelector(FX_AVATAR_SELECTOR) as HTMLElement | null;
        if (avEl) ro?.observe(avEl);
        const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(sync) : null;
        mo?.observe(root, { attributes: true, attributeFilter: ['data-cl-window'] });
        syncRef.current = sync;
        const io = typeof IntersectionObserver !== 'undefined'
            ? new IntersectionObserver((es) => { visible = es.some((e) => e.isIntersecting); sync(); })
            : null;
        io?.observe(host);
        document.addEventListener('visibilitychange', sync);
        // Mouse-following programs: the pointer's position relative to this card
        // (window-wide, so the lean starts before the mouse reaches the card).
        // Position only; it never sees a click, a key or what is under the mouse.
        const onPointer = (e: PointerEvent) => {
            if (!env?.pointer || e.pointerType === 'touch') return;
            const r = host.getBoundingClientRect();
            if (r.width < 2) return;
            const hw = r.width / 2, hh = r.height / 2;
            const dx = (e.clientX - (r.left + hw)) / hw, dy = (e.clientY - (r.top + hh)) / hh;
            const clamp = (v: number) => Math.max(-1, Math.min(1, v));
            env.pointer.x = clamp(dx); env.pointer.y = clamp(dy);
            // Near = over the card or within about half a card of it.
            env.pointer.active = Math.abs(dx) < 2 && Math.abs(dy) < 2;
        };
        const onLeave = () => { if (env?.pointer) env.pointer.active = false; };
        if (program.pointer) {
            window.addEventListener('pointermove', onPointer, { passive: true });
            document.documentElement.addEventListener('pointerleave', onLeave);
        }
        const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
        mq?.addEventListener?.('change', sync);
        return () => {
            cancelAnimationFrame(raf);
            raf = 0;
            ro?.disconnect();
            mo?.disconnect();
            io?.disconnect();
            document.removeEventListener('visibilitychange', sync);
            window.removeEventListener('pointermove', onPointer);
            document.documentElement.removeEventListener('pointerleave', onLeave);
            mq?.removeEventListener?.('change', sync);
        };
        // optsKey / tintKey stand in for the objects (a new object with the same content must not restart).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [program, seed, optsKey, tintKey, image, imageRound]);

    return (
        <>
            <canvas ref={ref} aria-hidden="true" style={program.cssBlur ? { filter: `blur(${program.cssBlur}px)` } : undefined} />
            {program.after && <canvas ref={overRef} aria-hidden="true" data-layer="crisp" />}
        </>
    );
};
