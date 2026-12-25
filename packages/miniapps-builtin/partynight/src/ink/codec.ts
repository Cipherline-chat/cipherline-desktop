// Drawings as text. Paper is 1024 x 768. A stroke is `s` + colour + size + points; `+` continues the last stroke; `f` fills;
// `x` clears the page. Points: two characters for a short step (-31..31 each way), or `A` + four characters for a jump.
// Twenty points cost about 40 characters, so a whole quarter second of drawing is one event of a few hundred bytes.
export const W = 1024;
export const H = 768;
export const COLOURS = 'abcdefghijkl';
export const SIZES = '1234';
/** Characters one drawing may hold (about 8,000 points), and steps (strokes, fills, clears). */
export const INK_MAX = 16_000;
export const OPS_MAX = 500;

const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const INV: Record<string, number> = Object.fromEntries([...A].map((c, i) => [c, i]));

export type Pt = readonly [number, number];
const clampX = (x: number) => Math.max(0, Math.min(W - 1, Math.round(x)));
const clampY = (y: number) => Math.max(0, Math.min(H - 1, Math.round(y)));
export const snap = (x: number, y: number): Pt => [clampX(x), clampY(y)];

/** `from` is the point before the first one (null: start of a stroke). */
export function encode(points: readonly Pt[], from: Pt | null): string {
  let out = '';
  let prev = from;
  for (const p of points) {
    const dx = prev ? p[0] - prev[0] : 99, dy = prev ? p[1] - prev[1] : 99;
    if (Math.abs(dx) <= 31 && Math.abs(dy) <= 31) out += A[dx + 32] + A[dy + 32];
    else out += 'A' + A[p[0] >> 6] + A[p[0] & 63] + A[p[1] >> 6] + A[p[1] & 63];
    prev = p;
  }
  return out;
}

/** Never throws: a cut or odd string gives the points that can be read. */
export function decode(s: string, from: Pt | null = null): Pt[] {
  const out: Pt[] = [];
  let x = from?.[0] ?? 0, y = from?.[1] ?? 0;
  for (let i = 0; i < s.length;) {
    if (s[i] === 'A') {
      const v = [1, 2, 3, 4].map((k) => INV[s[i + k]]);
      if (v.some((n) => n === undefined)) break;
      x = clampX(v[0] * 64 + v[1]);
      y = clampY(v[2] * 64 + v[3]);
      i += 5;
    } else {
      const dx = INV[s[i]], dy = INV[s[i + 1]];
      if (dx === undefined || dy === undefined) break;
      x = clampX(x + dx - 32);
      y = clampY(y + dy - 32);
      i += 2;
    }
    out.push([x, y]);
  }
  return out;
}

const OP = /^(?:s[a-l][1-4]A[A-Za-z0-9_-]{4,4000}|\+[A-Za-z0-9_-]{2,4000}|f[a-l]A[A-Za-z0-9_-]{4}|x|u)$/;
export const isOp = (v: unknown): v is string => typeof v === 'string' && OP.test(v);

/** Apply steps to a drawing (changes `ops`). Returns the new size; steps beyond the limits are ignored. */
export function addOps(ops: string[], size: number, more: readonly string[]): number {
  for (const o of more) {
    if (o === 'u') { const last = ops.pop(); size -= last?.length ?? 0; continue; }
    if (size + o.length > INK_MAX) continue;
    if (o[0] === '+') {
      if (ops.length && ops[ops.length - 1][0] === 's') { ops[ops.length - 1] += o.slice(1); size += o.length - 1; }
      continue;
    }
    if (ops.length >= OPS_MAX) continue;
    ops.push(o);
    size += o.length;
  }
  return size;
}
export const inkSize = (ops: readonly string[]): number => ops.reduce((n, o) => n + o.length, 0);

/** Nothing to see: a blank page or a stray dot. Such a drawing is not worth keeping, posting or hanging on the wall. */
export function barelyDrawn(ops: readonly string[]): boolean {
  const seen = ops.slice(ops.lastIndexOf('x') + 1);
  if (seen.some((o) => o[0] === 'f')) return false;
  // Asked on every stroke while somebody draws: stop as soon as there is something to see, so a full page costs nothing.
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const o of seen) {
    if (o[0] !== 's') continue;
    for (const [x, y] of decode(o.slice(3))) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 - x0 >= 24 || y1 - y0 >= 24) return false;
  }
  return true;
}
