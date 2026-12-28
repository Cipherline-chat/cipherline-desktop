/**
 * The Ultra celebration's particle layer: crystal shards spiralling in, the burst when the gem lands, a second
 * burst when the card lands, then a slow fall of small diamonds. Every particle is a pure function of the time
 * since the start, so skipping ahead is just a later time.
 */
export const IMPACT_MS = 1300;
export const CARD_MS = 2850;

const HUES = ['#C4B5FD', '#8B5CF6', '#EC4899', '#22D3EE', '#FFFFFF', '#F9A8D4', '#A5F3FC'];

function rng(seed: number): () => number {
    let s = seed;
    return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

interface P { a: number; r: number; size: number; hue: string; k: number; spin: number; delay: number; life: number }

function make(n: number, seed: number): P[] {
    const r = rng(seed);
    return Array.from({ length: n }, () => ({
        a: r() * Math.PI * 2, r: r(), size: r(), hue: HUES[Math.floor(r() * HUES.length)], k: r(), spin: (r() - 0.5) * 9,
        delay: r(), life: r(),
    }));
}

const SHARDS = make(150, 7);
const BURST = make(320, 23);
const BURST2 = make(140, 41);
const RAIN = make(46, 97);

function gem(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, rot: number, color: string, alpha: number): void {
    if (alpha <= 0.01 || s <= 0.2) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -s); ctx.lineTo(s * 0.62, -s * 0.2); ctx.lineTo(0, s); ctx.lineTo(-s * 0.62, -s * 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

function burst(ctx: CanvasRenderingContext2D, list: P[], t: number, cx: number, cy: number, reach: number): void {
    if (t < 0) return;
    for (const p of list) {
        const life = 1100 + p.life * 1600;
        if (t > life) continue;
        // Drag: fast out of the middle, then hanging, then gravity takes it.
        const travel = (1 - Math.exp(-t / 380)) * reach * (0.18 + p.r * 0.95);
        const sec = t / 1000;
        const x = cx + Math.cos(p.a) * travel;
        const y = cy + Math.sin(p.a) * travel * 0.8 + sec * sec * 70 * (0.4 + p.k);
        const fade = 1 - (t / life) ** 2;
        const s = 2 + p.size * p.size * 11;
        if (p.k > 0.62) {
            // streak
            const tail = Math.exp(-t / 380) * reach * 0.16 * (0.4 + p.r);
            ctx.globalAlpha = fade * 0.8;
            ctx.strokeStyle = p.hue;
            ctx.lineWidth = 1 + p.size * 2;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x - Math.cos(p.a) * tail, y - Math.sin(p.a) * tail * 0.8);
            ctx.stroke();
        } else {
            gem(ctx, x, y, s, p.spin * sec, p.hue, fade);
        }
    }
}

export function drawUltraFx(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, cy: number): void {
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const cx = w / 2;
    const diag = Math.hypot(w, h) / 2;

    // Gathering: shards spiral in and vanish into the middle.
    if (t < IMPACT_MS) {
        for (const p of SHARDS) {
            const local = (t - p.delay * 420) / (IMPACT_MS - 420);
            if (local <= 0 || local >= 1) continue;
            const e = local * local * local;
            const dist = diag * (0.35 + p.r * 0.75) * (1 - e);
            const a = p.a + e * 2.6;
            gem(ctx, cx + Math.cos(a) * dist, cy + Math.sin(a) * dist, 3 + p.size * 10, a + p.spin * local, p.hue, Math.min(1, local * 3));
        }
        const k = (t / IMPACT_MS) ** 2;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 40 + k * 170);
        g.addColorStop(0, `rgba(255,255,255,${0.9 * k})`);
        g.addColorStop(0.35, `rgba(167,139,250,${0.55 * k})`);
        g.addColorStop(1, 'rgba(139,92,246,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
    }

    burst(ctx, BURST, t - IMPACT_MS, cx, cy, diag * 0.95);
    burst(ctx, BURST2, t - CARD_MS, cx, cy, diag * 0.6);

    // After: a slow fall of small diamonds.
    if (t > CARD_MS) {
        const fadeIn = Math.min(1, (t - CARD_MS) / 1500);
        for (const p of RAIN) {
            const period = 6000 + p.life * 7000;
            const at = ((t + p.delay * period) % period) / period;
            const x = p.r * w + Math.sin(at * Math.PI * 4 + p.a) * 18;
            const twinkle = 0.55 + 0.45 * Math.sin(t / 240 + p.a * 7);
            gem(ctx, x, at * (h + 40) - 20, 2 + p.size * 6, p.spin * 0.12 * Math.sin(t / 900 + p.a), p.hue, fadeIn * twinkle * 0.45 * Math.sin(at * Math.PI));
        }
    }
    ctx.restore();
}
