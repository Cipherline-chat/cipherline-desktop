/**
 * The Christmas profile effects (season `winter-2026`): Santa's sleigh over a
 * snowy rooftop line, and wrapping paper. Same contract as programs.ts - card
 * CSS pixels, continuous, and faint over the text column.
 */
import { WRAPPING_PAPERS } from '../../../utils/profileCosmetics';
import { lvl, sprite, type FxEnv, type FxProgram } from './engine';

const TAU = Math.PI * 2;
type G = CanvasRenderingContext2D;

// ── Santa's sleigh ───────────────────────────────────────────────────────────

interface Snow { x: number; y: number; r: number; v: number; ph: number }
interface Sleigh { snow: Snow[]; stars: Array<{ x: number; y: number; ph: number }> }

/** Seconds for one pass, and where in the pass the preroll (the still frame) lands. */
const PASS = 13;
const PREROLL = 2;
const STILL_AT = 0.52;

/** Sleigh, Santa and four reindeer facing right, drawn once in a 200x60 box. */
function teamSprite(): HTMLCanvasElement {
    return sprite('xmas-team', 400, 120, (g) => {
        g.scale(2, 2);
        const fill = (c: string, path: () => void) => { g.fillStyle = c; g.beginPath(); path(); g.fill(); };
        const line = (c: string, w: number, path: () => void) => { g.strokeStyle = c; g.lineWidth = w; g.lineCap = 'round'; g.beginPath(); path(); g.stroke(); };
        // Reins.
        line('rgba(255,214,120,.9)', 0.8, () => { g.moveTo(40, 30); g.quadraticCurveTo(90, 38, 182, 25); });
        // Reindeer, back to front.
        for (let i = 0; i < 4; i++) {
            const x = 76 + i * 31, y = 29 - i * 1.6, kick = i % 2 ? 1 : -1;
            line('#8A5A36', 2, () => {
                g.moveTo(x - 6, y + 3); g.lineTo(x - 12, y + 9 + kick); g.lineTo(x - 15, y + 8 + kick);
                g.moveTo(x - 3, y + 4); g.lineTo(x - 5, y + 11 - kick);
                g.moveTo(x + 6, y + 3); g.lineTo(x + 12, y + 7 - kick); g.lineTo(x + 11, y + 12 - kick);
                g.moveTo(x + 8, y + 2); g.lineTo(x + 16, y + 4 + kick);
            });
            fill('#A8744A', () => g.ellipse(x, y, 10.5, 5.2, -0.08, 0, TAU));
            line('#A8744A', 4.6, () => { g.moveTo(x + 7, y - 2); g.lineTo(x + 12, y - 9); });
            fill('#B98458', () => g.ellipse(x + 14, y - 10, 4.6, 3, 0.25, 0, TAU));
            line('#E6C9A0', 1.1, () => {
                g.moveTo(x + 11.5, y - 12.5); g.lineTo(x + 9, y - 20); g.lineTo(x + 5.5, y - 21);
                g.moveTo(x + 9.8, y - 17.5); g.lineTo(x + 13, y - 20);
                g.moveTo(x + 13.5, y - 12.8); g.lineTo(x + 14.5, y - 18);
            });
            fill('#FFF4E0', () => g.arc(x - 10, y - 2.6, 1.9, 0, TAU));
            fill('#1A1210', () => g.arc(x + 15, y - 11, 0.8, 0, TAU));
            if (i === 3) {
                const nose = g.createRadialGradient(x + 18.4, y - 9.4, 0, x + 18.4, y - 9.4, 7);
                nose.addColorStop(0, 'rgba(255,80,70,.95)'); nose.addColorStop(1, 'rgba(255,80,70,0)');
                g.fillStyle = nose; g.fillRect(x + 11, y - 17, 15, 15);
                fill('#FF4B45', () => g.arc(x + 18.4, y - 9.4, 1.8, 0, TAU));
            } else fill('#3A241A', () => g.arc(x + 18.4, y - 9.4, 1.3, 0, TAU));
        }
        // Sack of presents at the back of the sleigh.
        fill('#6E8B4E', () => { g.moveTo(10, 30); g.bezierCurveTo(2, 18, 12, 10, 18, 13); g.bezierCurveTo(26, 8, 32, 20, 26, 30); });
        fill('#FFC94D', () => g.rect(17, 9, 7, 7));
        fill('#4FB6E8', () => g.rect(11, 13, 6, 6));
        line('#E5383B', 1.2, () => { g.moveTo(20.5, 9); g.lineTo(20.5, 16); g.moveTo(17, 12.5); g.lineTo(24, 12.5); });
        // Santa.
        fill('#D62F33', () => { g.moveTo(26, 33); g.bezierCurveTo(24, 18, 40, 16, 43, 33); });
        line('#D62F33', 4.4, () => { g.moveTo(35, 24); g.lineTo(43, 29); });
        fill('#FFF', () => g.arc(43.6, 29.4, 2.3, 0, TAU));
        fill('#F2C4A0', () => g.arc(35, 16, 4.6, 0, TAU));
        fill('#FFF', () => { g.moveTo(30.6, 17); g.quadraticCurveTo(36, 29, 40.4, 17); g.quadraticCurveTo(36, 19.6, 30.6, 17); });
        fill('#D62F33', () => { g.moveTo(30, 13.4); g.quadraticCurveTo(35, 2, 25, 6); g.quadraticCurveTo(33, 4.6, 40, 13.4); });
        line('#FFF', 2.4, () => { g.moveTo(30.4, 13); g.lineTo(40, 13); });
        fill('#FFF', () => g.arc(24.6, 6.4, 2.2, 0, TAU));
        // Sleigh body and runner.
        fill('#B3202A', () => {
            g.moveTo(3, 24); g.bezierCurveTo(9, 27, 11, 30, 18, 30); g.lineTo(46, 30); g.bezierCurveTo(52, 30, 54, 26, 58, 24);
            g.bezierCurveTo(58, 38, 50, 43, 40, 43); g.lineTo(18, 43); g.bezierCurveTo(8, 43, 4, 36, 3, 24);
        });
        line('#FFD36B', 1.6, () => { g.moveTo(5, 27); g.bezierCurveTo(9, 33, 12, 34, 20, 34); g.lineTo(46, 34); g.quadraticCurveTo(53, 33, 56, 28); });
        line('#FFD36B', 2, () => {
            g.moveTo(14, 50); g.lineTo(50, 50); g.bezierCurveTo(62, 50, 64, 42, 58, 40);
            g.moveTo(20, 43); g.lineTo(18, 50); g.moveTo(40, 43); g.lineTo(42, 50);
        });
    });
}

/** One rolling snow drift with two small snowy pines, pre-drawn to tile the bottom edge. */
function driftSprite(w: number): HTMLCanvasElement {
    return sprite(`xmas-drift|${w}`, w, 70, (g) => {
        const hill = (base: number, amp: number, ph: number, colour: string) => {
            g.fillStyle = colour;
            g.beginPath();
            g.moveTo(0, 70);
            for (let x = 0; x <= w; x += 6) g.lineTo(x, base + Math.sin((x / w) * TAU * 1.5 + ph) * amp);
            g.lineTo(w, 70);
            g.fill();
        };
        const pine = (x: number, y: number, s: number) => {
            for (let i = 0; i < 3; i++) {
                const top = y - s * (1.9 - i * 0.5), half = s * (0.42 + i * 0.16);
                g.fillStyle = '#1F6B48';
                g.beginPath(); g.moveTo(x, top); g.lineTo(x + half, top + s * 0.75); g.lineTo(x - half, top + s * 0.75); g.fill();
                g.fillStyle = 'rgba(240,248,255,.85)';
                g.beginPath(); g.moveTo(x, top); g.lineTo(x + half * 0.42, top + s * 0.32); g.lineTo(x - half * 0.42, top + s * 0.32); g.fill();
            }
        };
        hill(46, 6, 0.6, 'rgba(168,196,232,.5)');
        pine(w * 0.8, 52, 17);
        pine(w * 0.9, 56, 12);
        hill(58, 5, 3.4, 'rgba(236,244,255,.82)');
    });
}

const santaSleigh: FxProgram<Sleigh> = {
    stock: '#FFE9A8',
    blend: 'normal',
    preroll: PREROLL,
    init(env, rand) {
        const n = Math.round(lvl(env.opts.n, 26, 48, 80) * Math.min(1.6, (env.w * env.h) / (340 * 470)));
        return {
            snow: Array.from({ length: n }, () => ({ x: rand() * env.w, y: rand() * env.h, r: 0.7 + rand() * 1.9, v: 9 + rand() * 20, ph: rand() * TAU })),
            stars: Array.from({ length: 14 }, () => ({ x: rand() * env.w, y: rand() * env.banner, ph: rand() * TAU })),
        };
    },
    frame(g, s, t, dt, env) {
        const sky = Math.max(env.banner, 90);
        // Night over the banner, fading out before the text.
        const night = g.createLinearGradient(0, 0, 0, sky * 1.35);
        night.addColorStop(0, 'rgba(10,22,58,.72)'); night.addColorStop(0.7, 'rgba(16,34,78,.4)'); night.addColorStop(1, 'rgba(16,34,78,0)');
        g.fillStyle = night;
        g.fillRect(0, 0, env.w, sky * 1.35);
        for (const st of s.stars) {
            g.globalAlpha = 0.35 + 0.4 * Math.sin(t * 1.4 + st.ph) ** 2;
            g.fillStyle = '#FFF';
            g.fillRect(st.x, st.y, 1.6, 1.6);
        }
        // The moon.
        const mx = env.w * 0.77, my = sky * 0.42, mr = Math.min(30, sky * 0.3);
        g.globalAlpha = 1;
        const halo = g.createRadialGradient(mx, my, mr * 0.6, mx, my, mr * 2.4);
        halo.addColorStop(0, 'rgba(255,238,190,.35)'); halo.addColorStop(1, 'rgba(255,238,190,0)');
        g.fillStyle = halo;
        g.fillRect(mx - mr * 2.4, my - mr * 2.4, mr * 4.8, mr * 4.8);
        g.fillStyle = '#FFEFBE';
        g.beginPath(); g.arc(mx, my, mr, 0, TAU); g.fill();

        // The team: left to right across the banner, rising a little.
        const tw = Math.min(230, env.w * 0.68), th = tw * 0.3;
        const u = ((((t - PREROLL) / PASS) * lvl(env.opts.s, 0.7, 1, 1.4) + STILL_AT) % 1 + 1) % 1;
        const x = -tw + u * (env.w + tw * 1.15);
        const y = sky * 0.56 - u * sky * 0.3 + Math.sin(t * 2.6) * 2.5 - th * 0.4;
        // Magic dust behind the runners.
        for (let i = 0; i < 16; i++) {
            const q = i / 16;
            g.globalAlpha = (1 - q) * (0.55 + 0.45 * Math.sin(t * 7 + i * 1.7) ** 2) * 0.9;
            g.fillStyle = i % 3 ? '#FFD36B' : '#FFFFFF';
            const sz = 2.6 * (1 - q) + 0.6;
            g.fillRect(x - q * tw * 0.55, y + th * 0.72 + q * 16 + Math.sin(t * 3 + i * 2.1) * 4 * q, sz, sz);
        }
        g.globalAlpha = 1;
        g.drawImage(teamSprite(), x, y, tw, th);

        g.drawImage(driftSprite(Math.ceil(env.w)), 0, env.h - 70);
        g.fillStyle = '#F4F9FF';
        for (const f of s.snow) {
            f.y += f.v * dt;
            if (f.y > env.h + 3) { f.y = -3; f.x = (f.x + 97.7) % env.w; }
            g.globalAlpha = 0.28 + f.r * 0.22;
            g.beginPath(); g.arc(f.x + Math.sin(t * 0.7 + f.ph) * 9, f.y, f.r, 0, TAU); g.fill();
        }
        g.globalAlpha = 1;
    },
};

// ── Wrapping paper ───────────────────────────────────────────────────────────

const TILE = 72;

function tree(g: G, x: number, y: number, s: number, colour: string): void {
    g.fillStyle = colour;
    for (let i = 0; i < 3; i++) {
        const top = y - s + i * s * 0.42, half = s * (0.34 + i * 0.16);
        g.beginPath(); g.moveTo(x, top); g.lineTo(x + half, top + s * 0.68); g.lineTo(x - half, top + s * 0.68); g.fill();
    }
    g.fillStyle = '#C79A5B';
    g.fillRect(x - s * 0.09, y + s * 0.5, s * 0.18, s * 0.28);
}

function star(g: G, x: number, y: number, r: number, colour: string): void {
    g.fillStyle = colour;
    g.beginPath();
    for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU - Math.PI / 2, rr = i % 2 ? r * 0.45 : r;
        g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    g.fill();
}

/** One seamless tile of the chosen paper (0 candy stripe, 1 trees, 2 stars). */
function paperTile(kind: number): HTMLCanvasElement {
    return sprite(`xmas-paper|${kind}`, TILE, TILE, (g) => {
        g.fillStyle = kind === 0 ? '#C8262E' : kind === 1 ? '#165C3C' : '#1B2E63';
        g.fillRect(0, 0, TILE, TILE);
        if (kind === 0) {
            g.strokeStyle = '#FFF6EE';
            for (const [offset, width] of [[0, 14], [24, 4]]) {
                g.lineWidth = width;
                for (let k = -2; k <= 2; k++) {
                    g.beginPath(); g.moveTo(k * TILE + offset, TILE); g.lineTo(k * TILE + offset + TILE, 0); g.stroke();
                }
            }
        } else if (kind === 1) {
            tree(g, 18, 20, 15, '#8FD3A4');
            tree(g, 54, 56, 15, '#F4EFE2');
            for (const [x, y] of [[52, 16], [16, 54], [36, 37]]) { g.fillStyle = '#E5383B'; g.beginPath(); g.arc(x, y, 3, 0, TAU); g.fill(); }
        } else {
            star(g, 18, 18, 10, '#FFD36B');
            star(g, 54, 54, 7, '#F4F7FF');
            for (const [x, y] of [[52, 14], [62, 30], [12, 52], [30, 62], [38, 34]]) { g.fillStyle = 'rgba(244,247,255,.8)'; g.beginPath(); g.arc(x, y, 1.6, 0, TAU); g.fill(); }
        }
    });
}

/** A satin band: a flat colour with a lit edge and a shaded edge. */
function band(g: G, x: number, y: number, w: number, h: number): void {
    const across = w < h;
    const grad = across ? g.createLinearGradient(x, 0, x + w, 0) : g.createLinearGradient(0, y, 0, y + h);
    grad.addColorStop(0, '#B57A1E'); grad.addColorStop(0.3, '#FFE29A'); grad.addColorStop(0.6, '#F2BC4A'); grad.addColorStop(1, '#A86E18');
    g.fillStyle = grad;
    g.fillRect(x, y, w, h);
}

function bow(g: G, x: number, y: number, s: number): void {
    const loop = (dir: number) => {
        g.beginPath();
        g.moveTo(x, y);
        g.bezierCurveTo(x + dir * s * 0.5, y - s * 1.05, x + dir * s * 1.55, y - s * 0.65, x + dir * s * 1.2, y - s * 0.05);
        g.bezierCurveTo(x + dir * s * 0.9, y + s * 0.42, x + dir * s * 0.3, y + s * 0.2, x, y);
        g.fill();
    };
    const tail = (dir: number) => {
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + dir * s * 0.95, y + s * 1.25); g.lineTo(x + dir * s * 0.55, y + s * 1.1); g.lineTo(x + dir * s * 0.3, y + s * 1.45);
        g.fill();
    };
    g.fillStyle = '#D9981F'; tail(-1); tail(1);
    g.fillStyle = '#F7C552'; loop(-1); loop(1);
    g.fillStyle = 'rgba(160,100,20,.55)';
    for (const d of [-1, 1]) { g.beginPath(); g.ellipse(x + d * s * 0.66, y - s * 0.2, s * 0.34, s * 0.17, d * -0.35, 0, TAU); g.fill(); }
    g.fillStyle = '#FFDD8A';
    g.beginPath(); g.ellipse(x, y, s * 0.3, s * 0.26, 0, 0, TAU); g.fill();
}

const wrappingPaper: FxProgram<null> = {
    stock: '#FFD36B',
    blend: 'normal',
    fps: 30,
    preroll: 0.1,
    init: () => null,
    frame(g, _s, t, _dt, env: FxEnv) {
        const tile = paperTile(Math.max(0, Math.min(WRAPPING_PAPERS.length - 1, env.opts.c ?? 0)));
        const banner = Math.max(env.banner, 90);
        const paper = (from: number, to: number, alpha: number) => {
            g.save();
            g.beginPath(); g.rect(0, from, env.w, to - from); g.clip();
            g.globalAlpha = alpha;
            for (let y = 0; y < to; y += TILE) for (let x = 0; x < env.w; x += TILE) g.drawImage(tile, x, y, TILE, TILE);
            g.restore();
        };
        // Bright on the banner, a faint print behind the text.
        paper(0, banner, 0.82);
        paper(banner, env.h, 0.15);
        const rx = env.w * 0.76;
        g.globalAlpha = 0.95;
        band(g, rx - 9, 0, 18, banner);
        band(g, 0, banner - 9, env.w, 14);
        g.globalAlpha = 0.28;
        band(g, rx - 9, banner + 5, 18, env.h - banner - 5);
        g.globalAlpha = 1;
        // A slow sheen across the ribbon.
        const sweep = ((t / 6) % 1) * (env.w + 160) - 80;
        const sheen = g.createLinearGradient(sweep - 40, 0, sweep + 40, 30);
        sheen.addColorStop(0, 'rgba(255,255,255,0)'); sheen.addColorStop(0.5, 'rgba(255,255,255,.28)'); sheen.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = sheen;
        g.fillRect(0, 0, env.w, banner);
        bow(g, rx, banner - 2, 26);
    },
};

export const HOLIDAY_EFFECTS: Readonly<Record<string, FxProgram<any>>> = { // eslint-disable-line @typescript-eslint/no-explicit-any -- as EFFECT_PROGRAMS
    'santa-sleigh': santaSleigh,
    'wrapping-paper': wrappingPaper,
};
