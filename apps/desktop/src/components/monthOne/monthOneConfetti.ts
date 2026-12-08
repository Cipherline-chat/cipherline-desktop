/**
 * The Claim burst: paper confetti plus a few tiny Keys, fired from the Claim
 * button across the whole dialog. One canvas, one short loop (~2.8 s), then it
 * clears itself. Pure drawing; never runs under reduced motion (the caller
 * checks).
 */

const COLOURS = ['#25E0C8', '#7FE9DA', '#5E8EE0', '#FFC94D', '#FF8FB1', '#B7A4FF', '#F4F7FF'];
const TAU = Math.PI * 2;

interface Piece {
    x: number; y: number; vx: number; vy: number;
    w: number; h: number; rot: number; spin: number; flip: number; flipV: number;
    c: string; keys: boolean; life: number;
}

function drawKeys(g: CanvasRenderingContext2D, size: number, c: string): void {
    // The mark in miniature: dome + four teeth (eyes are too small to matter here).
    const k = size / 110;
    g.scale(k, k);
    g.translate(-55, -55);
    g.fillStyle = c;
    g.beginPath();
    for (const x of [22.5, 39.8, 57.1, 74.4]) g.roundRect(x, 44, 13, 34, 6.5);
    g.moveTo(21, 48); g.arc(55, 48, 34, Math.PI, 0); g.lineTo(89, 53); g.lineTo(21, 53); g.closePath();
    g.fill();
}

/**
 * Burst from (ox, oy) in canvas CSS px. Returns a stop function. `rand` is
 * injectable for tests.
 */
export function burstConfetti(canvas: HTMLCanvasElement, ox: number, oy: number, rand: () => number = Math.random): () => void {
    const g = canvas.getContext('2d');
    if (!g) return () => {};
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = canvas.clientWidth, H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const pieces: Piece[] = [];
    const N = 150;
    for (let i = 0; i < N; i++) {
        // Mostly up and out, a fan of about 140 degrees.
        const a = -Math.PI / 2 + (rand() - 0.5) * 2.45;
        const v = 420 + rand() * 520;
        const keys = i % 14 === 0;
        pieces.push({
            x: ox + (rand() - 0.5) * 30, y: oy + (rand() - 0.5) * 10,
            vx: Math.cos(a) * v, vy: Math.sin(a) * v,
            w: keys ? 16 : 5 + rand() * 4, h: keys ? 16 : 8 + rand() * 6,
            rot: rand() * TAU, spin: (rand() - 0.5) * 12,
            flip: rand() * TAU, flipV: 6 + rand() * 8,
            c: COLOURS[i % COLOURS.length], keys, life: 2.2 + rand() * 0.8,
        });
    }
    let raf = 0;
    let last = 0;
    let t = 0;
    const step = (now: number) => {
        const dt = last ? Math.min(0.04, (now - last) / 1000) : 1 / 60;
        last = now;
        t += dt;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, W, H);
        let alive = 0;
        for (const p of pieces) {
            if (t > p.life) continue;
            alive++;
            p.vy += 900 * dt;                 // gravity
            const drag = Math.pow(0.12, dt);  // air
            p.vx *= drag; p.vy *= drag;
            p.x += p.vx * dt + Math.sin(t * 3 + p.flip) * 18 * dt;
            p.y += p.vy * dt;
            p.rot += p.spin * dt;
            p.flip += p.flipV * dt;
            const fade = Math.min(1, (p.life - t) / 0.5);
            g.globalAlpha = fade;
            g.save();
            g.translate(p.x, p.y);
            g.rotate(p.rot);
            if (p.keys) {
                drawKeys(g, p.w * (0.6 + 0.4 * Math.abs(Math.cos(p.flip))), p.c);
            } else {
                g.scale(1, Math.cos(p.flip));
                g.fillStyle = p.c;
                g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
            }
            g.restore();
        }
        g.globalAlpha = 1;
        if (alive) raf = requestAnimationFrame(step);
        else { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); raf = 0; }
    };
    raf = requestAnimationFrame(step);
    return () => { if (raf) cancelAnimationFrame(raf); raf = 0; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height); };
}
