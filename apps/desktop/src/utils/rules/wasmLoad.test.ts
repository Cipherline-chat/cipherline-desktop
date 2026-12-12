import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRulesEngine, resetRulesEngineForTests } from './index';

// next-ram-diet (2026-12-10): the engine's bytes come from the bundled cl_rules.wasm file, and the 1.9 MB base64 module
// is only a fallback, so the renderer does not keep its source text for the whole session.
const wasm = readFileSync(join(__dirname, 'cl_rules.wasm'));

afterEach(() => { vi.unstubAllGlobals(); resetRulesEngineForTests(); });

describe('rules engine bytes', () => {
    it('loads from the bundled .wasm file when it can be fetched', async () => {
        const fetchMock = vi.fn(async () => new Response(wasm, { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const engine = await loadRulesEngine();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/cl_rules.*\.wasm/);
        expect(engine).toBeTruthy();
    });
    it.each([
        ['a network error', async () => { throw new TypeError('Failed to fetch'); }],
        ['an HTTP error', async () => new Response('nope', { status: 404 })],
        ['something that is not wasm (an HTML fallback page)', async () => new Response('<!doctype html>', { status: 200 })],
    ])('falls back to the embedded copy on %s', async (_name, impl) => {
        vi.stubGlobal('fetch', vi.fn(impl));
        await expect(loadRulesEngine()).resolves.toBeTruthy();
    });
});
