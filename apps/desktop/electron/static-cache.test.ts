import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { isImmutableAsset, etagFor, etagMatches } from './static-cache';

const dist = path.join(path.sep, 'app', 'dist');
const at = (rel: string) => path.join(dist, rel);

describe('static-cache', () => {
  it('marks only hashed build files immutable', () => {
    expect(isImmutableAsset(dist, at('assets/index-B3x_9aQz.js'))).toBe(true);
    expect(isImmutableAsset(dist, at('assets/livekit-Dq81ab0Z.js'))).toBe(true);
    expect(isImmutableAsset(dist, at('index.html'))).toBe(false);
    expect(isImmutableAsset(dist, at('assets/logo.svg'))).toBe(false);
    expect(isImmutableAsset(dist, at('assets/a-short.js'))).toBe(false);
    expect(isImmutableAsset(dist, at('sounds/ping-abcdefgh.mp3'))).toBe(false);
    expect(isImmutableAsset(dist, at('assets/sub/x-abcdefgh.js'))).toBe(false);
  });

  it('matches If-None-Match like the Next host', () => {
    const e = etagFor({ size: 16, mtimeMs: 1.5 });
    expect(e).toMatch(/^"10-[0-9a-f]+"$/);
    expect(etagMatches(e, e)).toBe(true);
    expect(etagMatches(`W/${e}`, e)).toBe(true);
    expect(etagMatches(`"x", ${e}`, e)).toBe(true);
    expect(etagMatches('*', e)).toBe(true);
    expect(etagMatches('"other"', e)).toBe(false);
    expect(etagMatches(undefined, e)).toBe(false);
    expect(etagFor({ size: 16, mtimeMs: 2 })).not.toBe(e);
  });
});
