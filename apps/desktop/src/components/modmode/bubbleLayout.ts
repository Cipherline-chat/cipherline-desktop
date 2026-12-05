/**
 * "Who's posting" layout (pure): one bubble per account, clustered by the channel it posts in most, area ~ post count.
 * Deterministic greedy packing (largest first, each placed at the first free spot on a spiral around its cluster centre),
 * then the whole picture is scaled to fit. No physics, no animation loop: it is computed when the data changes (or never,
 * while frozen), so it costs nothing per frame and respects reduced motion by construction.
 */
import type { Poster } from './raidSignals';

export interface Bubble { userId: string; x: number; y: number; r: number; count: number; channelId: string }
export interface Cluster { channelId: string; x: number; y: number; labelY: number; r: number; /** Width of the cluster's slot, for fitting its label. */ w: number }
export interface BubbleLayout { bubbles: Bubble[]; clusters: Cluster[] }

export const BUBBLE_MAX = 250;

export function bubbleRadius(count: number): number {
    return Math.min(26, 5 + 3.2 * Math.sqrt(Math.max(1, count)));
}

function packCluster(items: readonly Poster[]): Array<{ p: Poster; x: number; y: number; r: number }> {
    const placed: Array<{ p: Poster; x: number; y: number; r: number }> = [];
    for (const p of items) {
        const r = bubbleRadius(p.count);
        if (placed.length === 0) { placed.push({ p, x: 0, y: 0, r }); continue; }
        // Golden-angle spiral search for the first position that overlaps nothing.
        for (let i = 1; i < 4000; i++) {
            const a = i * 2.39996323;
            const d = 1.6 * Math.sqrt(i) * 2.2;
            const x = Math.cos(a) * d, y = Math.sin(a) * d;
            if (placed.every(q => (q.x - x) ** 2 + (q.y - y) ** 2 >= (q.r + r + 1.5) ** 2)) { placed.push({ p, x, y, r }); break; }
        }
    }
    return placed;
}

export function layoutBubbles(posters: readonly Poster[], width: number, height: number): BubbleLayout {
    if (width <= 0 || height <= 0 || posters.length === 0) return { bubbles: [], clusters: [] };
    const top = posters.slice(0, BUBBLE_MAX);
    const byCh = new Map<string, Poster[]>();
    for (const p of top) byCh.set(p.mainChannelId, [...(byCh.get(p.mainChannelId) ?? []), p]);
    const groups = [...byCh].map(([channelId, items]) => {
        const packed = packCluster(items);
        const extent = Math.max(...packed.map(q => Math.hypot(q.x, q.y) + q.r), 10);
        return { channelId, packed, extent, total: items.reduce((a, b) => a + b.count, 0) };
    }).sort((a, b) => b.total - a.total || a.channelId.localeCompare(b.channelId));

    // Lay the clusters out in rows, left to right, in "cluster space" (radius = extent + label room).
    // MIN_SLOT keeps a small cluster's slot wide enough for a readable channel label next to its neighbours.
    const LABEL = 16, GAP = 14, MIN_SLOT = 96;
    const slotW = (g: { extent: number }) => Math.max(2 * g.extent + GAP, MIN_SLOT);
    const aspect = width / height;
    const totalArea = groups.reduce((a, g) => a + slotW(g) * (2 * g.extent + GAP + LABEL), 0);
    const rowWidth = Math.max(...groups.map(slotW), Math.sqrt(totalArea * aspect));
    const pos: Array<{ cx: number; cy: number }> = [];
    let x = 0, y = 0, rowH = 0;
    for (const g of groups) {
        const w = slotW(g), h = 2 * g.extent + GAP + LABEL;
        if (x > 0 && x + w > rowWidth) { x = 0; y += rowH; rowH = 0; }
        pos.push({ cx: x + w / 2, cy: y + LABEL + g.extent + GAP / 2 });
        x += w; rowH = Math.max(rowH, h);
    }
    const spanW = Math.max(...groups.map((g, i) => pos[i].cx + slotW(g) / 2));
    const spanH = y + rowH;
    const pad = 10;
    const s = Math.min((width - 2 * pad) / spanW, (height - 2 * pad - 18) / spanH, 1.6);
    const ox = (width - spanW * s) / 2, oy = pad + Math.max(0, (height - 2 * pad - 18 - spanH * s) / 2);
    const bubbles: Bubble[] = [];
    const clusters: Cluster[] = [];
    groups.forEach((g, i) => {
        const cx = ox + pos[i].cx * s, cy = oy + pos[i].cy * s;
        clusters.push({ channelId: g.channelId, x: cx, y: cy, r: g.extent * s, labelY: cy - g.extent * s - 5, w: slotW(g) * s });
        for (const q of g.packed) bubbles.push({ userId: q.p.userId, x: cx + q.x * s, y: cy + q.y * s, r: Math.max(2.5, q.r * s), count: q.p.count, channelId: g.channelId });
    });
    return { bubbles, clusters };
}

export function hitBubble(bubbles: readonly Bubble[], x: number, y: number): Bubble | null {
    for (let i = bubbles.length - 1; i >= 0; i--) {
        const b = bubbles[i];
        if ((b.x - x) ** 2 + (b.y - y) ** 2 <= (b.r + 2) ** 2) return b;
    }
    return null;
}

export function bubblesInBox(bubbles: readonly Bubble[], x0: number, y0: number, x1: number, y1: number): string[] {
    const lx = Math.min(x0, x1), hx = Math.max(x0, x1), ly = Math.min(y0, y1), hy = Math.max(y0, y1);
    return bubbles.filter(b => b.x >= lx && b.x <= hx && b.y >= ly && b.y <= hy).map(b => b.userId);
}
