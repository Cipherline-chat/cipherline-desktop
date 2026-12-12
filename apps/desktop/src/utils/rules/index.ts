/**
 * Typed wrapper over the `cl-rules` WebAssembly engine (crates/cl-rules, moderation plan decision 10: ONE rule engine,
 * native on phones, WASM on desktop). Phase 3a: the engine and this API only. Nothing calls it from the composer or the
 * message list yet (Phase 3b does that).
 *
 * LAZY: importing this module costs nothing. `loadRulesEngine()` is the only thing that touches the 1.4 MB module
 * (a dynamic import of the base64 build, exactly like clAudioSources.ts does for the audio engine), and the result is memoised.
 *
 *   const engine = await loadRulesEngine();
 *   const set = engine.load(doc, { expected_server_id, signers, cached });   // verifies signature + signer + anti-rollback + chain
 *   const verdict = set.evaluate({ channel_id, now, author }, { text }, 'pre_send');
 *   set.dispose();
 *
 * The engine reads no clock and does no I/O: the caller supplies `now`, the recent-message window, the already-decrypted
 * custom lists, and the set of devices trusted to sign (it never decides who holds MANAGE_SAFETY / MANAGE_AUTOMATIONS).
 *
 * A WebAssembly trap (a Rust panic: the engine is built panic=abort) throws `RulesEngineError('engine_trapped')` and
 * invalidates every loaded set (`RuleSetHandle.alive` turns false); reload them. That is a bug to report, never a verdict.
 */
import type {
    RuleEvalContext, RuleEvalMessage, RuleEvalMode, RuleLoadResult, RuleSetDocument, RuleVerdict, RuleVerifyInput,
    RuleVerifyResult, RulesEngineCapabilities, RulesErrorCode, RuleSetBody,
} from '@cipherline/shared';

export { canonicalJson, CanonicalJsonError } from './canonical';

export class RulesEngineError extends Error {
    readonly code: RulesErrorCode;
    constructor(code: RulesErrorCode, message: string) {
        super(message);
        this.name = 'RulesEngineError';
        this.code = code;
    }
}

export interface RuleSetHandle {
    readonly info: RuleLoadResult;
    /** False after `dispose()` or after the engine trapped and was rebuilt. */
    readonly alive: boolean;
    evaluate(context: RuleEvalContext, message: RuleEvalMessage, mode: RuleEvalMode): RuleVerdict;
    dispose(): void;
}

export type ListsInput = Record<string, string[]>;

export interface RulesEngine {
    capabilities(): RulesEngineCapabilities;
    /** Canonical JSON exactly as the signer and verifier see it. Throws `non_canonical` for floats / unsafe integers. */
    canonicalize(value: unknown): string;
    /** The bytes to Ed25519-sign: domain prefix + canonical JSON of the document WITHOUT `sig_b64`. */
    signingBytes(doc: RuleSetBody): Uint8Array;
    /** Chain hash (hex) of a document; the next version's `prev_hash`. Signature excluded. */
    contentHash(doc: RuleSetBody): string;
    /** sha256 (hex) of the canonical entries array: a list's `content_hash`. */
    listHash(entries: string[]): string;
    /** Hash of the folded text, for the caller's duplicate-message window (`RuleEvalContext.recent`). */
    fingerprint(text: string): string | null;
    /** Verify only (signature, signer permission, anti-rollback, chain). Throws RulesEngineError. */
    verify(doc: RuleSetDocument, input: RuleVerifyInput): RuleVerifyResult;
    /** Verify, then compile. `lists` are the caller's already-decrypted / preset lists keyed by list id. */
    load(doc: RuleSetDocument, input: RuleVerifyInput, lists?: ListsInput): RuleSetHandle;
    /**
     * Compile a body that is ALREADY trusted (test vectors, or data the caller verified itself). Never pass network data here.
     * @internal
     */
    loadUnverified(body: RuleSetBody, lists?: ListsInput): RuleSetHandle;
}

interface Exports {
    memory: WebAssembly.Memory;
    clr_alloc(len: number): number;
    clr_dealloc(ptr: number, len: number): void;
    clr_call(ptr: number, len: number): number;
    clr_result_ptr(): number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

let memo: Promise<RulesEngine> | null = null;

/** Lazily instantiate the engine once. Rejects (and forgets the memo) if the module cannot be built. */
export function loadRulesEngine(): Promise<RulesEngine> {
    if (!memo) {
        memo = instantiate().catch(e => { memo = null; throw e; });
    }
    return memo;
}

/** Test hook: drop the memoised engine so the next load re-instantiates. */
export function resetRulesEngineForTests(): void {
    memo = null;
}

/**
 * The module's bytes. Fetched from the bundled `cl_rules.wasm` file first (next-ram-diet, 2026-12-10): the base64 module
 * is a 1.9 MB script whose source text AND string literal the renderer then keeps for the rest of the session (measured:
 * two 1.84 MB strings in every heap snapshot after the engine loaded), where fetched bytes are garbage once compiled.
 * Same bytes, same origin as the JS chunks; the base64 module stays as the fallback for anything that cannot fetch the
 * file (tests in Node, an unexpected packaging), so a failed fetch never costs the feature.
 */
async function wasmBytes(): Promise<BufferSource> {
    try {
        const { default: url } = await import('./cl_rules.wasm?url');
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (!WebAssembly.validate(buf)) throw new Error('not a wasm module');
        return buf;
    } catch {
        const { CL_RULES_WASM_BASE64 } = await import('./clRulesWasmBase64');
        const bin = atob(CL_RULES_WASM_BASE64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
    }
}

async function instantiate(): Promise<RulesEngine> {
    return build(await wasmBytes());
}

/** Build an engine from raw module bytes (tests use this to run the checked-in .wasm directly). */
export async function rulesEngineFromBytes(bytes: BufferSource): Promise<RulesEngine> {
    return build(bytes);
}

async function build(bytes: BufferSource): Promise<RulesEngine> {
    const module = await WebAssembly.compile(bytes);
    let instance = await WebAssembly.instantiate(module, {});
    let generation = 0;

    const call = <T>(req: Record<string, unknown>): T => {
        const x = instance.exports as unknown as Exports;
        const body = enc.encode(JSON.stringify(req));
        let ptr = 0;
        try {
            ptr = x.clr_alloc(body.length);
            new Uint8Array(x.memory.buffer, ptr, body.length).set(body);
            const len = x.clr_call(ptr, body.length);
            const out = dec.decode(new Uint8Array(x.memory.buffer, x.clr_result_ptr(), len));
            x.clr_dealloc(ptr, body.length);
            const res = JSON.parse(out) as { ok: boolean; result?: T; error?: { code: RulesErrorCode; message: string } };
            if (!res.ok) throw new RulesEngineError(res.error!.code, res.error!.message);
            return res.result as T;
        } catch (e) {
            if (e instanceof RulesEngineError) throw e;
            // A trap leaves the instance in an unknown state: rebuild it and invalidate every handle.
            generation++;
            instance = new WebAssembly.Instance(module, {}); // synchronous: an already-compiled module
            throw new RulesEngineError('engine_trapped', e instanceof Error ? e.message : String(e));
        }
    };

    const makeHandle = (info: RuleLoadResult & { handle: number }): RuleSetHandle => {
        const gen = generation;
        let disposed = false;
        const { handle, ...rest } = info;
        return {
            info: rest,
            get alive() { return !disposed && gen === generation; },
            evaluate(context, message, mode) {
                if (disposed || gen !== generation) throw new RulesEngineError('unknown_handle', 'this rule set was disposed or the engine was rebuilt; load it again');
                return call<RuleVerdict>({ op: 'evaluate', handle, mode, context, message });
            },
            dispose() {
                if (disposed) return;
                disposed = true;
                if (gen === generation) call({ op: 'drop', handle });
            },
        };
    };

    const strip = (doc: object): object => {
        const { sig_b64: _sig, ...rest } = doc as Record<string, unknown>;
        void _sig;
        return rest;
    };

    return {
        capabilities: () => call<RulesEngineCapabilities>({ op: 'capabilities' }),
        canonicalize: value => call<{ canonical: string }>({ op: 'canonicalize', value }).canonical,
        signingBytes: doc => {
            const b64 = call<{ bytes_b64: string }>({ op: 'signing_bytes', doc: strip(doc) }).bytes_b64;
            const bin = atob(b64);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
        },
        contentHash: doc => call<{ hash: string }>({ op: 'content_hash', doc: strip(doc) }).hash,
        listHash: entries => call<{ hash: string }>({ op: 'list_hash', entries }).hash,
        fingerprint: text => call<{ fingerprint: string | null }>({ op: 'fingerprint', text }).fingerprint,
        verify: (doc, input) => call<RuleVerifyResult>({ op: 'verify', doc, input }),
        load: (doc, input, lists) => makeHandle(call({ op: 'load', doc, input, lists: lists ?? {} })),
        loadUnverified: (body, lists) => makeHandle(call({ op: 'load_unverified', body, lists: lists ?? {} })),
    };
}
