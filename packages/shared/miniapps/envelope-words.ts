/** The words for a message that is refused before its parameters are looked at (see explain.ts; this file imports no bridge). */
import { byteLength } from './schema';

/** The first thing in `v` that cannot cross the bridge, as a path. */
export function notPlainPath(v: unknown, path = 'p', depth = 0): string | null {
    if (v === undefined || v === null || typeof v === 'string' || typeof v === 'boolean') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? null : `${path} (${v})`;
    if (typeof v !== 'object') return `${path} (a ${typeof v})`;
    if (byteLength(v) >= 0) return null;
    if (depth > 16) return `${path} (nested too deep)`;
    const proto = Object.getPrototypeOf(v);
    if (!Array.isArray(v) && proto !== Object.prototype && proto !== null) return `${path} (a ${(v as object).constructor?.name ?? 'class instance'})`;
    for (const [k, x] of Object.entries(v as object)) {
        const found = notPlainPath(x, `${path}.${k.slice(0, 20)}`, depth + 1);
        if (found) return found;
    }
    return null;
}

export const EnvelopeWords = {
    unknownMethod: (m: string) => `unknown method "${m.slice(0, 40)}". Check the spelling; a newer method needs a newer Cipherline (see ctx.features).`,
    notPlain: (m: string, p: unknown) => `${m.slice(0, 40)}: ${notPlainPath(p) ?? 'p'} cannot be sent. Use plain objects, lists, text, finite numbers, true/false and ArrayBuffer.`,
    messageTooLarge: (m: string, got: number, max: number) => `${m.slice(0, 40)}: message too large: ${got} bytes of JSON, at most ${max}. Send less, or in several calls.`,
    binaryTooLarge: (m: string, got: number, max: number) => `${m.slice(0, 40)}: binary data too large: ${got} bytes, at most ${max}. Send it in pieces.`,
};
