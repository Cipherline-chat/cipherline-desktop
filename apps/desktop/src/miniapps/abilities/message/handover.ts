/**
 * Hand-overs on their way to a frame (contract §40.3). The member's press queues one; the app's frame takes it when it
 * says it listens. Each arrives once. Nothing here is stored or sent anywhere.
 */
import { Miniapps } from '@cipherline/shared';

const L = Miniapps.MessageLimits;
/** A hand-over waits this long for its app (the first-open question, a slow start), then is forgotten. */
export const PENDING_TTL_MS = 5 * 60_000;
const PENDING_MAX = 5;
/** `message.done` is taken this long after the hand-over arrived. */
const DONE_TTL_MS = 10 * 60_000;

/** A file the member ticked. The interface section 32's file handles can take over: a size and pieces on request. */
export interface HandedFile { size: number; read(at: number, len: number): Promise<ArrayBuffer> }

export const fileOfBlob = (b: Blob): HandedFile => ({ size: b.size, read: (at, len) => b.slice(at, at + len).arrayBuffer() });

export interface HandOver {
    id: string;
    action: string;
    message: { text: string; author: string | null; author_name: string; at_ms: number; link: string; attachments: Array<{ name: string; size: number; mime: string; h?: string }> };
    files: Map<string, HandedFile>;
}

type Deliver = (h: HandOver) => void;
interface Frame { installId: string; deliver: Deliver; files: Map<string, HandedFile>; open: Array<{ id: string; at: number }>; held: number }

const pending = new Map<string, Array<{ h: HandOver; at: number }>>();
const frames = new Map<object, Frame>();

function give(f: Frame, h: HandOver, now: number): void {
    for (const [key, file] of h.files) {
        f.files.set(key, file);
        f.held += file.size;
    }
    // The oldest files go when a frame holds too much.
    for (const [key, file] of f.files) {
        if (f.held <= L.MESSAGE_HELD_BYTES) break;
        if (h.files.has(key)) continue;
        f.files.delete(key);
        f.held -= file.size;
    }
    f.open.push({ id: h.id, at: now });
    if (f.open.length > 20) f.open.shift();
    f.deliver(h);
}

const frameOf = (installId: string): Frame | undefined => [...frames.values()].filter((f) => f.installId === installId).pop();

export function handOver(installId: string, h: HandOver, now = Date.now()): void {
    const f = frameOf(installId);
    if (f) { give(f, h, now); return; }
    const q = (pending.get(installId) ?? []).filter((x) => now - x.at < PENDING_TTL_MS);
    q.push({ h, at: now });
    pending.set(installId, q.slice(-PENDING_MAX));
}

export function listen(owner: object, installId: string, deliver: Deliver, now = Date.now()): void {
    const f = frames.get(owner) ?? { installId, deliver, files: new Map(), open: [], held: 0 };
    f.deliver = deliver;
    frames.set(owner, f);
    const q = pending.get(installId) ?? [];
    pending.delete(installId);
    for (const x of q) if (now - x.at < PENDING_TTL_MS) give(f, x.h, now);
}

export const fileOf = (owner: object, h: string): HandedFile | undefined => frames.get(owner)?.files.get(h);

/** Takes one answer per hand-over. `id` absent: the latest one still open. False: there is nothing to answer. */
export function answer(owner: object, id: string | undefined, now = Date.now()): boolean {
    const f = frames.get(owner);
    if (!f) return false;
    f.open = f.open.filter((x) => now - x.at < DONE_TTL_MS);
    const i = id === undefined ? f.open.length - 1 : f.open.findIndex((x) => x.id === id);
    if (i < 0) return false;
    f.open.splice(i, 1);
    return true;
}

export function drop(owner: object): void { frames.delete(owner); }
/** The app was closed before it took them, or the account changed. */
export function dropPending(installId?: string): void { if (installId) pending.delete(installId); else pending.clear(); }
export function _resetHandOversForTests(): void { pending.clear(); frames.clear(); }

/** The app's short note as Cipherline shows it: one line, no control or direction characters. */
export function cleanNote(v: unknown): string {
    if (typeof v !== 'string') return '';
    return v.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, L.MESSAGE_NOTE_MAX);
}
