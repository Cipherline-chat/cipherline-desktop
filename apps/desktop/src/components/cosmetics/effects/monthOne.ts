/**
 * "Month One": the one-month anniversary effect (season month-one-2026).
 *
 * Keys (the Cipherline mark) tiled in three depth layers that lean toward the
 * mouse: the far layer barely moves, the near one moves most, so the card
 * reads as a window onto a deep wall of Keys. With no mouse nearby (another
 * member's card on screen, a still preview) the wall sways on slow noise, so
 * it is never static and never shows a loop seam.
 *
 *   far   small solid marks, dim, densest
 *   mid   outlined marks, a little brighter
 *   near  a few large Keys, some in party hats, with a soft glow; every few
 *         seconds a diagonal glint runs across them
 *
 * Readability: like every program, peak alpha drops once a tile is below the
 * avatar (the name / bio column).
 *
 * The art is the brand mark itself (assets/cipherline-mark.svg, 110x90): four
 * rounded teeth, a dome and two ^^ eyes. Eyes are cut OUT of the sprite, so
 * they show the card through them in any blend mode.
 */
import { shade, type HSL } from '../colour';
import { lvl, sprite, glowSprite, type FxEnv, type FxProgram } from './engine';
import { simplex3 } from './noise';

const MARK_W = 110;
const MARK_H = 90;
const TEETH_X = [22.5, 39.8, 57.1, 74.4];
const DOME = 'M21 48 A34 34 0 0 1 89 48 L89 53 L21 53 Z';
const EYE_L = 'M33.5 40 l3.75 -5 l3.75 5 l3.75 -5 l3.75 5';
const EYE_R = 'M61.5 40 l3.75 -5 l3.75 5 l3.75 -5 l3.75 5';
const HAT = 'M44 22 L55 -6 L66 22 Z';

type Style = 'solid' | 'outline' | 'party';

/** Trace the mark into `g` at the current transform (mark units). */
function traceMark(g: CanvasRenderingContext2D): void {
    g.beginPath();
    for (const x of TEETH_X) g.roundRect(x, 44, 13, 34, 6.5);
    g.closePath();
}

/** The mark as a sprite: `px` wide, in `c`. Party = solid plus a hat and a pom. */
function markSprite(c: HSL, px: number, style: Style): HTMLCanvasElement {
    const pad = style === 'party' ? 0.42 : 0.08;
    const w = Math.ceil(px * (1 + 0.16));
    const h = Math.ceil(px * (MARK_H / MARK_W) * (1 + pad));
    const key = `month-one|${style}|${c.h.toFixed(0)}|${c.s.toFixed(0)}|${c.l.toFixed(0)}|${px}`;
    return sprite(key, w, h, (g) => {
        const k = px / MARK_W;
        g.translate(px * 0.08, h - MARK_H * k - px * 0.04);
        g.scale(k, k);
        const body = shade(c, style === 'outline' ? 14 : 6, 1);
        if (style === 'outline') {
            g.strokeStyle = body;
            g.lineWidth = 4.5;
            traceMark(g);
            g.stroke();
            g.stroke(new Path2D(DOME));
        } else {
            g.fillStyle = body;
            traceMark(g);
            g.fill();
            g.fill(new Path2D(DOME));
        }
        // ^^ eyes, cut out (outline style draws them as strokes instead).
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.lineWidth = 4.5;
        if (style === 'outline') {
            g.strokeStyle = body;
        } else {
            g.globalCompositeOperation = 'destination-out';
            g.strokeStyle = '#000';
        }
        g.stroke(new Path2D(EYE_L));
        g.stroke(new Path2D(EYE_R));
        g.globalCompositeOperation = 'source-over';
        if (style === 'party') {
            // A hat, tipped a little, in a contrasting hue, with stripes and a pom.
            g.save();
            g.translate(55, 22);
            g.rotate(-0.18);
            g.translate(-55, -22);
            const hat = { h: (c.h + 150) % 360, s: Math.max(70, c.s), l: 62 };
            g.fillStyle = shade(hat, 0, 1);
            g.fill(new Path2D(HAT));
            g.strokeStyle = 'rgba(255,255,255,.85)';
            g.lineWidth = 3;
            g.beginPath(); g.moveTo(49, 10); g.lineTo(61, 12); g.moveTo(46.5, 16.5); g.lineTo(63.5, 19); g.stroke();
            g.fillStyle = '#FFE58A';
            g.beginPath(); g.arc(55, -7, 5, 0, Math.PI * 2); g.fill();
            g.restore();
        }
    });
}

interface Tile { x: number; y: number; rot: number; style: Style; ph: number; size: number }
interface Layer { tiles: Tile[]; depth: number; alpha: number; cellW: number; cellH: number; spanW: number; spanH: number; drift: number }
interface MonthOne { layers: Layer[]; n3: ReturnType<typeof simplex3>; px: number; py: number; vx: number; vy: number; glintAt: number }

/** A staggered grid wider than the card (so a lean never shows an edge). */
function layer(env: FxEnv, rand: () => number, cell: number, size: number, depth: number, alpha: number, style: (i: number) => Style, drift: number): Layer {
    const margin = 60 * depth + size;
    const cols = Math.ceil((env.w + margin * 2) / cell) + 1;
    const rows = Math.ceil((env.h + margin * 2) / (cell * 0.86)) + 1;
    const cellH = cell * 0.86;
    const tiles: Tile[] = [];
    let i = 0;
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            tiles.push({
                x: c * cell + (r % 2 ? cell / 2 : 0) + (rand() - 0.5) * cell * 0.18,
                y: r * cellH + (rand() - 0.5) * cellH * 0.18,
                rot: (rand() - 0.5) * 0.5,
                style: style(i++),
                ph: rand() * Math.PI * 2,
                size,
            });
        }
    }
    return { tiles, depth, alpha, cellW: cell, cellH, spanW: cols * cell, spanH: rows * cellH, drift };
}

const wrap = (v: number, span: number) => ((v % span) + span) % span;

export const monthOne: FxProgram<MonthOne> = {
    stock: '#25E0C8',
    pointer: true,
    init(env, rand) {
        const d = lvl(env.opts.n, 1.25, 1, 0.82);
        return {
            n3: simplex3(1114),
            px: 0, py: 0, vx: 0, vy: 0,
            glintAt: 1.4,
            layers: [
                layer(env, rand, Math.round(38 * d), 16, 0.25, 0.20, () => 'solid', 5),
                layer(env, rand, Math.round(64 * d), 26, 0.6, 0.34, () => 'outline', 8),
                layer(env, rand, Math.round(112 * d), 44, 1, 0.66, (i) => (i % 3 === 1 ? 'party' : 'solid'), 11),
            ],
        };
    },
    frame(g, s, t, dt, env) {
        // Where to lean: the pointer (-1..1 around the card's centre) when one is
        // near; otherwise a slow wander. A critically damped follow (no overshoot).
        const p = env.pointer;
        const tx = p?.active ? p.x : s.n3(t * 0.05, 0.3, 0) * 0.55;
        const ty = p?.active ? p.y : s.n3(0.7, t * 0.05, 4) * 0.45;
        const k = 9;
        const ax = k * k * (tx - s.px) - 2 * k * s.vx;
        const ay = k * k * (ty - s.py) - 2 * k * s.vy;
        s.vx += ax * dt; s.vy += ay * dt;
        s.px += s.vx * dt; s.py += s.vy * dt;

        const textTop = env.avatar.y + env.avatar.r;
        // The glint: a soft diagonal band that crosses the card every ~6 s.
        if (t > s.glintAt + 2.2) s.glintAt = t + 3.5 + (Math.sin(t * 1.7) * 0.5 + 0.5) * 2;
        const gu = (t - s.glintAt) / 1.6;
        const glintPos = gu >= 0 && gu <= 1 ? -0.2 + gu * 1.4 : null;
        const glow = glowSprite(env.tint, 64, 0.1, 18);

        for (const L of s.layers) {
            const lean = 46 * L.depth;
            const ox = -s.px * lean + t * L.drift;
            const oy = -s.py * lean * 0.8 + t * L.drift * 0.55;
            const margin = 60 * L.depth + L.tiles[0].size;
            for (const tile of L.tiles) {
                const x = wrap(tile.x + ox, L.spanW) - margin;
                const y = wrap(tile.y + oy, L.spanH) - margin;
                const half = tile.size * 0.6;
                if (x < -half * 2 || x > env.w + half * 2 || y < -half * 2 || y > env.h + half * 2) continue;
                // Quieter over the text column; a gentle breath per tile.
                const below = y - textTop;
                const quiet = below <= 0 ? 1 : Math.max(0.3, 1 - below / 90);
                const breath = 0.82 + 0.18 * Math.sin(t * 0.9 + tile.ph);
                let a = L.alpha * quiet * breath;
                if (glintPos !== null && L.depth === 1) {
                    const along = (x / env.w + y / env.h) / 2;
                    const hit = Math.max(0, 1 - Math.abs(along - glintPos) / 0.12);
                    a = Math.min(1, a + hit * 0.45);
                    if (hit > 0.05) {
                        g.globalAlpha = hit * 0.5 * quiet;
                        g.drawImage(glow, x - tile.size, y - tile.size, tile.size * 2, tile.size * 2);
                    }
                }
                const spr = markSprite(env.tint, tile.size, tile.style);
                const rot = tile.rot + s.px * 0.12 * L.depth + Math.sin(t * 0.6 + tile.ph) * 0.05;
                g.globalAlpha = a;
                g.save();
                g.translate(x, y);
                g.rotate(rot);
                g.drawImage(spr, -spr.width / 2, -spr.height / 2);
                g.restore();
            }
        }
        g.globalAlpha = 1;
    },
};
