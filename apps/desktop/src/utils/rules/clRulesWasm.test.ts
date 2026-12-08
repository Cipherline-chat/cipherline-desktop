import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CL_RULES_WASM_BASE64, CL_RULES_WASM_SHA256 } from './clRulesWasmBase64';
import { rulesEngineFromBytes } from './index';

/**
 * Catches a STALE engine binary. cl_rules.wasm is built from crates/cl-rules (scripts/build-rules-wasm.sh) and installed
 * with apps/desktop/scripts/gen-cl-rules-wasm.mjs, which records the crate commit and the sha256 in cl_rules.wasm.json and
 * writes the base64 module the renderer loads. This test fails when any of those disagree, or when the crate's sources have
 * moved on since the binary was built. Fix: rebuild and re-run the generator (docs/plans/mod-phase3-engine.md, "Rebuilding the wasm").
 *
 * The public desktop repo carries no binary: its CI builds one from crates/cl-rules and installs it only if it matches the
 * json record (`gen-cl-rules-wasm.mjs --from-record`) before these tests run.
 */
const here = dirname(fileURLToPath(import.meta.url));
const wasm = readFileSync(join(here, 'cl_rules.wasm'));
const meta = JSON.parse(readFileSync(join(here, 'cl_rules.wasm.json'), 'utf8')) as { crateCommit: string; sha256: string; bytes: number };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
// The recorded commit is a commit of the DEVELOPMENT repo. The public snapshot has its own history (one commit per release),
// where comparing it means nothing; there the rebuild-and-compare above is the check.
const inDevRepo = existsSync(join(here, '../../../../../scripts/release/export-public-desktop.sh'));

describe('cl_rules.wasm', () => {
    it('the sha256 on disk matches cl_rules.wasm.json', () => {
        expect(sha(wasm)).toBe(meta.sha256);
        expect(wasm.length).toBe(meta.bytes);
    });

    it('the base64 module the app loads decodes to the same bytes', () => {
        expect(CL_RULES_WASM_SHA256).toBe(meta.sha256);
        expect(Buffer.from(CL_RULES_WASM_BASE64, 'base64').equals(wasm)).toBe(true);
    });

    it('is a valid WebAssembly module with the C ABI the wrapper calls and no imports', () => {
        const mod = new WebAssembly.Module(wasm);
        expect(WebAssembly.Module.imports(mod)).toEqual([]);
        const names = WebAssembly.Module.exports(mod).map(e => e.name);
        for (const n of ['memory', 'clr_alloc', 'clr_dealloc', 'clr_call', 'clr_result_ptr']) expect(names, n).toContain(n);
    });

    it('the installed .wasm file and the base64 build behave identically', async () => {
        const e = await rulesEngineFromBytes(wasm);
        expect(e.capabilities().engine_level).toBe(2);
        expect(e.canonicalize({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    });

    it.skipIf(!inDevRepo)('was built from the current crate sources (no commit has touched them since)', () => {
        let head: string;
        try {
            const paths = ['crates/cl-rules/src', 'crates/cl-rules/wasm', 'crates/cl-rules/Cargo.toml', 'crates/cl-rules/Cargo.lock',
                'crates/cl-rules/rust-toolchain.toml', 'scripts/build-rules-wasm.sh'].map(p => `../../../../../${p}`);
            head = execFileSync('git', ['log', '-1', '--format=%H', '--', ...paths], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        } catch { return; // no git (a source tarball): the sha checks above are all there is
        }
        if (!head) return; // shallow clone without the history
        expect(meta.crateCommit, 'crates/cl-rules changed after cl_rules.wasm was built: scripts/build-rules-wasm.sh + node apps/desktop/scripts/gen-cl-rules-wasm.mjs').toBe(head);
    });
});
