/**
 * Typed validators for the `media.youtube.*` bridge requests (contract §6.2, §9.2). Any extra,
 * missing or wrongly typed field is MINIAPP_BAD_REQUEST: nothing is coerced.
 *
 * When P1's `packages/shared/miniapps/bridge.ts` lands with its own validators for these methods,
 * this file should delegate to them (the shapes are the same).
 */
import { isVideoId } from './youtubeProtocol';

export const MEDIA_METHODS = [
    'media.youtube.load', 'media.youtube.play', 'media.youtube.pause', 'media.youtube.seek',
    'media.youtube.rate', 'media.youtube.close', 'media.youtube.info',
] as const;
export type MediaMethod = typeof MEDIA_METHODS[number];

export const MAX_SECONDS = 86_400; // the shared bridge schema's limit
export const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export type MediaRequest =
    | { m: 'media.youtube.load'; p: { video_id: string; start?: number } }
    | { m: 'media.youtube.play' | 'media.youtube.pause' | 'media.youtube.close'; p: undefined }
    | { m: 'media.youtube.seek'; p: { seconds: number } }
    | { m: 'media.youtube.rate'; p: { rate: number } }
    | { m: 'media.youtube.info'; p: { video_id: string } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const secs = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_SECONDS;

export function isMediaMethod(m: string): m is MediaMethod {
    return (MEDIA_METHODS as readonly string[]).includes(m);
}

/** The typed request, or null when `p` is malformed for `m`. */
export function parseMediaRequest(m: string, p: unknown): MediaRequest | null {
    switch (m) {
        case 'media.youtube.load':
            if (!isObj(p) || !only(p, ['video_id', 'start']) || !isVideoId(p.video_id)) return null;
            if (p.start !== undefined && !secs(p.start)) return null;
            return { m, p: p.start === undefined ? { video_id: p.video_id } : { video_id: p.video_id, start: p.start as number } };
        case 'media.youtube.play':
        case 'media.youtube.pause':
        case 'media.youtube.close':
            // No params. `{}` is tolerated as "no params"; anything inside it is not.
            if (p !== undefined && !(isObj(p) && Object.keys(p).length === 0)) return null;
            return { m, p: undefined };
        case 'media.youtube.seek':
            if (!isObj(p) || !only(p, ['seconds']) || !secs(p.seconds)) return null;
            return { m, p: { seconds: p.seconds } };
        case 'media.youtube.rate':
            if (!isObj(p) || !only(p, ['rate']) || !(RATES as readonly unknown[]).includes(p.rate)) return null;
            return { m, p: { rate: p.rate as number } };
        case 'media.youtube.info':
            if (!isObj(p) || !only(p, ['video_id']) || !isVideoId(p.video_id)) return null;
            return { m, p: { video_id: p.video_id } };
        default:
            return null;
    }
}
