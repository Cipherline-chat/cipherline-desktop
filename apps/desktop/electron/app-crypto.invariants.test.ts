/**
 * Guards for the bot bridge (T9): the fixed-randomness hook is reachable only from app-crypto.ts and tests
 * (review L8), and the bridge modules never import from src/ (the Electron rootDir trap) or Electron's renderer.
 */
import { readdirSync, readFileSync } from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const sources = readdirSync(DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'));

describe('app-crypto invariants', () => {
    it('only app-crypto.ts imports the test-only fixed randomness', () => {
        const importers = sources.filter((f) => /from '\.\/app-crypto-fixed'/.test(readFileSync(path.join(DIR, f), 'utf8')));
        expect(importers).toEqual(['app-crypto.ts']);
    });
    it('the bridge modules import nothing from src/ and no package but crypto/electron types', () => {
        for (const f of ['app-crypto.ts', 'app-crypto-fixed.ts', 'app-crypto-service.ts', 'app-crypto-ipc.ts']) {
            const text = readFileSync(path.join(DIR, f), 'utf8');
            expect(text).not.toMatch(/from '\.\.\//);
            for (const m of text.matchAll(/from '([^.][^']*)'/g)) expect(['crypto', 'electron']).toContain(m[1]);
        }
    });
    it('every apps:* channel the preload invokes is registered, and the reverse', () => {
        const preload = readFileSync(path.join(DIR, 'preload.ts'), 'utf8');
        const ipc = readFileSync(path.join(DIR, 'app-crypto-ipc.ts'), 'utf8');
        const invoked = new Set([...preload.matchAll(/invoke\('(apps:[a-z-]+)'/g)].map((m) => m[1]));
        const handled = new Set([...ipc.matchAll(/handle\('(apps:[a-z-]+)'/g)].map((m) => m[1]));
        expect([...invoked].sort()).toEqual([...handled].sort());
        expect(handled.size).toBe(18); // 17 (T9) + apps:seal-voice-key (V3)
    });
});
