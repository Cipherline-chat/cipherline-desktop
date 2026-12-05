import { describe, it, expect, beforeAll } from 'vitest';
import { loadRulesEngine, type RulesEngine } from './index';
import type { RuleSetBody } from '@cipherline/shared';

/**
 * Performance budget through the WebAssembly build (the native numbers are in crates/cl-rules/tests/perf.rs and
 * docs/plans/mod-phase3-engine.md). Bounds are LOOSE multiples so a loaded dev box does not flake; the point is catching
 * an order-of-magnitude regression. Numbers print with `npx vitest run src/utils/rules/perf.test.ts --reporter verbose`.
 */
let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

function words(n: number, len: number, seed = 7): string[] {
    let x = seed;
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
        let w = '';
        for (let j = 0; j < len; j++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; w += String.fromCharCode(97 + ((x >>> 16) % 26)); }
        out.push(w);
    }
    return out;
}

const typical = (): RuleSetBody => ({
    schema: 'cipherline.ruleset/v1', server_id: 's', version: 1, prev_hash: null, min_engine: 1, signer: { user_id: 'u', device_id: 'd' }, created_at: 0,
    lists: [
        { id: 'bad', kind: 'keywords', source: 'inline', entries: words(500, 8) },
        { id: 'dom', kind: 'domains', source: 'inline', entries: words(200, 10, 9).map(w => `${w}.com`) },
    ],
    rules: [
        { id: 'k1', kind: 'keywords', params: { lists: ['bad'], words: ['scam', 'free nitro', 'spam*'], leet: true }, actions: [{ type: 'block' }, { type: 'flag' }] },
        { id: 'l1', kind: 'links', params: { mode: 'deny', lists: ['dom'], block_invites: true, block_idn: true }, actions: [{ type: 'block' }] },
        { id: 'r1', kind: 'regex', params: { patterns: ['\\b\\d{3}-\\d{2}-\\d{4}\\b', '\\bwin\\s+\\$\\d+', '(?i)\\bfree\\s+(gift|money|crypto)\\b'] }, actions: [{ type: 'block' }] },
        { id: 'm1', kind: 'mentions', params: { max: 5 }, actions: [{ type: 'block' }] },
        { id: 'c1', kind: 'caps', params: {}, actions: [{ type: 'block' }] },
        { id: 'e1', kind: 'emoji', params: { max: 10 }, actions: [{ type: 'block' }] },
        { id: 'd1', kind: 'duplicate', params: { count: 3 }, actions: [{ type: 'block' }] },
        { id: 'a1', kind: 'attachments', params: { deny_ext: ['exe', 'scr', 'bat'] }, actions: [{ type: 'block' }] },
        { id: 'n1', kind: 'length', params: { max_chars: 4000, max_lines: 40 }, actions: [{ type: 'block' }] },
        { id: 't1', kind: 'keywords', mode: 'test', params: { words: ['maybe', 'perhaps'] }, actions: [{ type: 'block' }] },
    ],
});

const sentence = "Hey everyone, did you see the new build? It's pretty cool, check https://example.org/notes and tell me what you think :) ";
const message = (n: number) => sentence.repeat(Math.ceil(n / sentence.length)).slice(0, n);

function bench(set: ReturnType<RulesEngine['loadUnverified']>, text: string, iters: number) {
    const ctx = { channel_id: 'c', now: 1000, author: { user_id: 'u' } };
    for (let i = 0; i < 20; i++) set.evaluate(ctx, { text }, 'on_receipt'); // warm up
    const samples: number[] = [];
    for (let i = 0; i < iters; i++) {
        const t = performance.now();
        set.evaluate(ctx, { text }, 'on_receipt');
        samples.push(performance.now() - t);
    }
    samples.sort((a, b) => a - b);
    return { avg: samples.reduce((a, b) => a + b, 0) / iters, p95: samples[Math.floor(iters * 0.95)] };
}

describe('cl-rules WASM performance (typical rule set, includes the JSON boundary)', () => {
    it('compiles a typical set quickly', () => {
        const t = performance.now();
        const set = engine.loadUnverified(typical());
        const ms = performance.now() - t;
        console.log(`wasm typical set compile: ${ms.toFixed(1)} ms`);
        expect(ms).toBeLessThan(500);
        set.dispose();
    });

    it.each([[200, 3], [1000, 6], [4000, 15]])('%s-character message: avg and p95 well under budget', (chars, boundMs) => {
        const set = engine.loadUnverified(typical());
        const { avg, p95 } = bench(set, message(chars), 200);
        console.log(`wasm typical set, ${chars} chars: avg ${avg.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms`);
        expect(avg).toBeLessThan(boundMs);
        expect(p95).toBeLessThan(boundMs * 3);
        set.dispose();
    });
});
