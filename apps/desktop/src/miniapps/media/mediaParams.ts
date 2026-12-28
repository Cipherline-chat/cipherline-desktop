/**
 * Typed validators for the `media.youtube.*` bridge requests (contract §6.2, §9.2). Any extra,
 * missing or wrongly typed field is MINIAPP_BAD_REQUEST: nothing is coerced.
 *
 * When P1's `packages/shared/miniapps/bridge.ts` lands with its own validators for these methods,
 * this file should delegate to them (the shapes are the same).
 */
import { Miniapps } from '@cipherline/shared';
import { isVideoId } from './youtubeProtocol';

const { isMediaKey } = Miniapps;

export const MEDIA_METHODS = [
    'media.youtube.load', 'media.youtube.play', 'media.youtube.pause', 'media.youtube.seek',
    'media.youtube.rate', 'media.youtube.close', 'media.youtube.info', 'media.youtube.thumbs', 'media.youtube.makeRoom', 'media.youtube.hands', 'media.youtube.place', 'media.youtube.volume',
] as const;
/** The most pictures one `media.youtube.thumbs` asks for (contract §24). */
export const THUMBS_MAX = 20;
export type MediaMethod = typeof MEDIA_METHODS[number];

export const MAX_SECONDS = 86_400; // the shared bridge schema's limit
export const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

/** Where the app wants the video, in CSS pixels of its own frame. `radius` rounds the corners. */
export interface AppRect { x: number; y: number; width: number; height: number; radius?: number }

export type MediaRequest =
    | { m: 'media.youtube.load'; p: { video_id: string; start?: number; play?: boolean } }
    | { m: 'media.youtube.play' | 'media.youtube.pause' | 'media.youtube.close' | 'media.youtube.hands'; p: undefined }
    | { m: 'media.youtube.seek'; p: { seconds: number } }
    | { m: 'media.youtube.rate'; p: { rate: number } }
    | { m: 'media.youtube.info'; p: { video_id: string } }
    | { m: 'media.youtube.thumbs'; p: { ids: string[] } }
    | { m: 'media.youtube.makeRoom'; p: { on: boolean; height?: number } }
    | { m: 'media.youtube.place'; p: { rect: AppRect | null } }
    | { m: 'media.youtube.volume'; p: { volume: number; muted?: boolean } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const only = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const px = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 20_000;
function appRect(v: unknown): AppRect | null {
    if (!isObj(v) || !only(v, ['x', 'y', 'width', 'height', 'radius'])) return null;
    if (!px(v.x) || !px(v.y) || !px(v.width) || !px(v.height) || v.width <= 0 || v.height <= 0) return null;
    if (v.radius !== undefined && !(px(v.radius) && v.radius >= 0)) return null;
    return { x: v.x, y: v.y, width: v.width, height: v.height, ...(v.radius !== undefined ? { radius: v.radius as number } : {}) };
}
const secs = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_SECONDS;

export function isMediaMethod(m: string): m is MediaMethod {
    return (MEDIA_METHODS as readonly string[]).includes(m);
}

/** The typed request, or null when `p` is malformed for `m`. */
export function parseMediaRequest(m: string, p: unknown): MediaRequest | null {
    switch (m) {
        case 'media.youtube.load':
            if (!isObj(p) || !only(p, ['video_id', 'start', 'play']) || !isMediaKey(p.video_id)) return null;
            if (p.start !== undefined && !secs(p.start)) return null;
            if (p.play !== undefined && typeof p.play !== 'boolean') return null;
            return { m, p: { video_id: p.video_id, ...(p.start !== undefined ? { start: p.start as number } : {}), ...(p.play !== undefined ? { play: p.play } : {}) } };
        case 'media.youtube.play':
        case 'media.youtube.pause':
        case 'media.youtube.close':
        case 'media.youtube.hands':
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
            if (!isObj(p) || !only(p, ['video_id']) || !isMediaKey(p.video_id)) return null;
            return { m, p: { video_id: p.video_id } };
        case 'media.youtube.thumbs':
            if (!isObj(p) || !only(p, ['ids']) || !Array.isArray(p.ids) || p.ids.length < 1 || p.ids.length > THUMBS_MAX || !p.ids.every(isVideoId)) return null;
            return { m, p: { ids: [...new Set(p.ids as string[])] } };
        case 'media.youtube.makeRoom':
            if (!isObj(p) || !only(p, ['on', 'height']) || typeof p.on !== 'boolean') return null;
            if (p.height !== undefined && !(Number.isInteger(p.height) && (p.height as number) >= 0 && (p.height as number) <= 4000)) return null;
            return { m, p: { on: p.on, ...(p.height !== undefined ? { height: p.height as number } : {}) } };
        case 'media.youtube.place': {
            if (!isObj(p) || !only(p, ['rect']) || !('rect' in p)) return null;
            if (p.rect === null) return { m, p: { rect: null } };
            const rect = appRect(p.rect);
            return rect ? { m, p: { rect } } : null;
        }
        case 'media.youtube.volume':
            if (!isObj(p) || !only(p, ['volume', 'muted'])) return null;
            if (!(Number.isInteger(p.volume) && (p.volume as number) >= 0 && (p.volume as number) <= 100)) return null;
            if (p.muted !== undefined && typeof p.muted !== 'boolean') return null;
            return { m, p: { volume: p.volume as number, ...(p.muted !== undefined ? { muted: p.muted } : {}) } };
        default:
            return null;
    }
}
