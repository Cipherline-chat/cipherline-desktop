/**
 * Who may be moved from Electron to Cipherline Next (Windows only).
 *
 * The server's public `GET /v1/client-status` carries `next_move`:
 *   { percent: 0..100, allow: string[] }   (default { percent: 0, allow: [] } = nobody moves)
 * `allow` holds lowercase-hex PREFIXES (>= 16 chars) of id hashes, so the public endpoint never
 * lists a user or device id. An install is in the cohort when the hash of its user id OR its
 * device id starts with an `allow` entry, or when its device bucket (0..99) is below `percent`.
 * The page decides (it holds the ids) and tells main with `setNextMoveCohort(bool)`; main only
 * ever reads a signed feed, so a wrong bool can at worst pick which signed feed is read.
 *
 * Hash scheme (keep in sync with scripts/next-move-id.mjs):
 *   user   = sha256("cl-next-move-v1:user:"   + userId)   hex
 *   device = sha256("cl-next-move-v1:device:"  + deviceId) hex
 *   bucket = first 4 bytes of the device hash, big-endian, mod 100
 */
export const NEXT_MOVE_DOMAIN = 'cl-next-move-v1';
export const MIN_ALLOW_PREFIX = 16;
export const MAX_ALLOW = 100;

export interface NextMoveConfig { percent: number; allow: string[] }
export const NEXT_MOVE_OFF: NextMoveConfig = Object.freeze({ percent: 0, allow: [] }) as NextMoveConfig;

/** Parse the `next_move` field. Anything malformed means "nobody moves" (fail closed). */
export function parseNextMove(raw: unknown): NextMoveConfig {
    if (!raw || typeof raw !== 'object') return NEXT_MOVE_OFF;
    const r = raw as { percent?: unknown; allow?: unknown };
    const p = typeof r.percent === 'number' && Number.isFinite(r.percent) ? Math.floor(r.percent) : 0;
    const percent = Math.min(100, Math.max(0, p));
    const allow = Array.isArray(r.allow)
        ? r.allow.filter((a): a is string => typeof a === 'string' && a.length >= MIN_ALLOW_PREFIX && a.length <= 64 && /^[0-9a-f]+$/.test(a)).slice(0, MAX_ALLOW)
        : [];
    return { percent, allow };
}

async function sha256Hex(text: string): Promise<string> {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

export const hashUserId = (userId: string): Promise<string> => sha256Hex(`${NEXT_MOVE_DOMAIN}:user:${userId}`);
export const hashDeviceId = (deviceId: string): Promise<string> => sha256Hex(`${NEXT_MOVE_DOMAIN}:device:${deviceId}`);

/** 0..99, stable per device. */
export function bucketOf(deviceHashHex: string): number {
    return parseInt(deviceHashHex.slice(0, 8), 16) % 100;
}

export async function isInNextMoveCohort(cfg: NextMoveConfig, ids: { userId: string; deviceId: string }): Promise<boolean> {
    if (cfg.percent <= 0 && cfg.allow.length === 0) return false;
    const [u, d] = await Promise.all([hashUserId(ids.userId), hashDeviceId(ids.deviceId)]);
    if (cfg.allow.some((a) => u.startsWith(a) || d.startsWith(a))) return true;
    return bucketOf(d) < cfg.percent;
}
