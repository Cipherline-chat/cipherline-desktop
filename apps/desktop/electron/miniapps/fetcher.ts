/**
 * Downloads a release and installs it into the cache (contract §3.3).
 *   GET /v1/miniapps/releases/:release_id           → signed record
 *   GET /v1/miniapps/bundles/:bundle_hash/:path     → one file
 * The record's signature is checked BEFORE any file is requested; each file is
 * size-capped by the signed list while it streams, then hash-checked by the cache.
 */
import { AppCache } from './cache';
import { MiniappHostError } from './errors';
import { verifyReleaseRecord, type MiniappRelease } from './release';
import { releaseDomains } from './domains';
import type { ReleaseFloor } from './release-floor';

export interface FetchedResponse { status: number; arrayBuffer(): Promise<ArrayBuffer>; headers?: { get(n: string): string | null } }
export type FetchLike = (url: string) => Promise<FetchedResponse>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONCURRENCY = 4;

export async function ensureRelease(opts: {
    releaseId: string;
    base: string; // e.g. https://api.cipherline.chat/v1/miniapps
    fetch: FetchLike;
    cache: AppCache;
    verify: Parameters<typeof verifyReleaseRecord>[1];
    /**
     * "Not reviewed" install (apps-store S5): the developer key pinned for it. The record must verify against THIS key
     * only (never the Cipherline keys), and a connected app's domains must all be in `approvedDomains`.
     */
    developerKey?: string;
    approvedDomains?: readonly string[];
    /** The install this is for, and what this device remembers about it: an older release than it already ran is refused. */
    floor?: { installId: string; marks: ReleaseFloor };
}): Promise<MiniappRelease> {
    if (!UUID_RE.test(opts.releaseId)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'release id');
    const get = async (rel: string): Promise<FetchedResponse> => {
        let r: FetchedResponse;
        try { r = await opts.fetch(`${opts.base}${rel}`); } catch { throw new MiniappHostError('MINIAPP_FETCH_FAILED', 'network'); }
        if (r.status === 410) throw new MiniappHostError('MINIAPP_REVOKED', 'release removed by the server');
        if (r.status !== 200) throw new MiniappHostError('MINIAPP_FETCH_FAILED', `status ${r.status}`);
        return r;
    };
    const recRes = await get(`/releases/${opts.releaseId}`);
    const buf = Buffer.from(await recRes.arrayBuffer());
    if (buf.length > 256 * 1024) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'release record');
    let json: unknown;
    try { json = JSON.parse(buf.toString('utf8')); } catch { throw new MiniappHostError('MINIAPP_BAD_RELEASE', 'not JSON'); }
    const rec = verifyReleaseRecord(json, opts.developerKey ? { ...opts.verify, pubkeys: [opts.developerKey] } : opts.verify);
    if (rec.release_id !== opts.releaseId) throw new MiniappHostError('MINIAPP_BAD_RELEASE', 'release id differs from the request');
    // Connected apps: every domain the signed manifest lists must be one the server's admin approved (plan 5.1).
    const domains = releaseDomains(rec.manifest);
    if (domains.some((d) => !(opts.approvedDomains ?? []).includes(d))) throw new MiniappHostError('MINIAPP_DOMAINS_NOT_APPROVED', 'a website this app reaches was not approved');

    opts.floor?.marks.check(opts.floor.installId, rec);
    const done = (r: MiniappRelease): MiniappRelease => { opts.floor?.marks.record(opts.floor.installId, rec); return r; };
    const cached = await opts.cache.open(rec.bundle_hash, opts.developerKey);
    // The same files published again are another release: keep its own record, or the frame runs under an id that no
    // longer exists ("the app is not open").
    if (cached && cached.release_id === rec.release_id) return done(cached);

    const files = new Map<string, Uint8Array>();
    const queue = [...rec.files];
    const worker = async (): Promise<void> => {
        for (let f = queue.shift(); f; f = queue.shift()) {
            const res = await get(`/bundles/${rec.bundle_hash}/${f.path.split('/').map(encodeURIComponent).join('/')}`);
            const declared = Number(res.headers?.get('content-length') ?? f.bytes);
            if (declared > f.bytes) throw new MiniappHostError('MINIAPP_TOO_LARGE', f.path);
            const b = new Uint8Array(await res.arrayBuffer());
            if (b.byteLength > f.bytes) throw new MiniappHostError('MINIAPP_TOO_LARGE', f.path);
            files.set(f.path, b);
        }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return done(await opts.cache.store(rec, files, opts.developerKey)); // verifies every hash
}
