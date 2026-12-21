/**
 * Cache headers for the packaged renderer's loopback server (main.ts prodServer). Same rules as Cipherline Next
 * (apps/desktop-host/src/static_server.rs):
 *  - Vite's content-hashed build output (`assets/<name>-<hash>.<ext>`) never changes under the same name, so it is
 *    `immutable`;
 *  - everything else (index.html, public/ files) revalidates, with an ETag so a relaunch gets a 304.
 * Why it matters: Chromium keeps a script's compiled code (V8 code cache) only for a response that came from its
 * HTTP cache. With no cache headers at all, every launch downloaded and re-parsed the whole bundle.
 */
import * as path from 'path';
import type { Stats } from 'fs';

export const IMMUTABLE = 'public, max-age=31536000, immutable';
export const REVALIDATE = 'no-cache';

/** Decided on the RESOLVED file, so the SPA fallback (index.html for a missing name) is never immutable. */
export function isImmutableAsset(distDir: string, absFile: string): boolean {
  if (path.dirname(absFile) !== path.join(distDir, 'assets')) return false;
  const m = /^.+-([A-Za-z0-9_]{8,})\.[A-Za-z0-9]+$/.exec(path.basename(absFile));
  return m !== null;
}

export function etagFor(st: Pick<Stats, 'size' | 'mtimeMs'>): string {
  return `"${st.size.toString(16)}-${Math.floor(st.mtimeMs * 1e6).toString(16)}"`;
}

/** `If-None-Match` names this ETag (a list, or `*`; weak `W/` forms compare equal). */
export function etagMatches(ifNoneMatch: string | string[] | undefined, etag: string): boolean {
  if (typeof ifNoneMatch !== 'string') return false;
  return ifNoneMatch.split(',').map((t) => t.trim().replace(/^W\//, '')).some((t) => t === '*' || t === etag);
}
