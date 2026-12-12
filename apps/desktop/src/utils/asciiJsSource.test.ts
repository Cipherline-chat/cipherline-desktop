import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, writeFileSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { escapeNonAsciiJs, escapeRegexLiterals, isAscii } from './asciiJsSource';
import { parseAst } from 'rollup/parseAst';
import { RNNOISE_INLINE_WORKLET_SOURCE } from './rnnoiseInWorkletSource';
import rnnoiseGlueRaw from '@shiguredo/rnnoise-wasm?raw';

/** Evaluate an expression-bodied snippet and return its value. */
const run = (src: string): unknown => new Function(`return (${src});`)();

describe('escapeNonAsciiJs', () => {
    it('returns ASCII input unchanged (same string, no copy)', () => {
        const s = 'const a = "plain"; // nothing to do';
        expect(escapeNonAsciiJs(s)).toBe(s);
    });

    it('produces pure ASCII for comments, strings, templates, regexes and identifiers', () => {
        const src = `
            // 一度の呼び出し — a comment
            /* 音声 ── block */
            const café = 'naïve — “quoted”';
            const t = \`tmpl ✓ \${café}\`;
            const re = /[à-ÿ]+/;
        `;
        const out = escapeNonAsciiJs(src);
        expect(isAscii(out)).toBe(true);
    });

    it('preserves the VALUE of string, template and regex literals', () => {
        const cases = [
            `'naïve — “quoted” ✓'`,
            '`tmpl ✓ ${"é"}`',
            `"emoji 🎉 pair"`,
            `/[à-ÿ]+/.test("ça")`,
            `/🎉/u.test("x🎉y")`,
            `[..."a🎉b"].length`,
            `(() => { const café = 1; return café + 1; })()`,
        ];
        for (const c of cases) {
            const escaped = escapeNonAsciiJs(c);
            expect(isAscii(escaped)).toBe(true);
            expect(run(escaped)).toEqual(run(c));
        }
    });

    it('leaves a character alone when a backslash escapes it (an identity escape)', () => {
        // "\é" is the string "é"; escaping it would give a backslash-escaped backslash followed by the letters u00e9.
        const src = '"\\é"';
        const out = escapeNonAsciiJs(src);
        expect(run(out)).toBe(run(src));
        expect(out).toBe(src);
    });

    it('still escapes after an EVEN run of backslashes (an escaped backslash)', () => {
        const src = '"\\\\é"'; // the string backslash + é
        const out = escapeNonAsciiJs(src);
        expect(isAscii(out)).toBe(true);
        expect(run(out)).toBe(run(src));
    });
});

describe('worklet sources stay one-byte (renderer memory)', () => {
    it('the vendored RNNoise glue becomes pure ASCII once escaped (what the build serves)', () => {
        // It ships Japanese JSDoc; unescaped, V8 holds the whole ~4.8 MB worklet
        // source two bytes per character.
        expect(isAscii(rnnoiseGlueRaw)).toBe(false);
        expect(isAscii(escapeNonAsciiJs(rnnoiseGlueRaw))).toBe(true);
    });

    it.each([
        ['rnnoiseInWorkletSource.ts', 'export const RNNOISE_INLINE_WORKLET_SOURCE'],
        ['rnnoiseWorkletSource.ts', 'export const RNNOISE_WORKLET_SOURCE'],
        ['agcWorkletSource.ts', 'export const AGC_WORKLET_SOURCE'],
        ['speexLightWorkletSource.ts', 'export const SPEEX_LIGHT_WORKLET_SOURCE'],
    ])('%s: the worklet template text itself is ASCII', (file, marker) => {
        // The kernels are escaped at build time (vite.config.ts), but the
        // template around them is ours — one em dash in a comment inside it
        // doubles the size of the whole assembled source again.
        const text = readFileSync(join(__dirname, file), 'utf8');
        const at = text.indexOf(marker);
        expect(at).toBeGreaterThan(-1);
        expect(isAscii(text.slice(at))).toBe(true);
    });
});

describe('escaped RNNoise inline worklet source still evaluates as a real ES module', () => {
    const globalsToClean: string[] = [];
    afterEach(() => {
        for (const key of globalsToClean) delete (globalThis as unknown as Record<string, unknown>)[key];
        globalsToClean.length = 0;
    });

    it('registers rnnoise-inline-worklet with a constructable processor class', async () => {
        const escaped = escapeNonAsciiJs(RNNOISE_INLINE_WORKLET_SOURCE);
        expect(isAscii(escaped)).toBe(true);
        const registered: Record<string, unknown> = {};
        const g = globalThis as unknown as Record<string, unknown>;
        g.registerProcessor = (name: string, ctor: unknown) => { registered[name] = ctor; };
        g.AudioWorkletProcessor = class { port = { onmessage: null, postMessage: () => { /* noop */ } }; };
        g.sampleRate = 48000;
        globalsToClean.push('registerProcessor', 'AudioWorkletProcessor', 'sampleRate');
        const tmpFile = join(tmpdir(), `rnnoise-ascii-smoke-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
        writeFileSync(tmpFile, escaped);
        try {
            await import(/* @vite-ignore */ `file://${tmpFile}`);
        } finally {
            unlinkSync(tmpFile);
        }
        expect(typeof registered['rnnoise-inline-worklet']).toBe('function');
        const Ctor = registered['rnnoise-inline-worklet'] as new () => unknown;
        expect(() => new Ctor()).not.toThrow();
    }, 60_000);
});

describe('escapeRegexLiterals (build step: keep chunks one-byte)', () => {
    const fix = (code: string) => escapeRegexLiterals(code, parseAst(code));
    // Same matches before and after, on inputs that exercise each escaped character.
    const cases: Array<[string, string[]]> = [
        ['/[\\s\u2010-\u2015\u2212\ufe58\uff0d-]+/g', ['a\u2014b', 'x\u2212y', 'plain', 'a-b c']],
        ['/[\u1d00\u0299]/g', ['\u1d00\u0299 x', 'none']],
        ['/^\ud83d\ude00+$/u', ['\ud83d\ude00\ud83d\ude00', 'x']],
        ['/[\ud83d\ude00-\ud83d\ude4f]/u', ['\ud83d\ude03', 'a']],
        ['/[\ud83d\ude00]/', ['\ud83d', '\ude00', 'a']],
        ['/\u00e9t\u00e9/i', ['\u00c9T\u00c9', 'ete']],
    ];
    for (const [lit, inputs] of cases) {
        it(`keeps ${lit} matching the same`, () => {
            const src = JSON.parse(`"${lit.replace(/\\/g, '\\\\')}"`) as string; // the literal as real source text
            // eslint-disable-next-line no-control-regex
            expect(/[^\x00-\x7f]/.test(src)).toBe(true); // not vacuous: the source really holds the characters
            const before = run(src) as RegExp;
            const out = fix(`const r = ${src};`);
            // eslint-disable-next-line no-control-regex
            expect(/[^\x00-\xff]/.test(out)).toBe(false);
            const after = run(out.slice('const r = '.length, -1)) as RegExp;
            expect(after.flags).toBe(before.flags);
            for (const raw of inputs) {
                const input = JSON.parse(`"${raw}"`) as string;
                expect(input.replace(after, '_')).toBe(input.replace(before, '_'));
            }
        });
    }
    it('leaves strings, templates and comments alone', () => {
        const code = 'const a = "\u2014"; const b = `\u2014`; /* \u2014 */ const r = /\u2014/;';
        const out = fix(code);
        expect(out).toBe('const a = "\u2014"; const b = `\u2014`; /* \u2014 */ const r = /\\u2014/;');
    });
    it('keeps an identity escape verbatim (cannot be rewritten safely)', () => {
        const code = 'const r = /\\\u00e9/;';
        expect(fix(code)).toBe(code);
    });
});
