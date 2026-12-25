// The sheet of paper: draws steps (codec.ts) on a canvas, at once for the person drawing, smoothed out for everyone else.
//
// Fills must come out the same on every device. The canvas cannot be trusted for that: each device smooths edges its own way, and one
// lighter pixel lets the paint run out. So a second, coarse picture (512 x 384 numbers) is kept with plain arithmetic, the paint runs
// in that one, and the result is put UNDER the lines on the canvas, where the smooth edges hide the coarse ones.
import { COLOURS, decode, H, SIZES, W, type Pt } from './codec';

/** Names are read out by screen readers and shown on hover; the last one is the eraser. */
export const PALETTE: ReadonlyArray<{ name: string; hex: string }> = [
  { name: 'Ink', hex: '#1B2340' }, { name: 'Gray', hex: '#8C93A8' }, { name: 'Brown', hex: '#8A5632' }, { name: 'Red', hex: '#E5383B' },
  { name: 'Orange', hex: '#F58A1F' }, { name: 'Yellow', hex: '#FFCF33' }, { name: 'Light green', hex: '#7DCB5B' }, { name: 'Green', hex: '#1E8449' },
  { name: 'Sky blue', hex: '#63C5F2' }, { name: 'Blue', hex: '#2E5FD9' }, { name: 'Purple', hex: '#8E4EC6' }, { name: 'Eraser', hex: '#FFFDF7' },
];
export const ERASER = COLOURS[11];
/** Pen widths in paper units. */
export const WIDTHS = [7, 17, 42, 70];

const CW = W / 2, CH = H / 2;
const EMPTY = 0;

interface Pen { colour: number; width: number; pts: Pt[]; drawn: number }

export class Sheet {
  private readonly g: CanvasRenderingContext2D;
  private cells = new Uint8Array(CW * CH);
  /** What is on the canvas now. */
  private ops: string[] = [];
  private pen: Pen | null = null;
  // Playback: what should be there in the end, and how far the last stroke has come.
  private goal: string[] = [];
  private raf = 0;
  private lastT = 0;
  private budget = 0;

  /** The coarse picture (`cells`) is being kept. A picture that is only shown needs it for a fill and for nothing else. */
  private coarse = true;

  private readonly shown: boolean;

  constructor(canvas: HTMLCanvasElement, scale = 1, shown = false) {
    this.shown = shown;
    canvas.width = Math.round(W * scale);
    canvas.height = Math.round(H * scale);
    this.g = canvas.getContext('2d')!;
    this.g.lineCap = 'round';
    this.g.lineJoin = 'round';
    this.g.setTransform(scale, 0, 0, scale, 0, 0);
  }

  destroy(): void { cancelAnimationFrame(this.raf); this.raf = 0; }

  // ------------------------------------------------------------------------------------------------ whole drawings

  /** Everything, now. */
  set(ops: readonly string[]): void {
    this.destroy();
    this.coarse = !this.shown || ops.some((o) => o[0] === 'f');
    this.goal = [...ops];
    this.wipe();
    this.ops = [];
    this.pen = null;
    for (const o of ops) this.step(o);
  }

  /** Everything, but lines that are new grow in like they were drawn. */
  play(ops: readonly string[]): void {
    const same = this.prefix(ops);
    // A first fill in a picture that was only being shown: paint it again, this time with the coarse picture.
    if (!same || (!this.coarse && ops.some((o) => o[0] === 'f'))) return this.set(ops);
    this.goal = [...ops];
    if (this.behind() > 700) return this.set(ops); // joined late or was asleep: no film, just the picture
    if (!this.raf && this.behind() > 0) { this.lastT = performance.now(); this.budget = 0; this.raf = requestAnimationFrame(this.frame); }
  }

  /** Is what I have drawn the beginning of `ops`? */
  private prefix(ops: readonly string[]): boolean {
    const n = this.ops.length;
    if (n > ops.length) return false;
    for (let i = 0; i < n - 1; i++) if (this.ops[i] !== ops[i]) return false;
    return n === 0 || ops[n - 1].startsWith(this.ops[n - 1]);
  }
  private behind(): number {
    let n = 0;
    for (let i = Math.max(0, this.ops.length - 1); i < this.goal.length; i++) n += i === this.ops.length - 1 ? (this.goal[i].length - this.ops[i].length) / 2 : 1 + this.goal[i].length / 2;
    return n;
  }
  private frame = (t: number): void => {
    this.raf = 0;
    const dt = Math.min(100, t - this.lastT);
    this.lastT = t;
    // A packet holds a quarter of a second of drawing; spend about that long on it.
    this.budget += Math.max(0.6, (this.behind() * dt) / 230);
    while (this.budget >= 1) {
      const i = this.ops.length - 1;
      const cur = i >= 0 ? this.ops[i] : '', to = i >= 0 ? this.goal[i] : '';
      if (i >= 0 && to.length > cur.length) {
        const size = to[cur.length] === 'A' ? 5 : 2;
        this.step(`+${to.slice(cur.length, cur.length + size)}`);
      } else if (i + 1 < this.goal.length) {
        const next = this.goal[i + 1];
        this.step(next[0] === 's' ? next.slice(0, 8) : next); // a stroke starts with its first point
      } else { this.budget = 0; return; }
      this.budget -= 1;
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  // ------------------------------------------------------------------------------------------------ one step

  get empty(): boolean { return !this.ops.length; }

  /** Same meaning as `addOps` in codec.ts, plus the pixels. */
  step(op: string): void {
    if (op === 'u') { const left = this.ops.slice(0, -1); this.set(left); return; }
    if (op[0] === '+') {
      if (!this.pen || !this.ops.length) return;
      this.ops[this.ops.length - 1] += op.slice(1);
      this.pen.pts.push(...decode(op.slice(1), this.pen.pts[this.pen.pts.length - 1] ?? null));
      this.ink(this.pen);
      return;
    }
    this.ops.push(op);
    this.pen = null;
    if (op[0] === 's') {
      this.pen = { colour: COLOURS.indexOf(op[1]), width: WIDTHS[SIZES.indexOf(op[2])], pts: decode(op.slice(3)), drawn: 0 };
      this.ink(this.pen);
    } else if (op[0] === 'f') {
      const [p] = decode(op.slice(2));
      if (p) this.fill(p, COLOURS.indexOf(op[1]));
    } else if (op === 'x') this.wipe();
  }

  private wipe(): void { this.cells.fill(EMPTY); this.g.clearRect(0, 0, W, H); }

  /** Draw the points of the stroke that are not on the canvas yet: curves through the middle points, so it never looks jagged. */
  private ink(p: Pen): void {
    const g = this.g, a = p.pts, rub = p.colour === 11;
    const cell = rub ? EMPTY : p.colour + 1;
    g.globalCompositeOperation = rub ? 'destination-out' : 'source-over';
    g.strokeStyle = g.fillStyle = PALETTE[p.colour].hex;
    g.lineWidth = p.width;
    const r = Math.max(1, Math.round(p.width / 4));
    if (p.drawn === 0 && a.length) {
      g.beginPath(); g.arc(a[0][0], a[0][1], p.width / 2, 0, Math.PI * 2); g.fill();
      this.stamp(a[0][0], a[0][1], r, cell);
      p.drawn = 1;
    }
    if (a.length > p.drawn) {
      g.beginPath();
      for (let i = p.drawn; i < a.length; i++) {
        const b = a[i], m = a[i - 1], l = a[i - 2] ?? m;
        const x0 = (l[0] + m[0]) / 2, y0 = (l[1] + m[1]) / 2, x1 = (m[0] + b[0]) / 2, y1 = (m[1] + b[1]) / 2;
        g.moveTo(x0, y0); g.quadraticCurveTo(m[0], m[1], x1, y1);
        g.lineTo(b[0], b[1]);
        // The same curve in the coarse picture, with nothing but + - * / and sqrt, which are exact everywhere.
        const n = Math.max(2, Math.ceil((Math.abs(b[0] - l[0]) + Math.abs(b[1] - l[1])) / (r * 2)));
        for (let k = 0; k <= n; k++) { const t = k / n, u = 1 - t; this.stamp(u * u * x0 + 2 * u * t * m[0] + t * t * x1, u * u * y0 + 2 * u * t * m[1] + t * t * y1, r, cell); }
        for (let k = 1; k <= n; k++) this.stamp(x1 + ((b[0] - x1) * k) / n, y1 + ((b[1] - y1) * k) / n, r, cell);
      }
      g.stroke();
      p.drawn = a.length;
    }
    g.globalCompositeOperation = 'source-over';
  }

  private stamp(px: number, py: number, r: number, v: number): void {
    if (!this.coarse) return;
    const cx = Math.floor(px / 2), cy = Math.floor(py / 2);
    for (let dy = -r; dy <= r; dy++) {
      const y = cy + dy;
      if (y < 0 || y >= CH) continue;
      const w = Math.floor(Math.sqrt(r * r - dy * dy));
      const from = Math.max(0, cx - w), to = Math.min(CW - 1, cx + w);
      if (to >= from) this.cells.fill(v, y * CW + from, y * CW + to + 1);
    }
  }

  private fill(p: Pt, colour: number): void {
    const v = colour === 11 ? EMPTY : colour + 1;
    const start = (p[1] >> 1) * CW + (p[0] >> 1);
    const was = this.cells[start];
    if (was === v) return;
    const region = flood(this.cells, start, v);
    const tmp = document.createElement('canvas');
    tmp.width = CW; tmp.height = CH;
    const t = tmp.getContext('2d')!;
    const img = t.createImageData(CW, CH);
    const hex = PALETTE[colour].hex;
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const onPaper = was === EMPTY;
    const px = img.data;
    const paint = (i: number) => { px[i * 4] = rgb[0]; px[i * 4 + 1] = rgb[1]; px[i * 4 + 2] = rgb[2]; px[i * 4 + 3] = 255; };
    for (let i = 0; i < region.length; i++) {
      if (!region[i]) continue;
      paint(i);
      if (!onPaper) continue;
      // Two cells further, so it reaches under the smooth edge of the lines around it.
      const x = i % CW;
      if (x > 1) { paint(i - 1); paint(i - 2); }
      if (x < CW - 2) { paint(i + 1); paint(i + 2); }
      if (i >= 2 * CW) { paint(i - CW); paint(i - 2 * CW); }
      if (i < region.length - 2 * CW) { paint(i + CW); paint(i + 2 * CW); }
    }
    t.putImageData(img, 0, 0);
    const g = this.g;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.globalCompositeOperation = v === EMPTY ? 'destination-out' : onPaper ? 'destination-over' : 'source-over';
    g.drawImage(tmp, 0, 0, W, H);
    g.globalCompositeOperation = 'source-over';
  }

  /** For tests: the coarse picture as a short number. */
  print(): number { let h = 2166136261; for (const c of this.cells) h = Math.imul(h ^ c, 16777619); return h >>> 0; }
}

/** Paint every connected cell of the same colour as `start`. Returns which ones. */
export function flood(cells: Uint8Array, start: number, v: number): Uint8Array {
  const was = cells[start];
  const hit = new Uint8Array(cells.length);
  const stack = [start];
  while (stack.length) {
    let i = stack.pop()!;
    if (cells[i] !== was || hit[i]) continue;
    const row = i - (i % CW);
    while (i > row && cells[i - 1] === was && !hit[i - 1]) i--;
    let up = false, down = false;
    for (; i < row + CW && cells[i] === was && !hit[i]; i++) {
      hit[i] = 1;
      const a = i - CW, b = i + CW;
      const ua = a >= 0 && cells[a] === was && !hit[a], ub = b < cells.length && cells[b] === was && !hit[b];
      if (ua && !up) stack.push(a);
      if (ub && !down) stack.push(b);
      up = ua; down = ub;
    }
  }
  for (let i = 0; i < hit.length; i++) if (hit[i]) cells[i] = v;
  return hit;
}

/** Turns pointer positions into a stroke: calms the hand a little, and keeps only points that matter. */
export class Nib {
  private last: Pt | null = null;
  private calm: [number, number] | null = null;
  private raw: Pt | null = null;
  private readonly minStep: number;
  constructor(minStep = 5) { this.minStep = minStep; }
  down(x: number, y: number): Pt { this.calm = [x, y]; this.raw = [x, y]; return (this.last = round(x, y)); }
  /** The next point of the stroke, or null when the pen has hardly moved. */
  move(x: number, y: number): Pt | null {
    if (!this.calm || !this.last) return null;
    this.raw = [x, y];
    this.calm[0] += (x - this.calm[0]) * 0.65;
    this.calm[1] += (y - this.calm[1]) * 0.65;
    const p = round(this.calm[0], this.calm[1]);
    const dx = p[0] - this.last[0], dy = p[1] - this.last[1];
    if (dx * dx + dy * dy < this.minStep * this.minStep) return null;
    return (this.last = p);
  }
  /** Lifting: go all the way to where the finger really was; at x, y if lifting itself says where. */
  up(x?: number, y?: number): Pt | null {
    const l = this.last, r = this.raw && x !== undefined && y !== undefined ? ([x, y] as Pt) : this.raw;
    this.calm = this.raw = this.last = null;
    if (!r || !l) return null;
    const p = round(r[0], r[1]);
    return p[0] === l[0] && p[1] === l[1] ? null : p;
  }
}
const round = (x: number, y: number): Pt => [Math.max(0, Math.min(W - 1, Math.round(x))), Math.max(0, Math.min(H - 1, Math.round(y)))];
