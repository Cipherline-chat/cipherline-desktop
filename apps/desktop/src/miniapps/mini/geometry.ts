/**
 * Where the small window stands. Pure, so snapping, resizing the window and keeping clear of the message box can be
 * tested without a browser.
 *
 * The place is remembered as fractions of the room there is (`x` from the start side, so it mirrors right to left;
 * `y` from the top), which keeps a window that sits on an edge on that edge at any size.
 */
export interface MiniPlace { x: number; y: number; w: number }
export interface Box { left: number; top: number; width: number; height: number }
export interface Room { width: number; height: number; /** below the window's own title bar */ top: number; rtl: boolean }

export const MINI_W_DEFAULT = 260;
export const MINI_W_MIN = 200;
export const MINI_W_MAX = 420;
export const MARGIN = 12;
/** Above and below the picture: the bar, the button row and the border. */
export const MINI_CHROME_H = 34 + 40 + 2;
/** A drop this close to a second edge goes into the corner. */
const CORNER_PX = 72;

export const DEFAULT_PLACE: MiniPlace = { x: 1, y: 1, w: MINI_W_DEFAULT };

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

export const clampWidth = (w: number, room: Room): number => Math.round(clamp(w, MINI_W_MIN, Math.min(MINI_W_MAX, room.width - 2 * MARGIN)));

/** The picture's height for a window `w` wide: the app's own shape, within limits, and never most of the window. */
export function pictureHeight(w: number, app: { width: number; height: number } | null, room: Room): number {
    const ratio = app && app.width > 0 && app.height > 0 ? app.height / app.width : 0.75;
    return Math.round(clamp((w - 2) * clamp(ratio, 0.56, 1.25), 110, room.height * 0.45));
}

/** The app's page, scaled into the picture and centred: it keeps the size it had. */
export function fitInto(box: Box, app: { width: number; height: number }): { left: number; top: number; scale: number } {
    const scale = Math.min(1, box.width / app.width, box.height / app.height);
    return { left: box.left + (box.width - app.width * scale) / 2, top: box.top + (box.height - app.height * scale) / 2, scale };
}

const span = (room: Room, size: { width: number; height: number }) => ({
    x0: MARGIN, x1: Math.max(MARGIN, room.width - size.width - MARGIN),
    y0: room.top + MARGIN, y1: Math.max(room.top + MARGIN, room.height - size.height - MARGIN),
});

const overlaps = (a: Box, b: Box, gap = 0) =>
    a.left < b.left + b.width + gap && b.left < a.left + a.width + gap && a.top < b.top + b.height + gap && b.top < a.top + a.height + gap;

/**
 * The window's rectangle: its remembered place, moved the shortest way off anything it must not cover (the message
 * box, call controls, notices). Where nothing is free it stays where it was asked to be.
 */
export function placeBox(p: MiniPlace, size: { width: number; height: number }, room: Room, avoid: readonly Box[] = []): Box {
    const s = span(room, size);
    const fx = room.rtl ? 1 - p.x : p.x;
    const want: Box = { left: Math.round(s.x0 + fx * (s.x1 - s.x0)), top: Math.round(s.y0 + p.y * (s.y1 - s.y0)), ...size };
    const gap = 8;
    if (!avoid.some(o => overlaps(want, o, gap - 1))) return want;
    const xs = [want.left, ...avoid.flatMap(o => [o.left - size.width - gap, o.left + o.width + gap])];
    const ys = [want.top, ...avoid.flatMap(o => [o.top - size.height - gap, o.top + o.height + gap])];
    let best: Box | null = null, bestD = Infinity;
    for (const x of xs) for (const y of ys) {
        const c = { ...want, left: Math.round(clamp(x, s.x0, s.x1)), top: Math.round(clamp(y, s.y0, s.y1)) };
        const d = Math.hypot(c.left - want.left, c.top - want.top);
        if (d < bestD && !avoid.some(o => overlaps(c, o, gap - 1))) { best = c; bestD = d; }
    }
    return best ?? want;
}

/** A window let go at `at` settles on the nearest edge, or in the corner when it is near two. */
export function settle(at: { left: number; top: number }, size: { width: number; height: number }, room: Room, w: number): MiniPlace {
    const s = span(room, size);
    const left = clamp(at.left, s.x0, s.x1), top = clamp(at.top, s.y0, s.y1);
    const d = { l: left - s.x0, r: s.x1 - left, t: top - s.y0, b: s.y1 - top };
    let fx = s.x1 > s.x0 ? (left - s.x0) / (s.x1 - s.x0) : 1;
    let fy = s.y1 > s.y0 ? (top - s.y0) / (s.y1 - s.y0) : 1;
    const nearest = Math.min(d.l, d.r, d.t, d.b);
    if (nearest === d.l || d.l <= CORNER_PX) fx = 0;
    else if (nearest === d.r || d.r <= CORNER_PX) fx = 1;
    if (nearest === d.t || d.t <= CORNER_PX) fy = 0;
    else if (nearest === d.b || d.b <= CORNER_PX) fy = 1;
    return { x: room.rtl ? 1 - fx : fx, y: fy, w };
}

/** An arrow key sends the window to that edge. */
export function nudge(p: MiniPlace, key: string, rtl: boolean): MiniPlace | null {
    if (key === 'ArrowUp') return { ...p, y: 0 };
    if (key === 'ArrowDown') return { ...p, y: 1 };
    if (key === 'ArrowLeft') return { ...p, x: rtl ? 1 : 0 };
    if (key === 'ArrowRight') return { ...p, x: rtl ? 0 : 1 };
    return null;
}

export function parsePlace(v: unknown): MiniPlace | null {
    const p = v as Partial<MiniPlace> | null;
    if (!p || typeof p !== 'object') return null;
    const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
    if (!n(p.x) || !n(p.y) || !n(p.w)) return null;
    return { x: clamp(p.x!, 0, 1), y: clamp(p.y!, 0, 1), w: Math.round(clamp(p.w!, MINI_W_MIN, MINI_W_MAX)) };
}
