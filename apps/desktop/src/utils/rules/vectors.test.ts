import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRulesEngine, RulesEngineError, type RulesEngine } from './index';

/**
 * The shared rule-engine vectors (packages/shared/moderation/vectors), run through the WebAssembly build the app ships.
 * The SAME files run in `cargo test` (crates/cl-rules/tests/vectors.rs), so identical verdicts in Rust and WASM are proven
 * by both suites agreeing with one set of expectations, and `verdicts.snapshot.json` (the Rust engine's full verdict for
 * every eval case) is compared with `toEqual`, so the two engines are shown to agree on EVERYTHING, not only the asserted
 * subset. The helpers below mirror tests/support/mod.rs.
 */
const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', '..', '..', '..', '..', 'packages', 'shared', 'moderation', 'vectors');
const read = (n: string) => JSON.parse(readFileSync(join(dir, n), 'utf8'));

type J = any;

/** Every key in `expect` must be present and equal in `actual`; arrays must have equal length and match element-wise. */
function subset(expected: J, actual: J, path = ''): string | null {
    if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
        if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return `${path}: expected an object, got ${JSON.stringify(actual)}`;
        for (const [k, v] of Object.entries(expected)) {
            if (!(k in actual)) return `${path}.${k}: missing in actual`;
            const e = subset(v, actual[k], `${path}.${k}`);
            if (e) return e;
        }
        return null;
    }
    if (Array.isArray(expected)) {
        if (!Array.isArray(actual) || actual.length !== expected.length) return `${path}: expected ${expected.length} items, got ${JSON.stringify(actual)}`;
        for (let i = 0; i < expected.length; i++) {
            const e = subset(expected[i], actual[i], `${path}[${i}]`);
            if (e) return e;
        }
        return null;
    }
    return Object.is(expected, actual) ? null : `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
}

function mergeContext(base: J, over: J): J {
    const out = { ...(base ?? {}) };
    for (const [k, v] of Object.entries(over ?? {})) {
        out[k] = k === 'author' ? { ...(out.author ?? {}), ...(v as object) } : v;
    }
    return out;
}

function expandText(msg: J): J {
    if (!msg?.text_repeat) return msg;
    const { text_repeat: r, ...rest } = msg;
    const times: number = r.times;
    const unit: string = r.unit;
    return { ...rest, text: `${r.prefix ?? ''}${unit.repeat(Math.floor(times / 2))}${r.middle ?? ''}${unit.repeat(times - Math.floor(times / 2))}${r.suffix ?? ''}` };
}

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

/** Full verdicts produced by the RUST engine for every eval case (crates/cl-rules, `cargo run --example gen_vectors`). */
const snapshot: Record<string, unknown> = read('verdicts.snapshot.json');

const evalFiles = ['eval-keywords.json', 'eval-links.json', 'eval-content.json', 'eval-engine.json', 'lists.json'];

describe.each(evalFiles)('%s', file => {
    const f = read(file);
    for (const c of f.cases as J[]) it(c.name, () => {
        const set = engine.loadUnverified(f.rule_set, c.lists ?? {});
        try {
            let ctx = mergeContext(f.defaults.context, c.context);
            if (ctx.recent_texts) {
                ctx = {
                    ...ctx,
                    recent: ctx.recent_texts.map((e: J) => ({ author_id: e.author_id, fingerprint: engine.fingerprint(e.text), at: e.at })),
                };
                delete ctx.recent_texts;
            }
            const verdict = set.evaluate(ctx, expandText(c.message ?? {}), c.mode);
            expect(subset(c.expect, verdict), JSON.stringify(verdict)).toBeNull();
            // Identical verdicts: the WASM build reproduces the native engine's COMPLETE verdict, not just the asserted subset.
            expect(verdict).toEqual(snapshot[`${file}::${c.name}`]);
        } finally {
            set.dispose();
        }
    });
});

describe('canonical.json', () => {
    const f = read('canonical.json');
    for (const c of f.cases as J[]) it(c.name, () => {
        if (c.error) {
            expect(() => engine.canonicalize(c.value)).toThrowError(expect.objectContaining({ code: c.error }));
        } else {
            expect(engine.canonicalize(c.value)).toBe(c.canonical);
        }
    });
});

describe('verify.json (signed documents produced by the Rust generator, verified by the WASM build)', () => {
    const f = read('verify.json');
    for (const c of f.cases as J[]) it(c.name, () => {
        const input = { ...f.base_input, ...c.input };
        if (c.expect.ok) {
            const r = engine.verify(c.doc, input);
            expect(r.version).toBe(c.expect.version);
            if (c.expect.hash) expect(r.hash).toBe(c.expect.hash);
            if (c.expect.engine_too_old !== undefined) expect(r.engine_too_old).toBe(c.expect.engine_too_old);
        } else {
            let err: unknown;
            try { engine.verify(c.doc, input); } catch (e) { err = e; }
            expect(err).toBeInstanceOf(RulesEngineError);
            expect((err as RulesEngineError).code).toBe(c.expect.code);
        }
    });
});
