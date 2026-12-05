/**
 * Crash signature from a Windows minidump: exception code + the module that
 * contains the faulting address + the offset inside it. Nothing else leaves
 * the dump — no memory, no stacks, no paths (module BASENAME only, charset
 * restricted). See electron/crash-strike.ts and the 2026-12-02 worklog.
 *
 * Why: renderer_gone exit=0xC000001D (STATUS_ILLEGAL_INSTRUCTION, Chromium's
 * IMMEDIATE_CRASH ud2) carries no information about WHICH check fired. With
 * the module + RVA a Chromium/Electron symbol server (or `llvm-symbolizer`
 * against the matching electron.exe PDB) names the function.
 *
 * Pure and total: a short, malformed or non-minidump buffer returns null.
 */

const MDMP = 0x504d444d; // 'MDMP' little-endian
const STREAM_MODULE_LIST = 4;
const STREAM_EXCEPTION = 6;
const MODULE_ENTRY_SIZE = 108;
const MAX_STREAMS = 64;
const MAX_MODULES = 4096;

export interface MinidumpSignature {
    /** e.g. 0xc000001d */
    exceptionCode: string;
    /** Basename of the module holding the faulting address, or 'unknown' (JIT / unbacked code). */
    module: string;
    /** Offset of the faulting address inside that module, e.g. 0x1a2b3c; '0x0' when module is unknown. */
    rva: string;
}

const SAFE_NAME = /^[A-Za-z0-9_.+-]{1,64}$/;

function hex(n: bigint | number): string { return `0x${n.toString(16)}`; }

export function parseMinidumpSignature(buf: Uint8Array): MinidumpSignature | null {
    try {
        if (buf.byteLength < 32) return null;
        const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        if (v.getUint32(0, true) !== MDMP) return null;
        const nStreams = v.getUint32(8, true);
        const dirRva = v.getUint32(12, true);
        if (nStreams === 0 || nStreams > MAX_STREAMS) return null;
        let exc: { size: number; rva: number } | null = null;
        let mods: { size: number; rva: number } | null = null;
        for (let i = 0; i < nStreams; i++) {
            const o = dirRva + i * 12;
            if (o + 12 > buf.byteLength) return null;
            const type = v.getUint32(o, true);
            const size = v.getUint32(o + 4, true);
            const rva = v.getUint32(o + 8, true);
            if (type === STREAM_EXCEPTION) exc = { size, rva };
            else if (type === STREAM_MODULE_LIST) mods = { size, rva };
        }
        // MINIDUMP_EXCEPTION_STREAM: ThreadId u32, pad u32, then MINIDUMP_EXCEPTION
        // { ExceptionCode u32, Flags u32, Record u64, ExceptionAddress u64, ... }.
        if (!exc || exc.size < 32 || exc.rva + 32 > buf.byteLength) return null;
        const code = v.getUint32(exc.rva + 8, true);
        const addr = v.getBigUint64(exc.rva + 24, true);
        const out: MinidumpSignature = { exceptionCode: hex(code), module: 'unknown', rva: '0x0' };
        if (mods && mods.rva + 4 <= buf.byteLength) {
            const count = Math.min(v.getUint32(mods.rva, true), MAX_MODULES);
            for (let i = 0; i < count; i++) {
                const o = mods.rva + 4 + i * MODULE_ENTRY_SIZE;
                if (o + MODULE_ENTRY_SIZE > buf.byteLength) break;
                const base = v.getBigUint64(o, true);
                const size = BigInt(v.getUint32(o + 8, true));
                if (addr < base || addr >= base + size) continue;
                out.rva = hex(addr - base);
                out.module = moduleBasename(v, buf.byteLength, v.getUint32(o + 20, true));
                break;
            }
        }
        return out;
    } catch {
        return null;
    }
}

function moduleBasename(v: DataView, total: number, nameRva: number): string {
    if (nameRva + 4 > total) return 'unknown';
    const bytes = Math.min(v.getUint32(nameRva, true), 1024);
    if (nameRva + 4 + bytes > total) return 'unknown';
    let s = '';
    for (let i = 0; i + 1 < bytes; i += 2) s += String.fromCharCode(v.getUint16(nameRva + 4 + i, true));
    const base = s.split(/[\\/]/).pop() ?? '';
    return SAFE_NAME.test(base) ? base : 'unknown';
}

/** `code=0xc000001d module=electron.exe rva=0x1a2b3c` — one perf-log-safe line. */
export function formatMinidumpSignature(s: MinidumpSignature): string {
    return `code=${s.exceptionCode} module=${s.module} rva=${s.rva}`;
}
