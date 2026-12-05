import { describe, it, expect } from 'vitest';
import { parseMinidumpSignature, formatMinidumpSignature } from './minidump-signature';
import { CrashStrikeStore, isIllegalInstructionExit, STRIKE_TTL_MS } from './crash-strike';
import { newestDumpSignature, pruneDumps, DUMP_KEEP } from './crash-dumps';

/** Synthetic minidump: header, 2 streams (module list, exception), one module. */
function dump(opts: { addr: bigint; base: bigint; size: number; name: string; code?: number }): Uint8Array {
    const buf = new Uint8Array(512); const v = new DataView(buf.buffer);
    v.setUint32(0, 0x504d444d, true); v.setUint32(8, 2, true); v.setUint32(12, 32, true);
    // dir[0] module list @ 200, dir[1] exception @ 100
    v.setUint32(32, 4, true); v.setUint32(36, 4 + 108, true); v.setUint32(40, 200, true);
    v.setUint32(44, 6, true); v.setUint32(48, 168, true); v.setUint32(52, 100, true);
    v.setUint32(100 + 8, opts.code ?? 0xC000001D, true); v.setBigUint64(100 + 24, opts.addr, true);
    v.setUint32(200, 1, true);
    v.setBigUint64(204, opts.base, true); v.setUint32(212, opts.size, true); v.setUint32(204 + 20, 400, true);
    v.setUint32(400, opts.name.length * 2, true);
    for (let i = 0; i < opts.name.length; i++) v.setUint16(404 + i * 2, opts.name.charCodeAt(i), true);
    return buf;
}

describe('parseMinidumpSignature', () => {
    it('names the exception code, module basename (not the path) and offset', () => {
        const s = parseMinidumpSignature(dump({ addr: 0x7ff600123456n, base: 0x7ff600000000n, size: 0x2000000, name: 'C:\\Users\\king\\AppData\\Local\\Cipherline\\electron.exe' }));
        expect(s).toEqual({ exceptionCode: '0xc000001d', module: 'electron.exe', rva: '0x123456' });
        expect(formatMinidumpSignature(s!)).toBe('code=0xc000001d module=electron.exe rva=0x123456');
        expect(JSON.stringify(s)).not.toContain('king');
    });
    it('control: an address outside every module is reported as unknown (JIT / unbacked code)', () => {
        expect(parseMinidumpSignature(dump({ addr: 0x1000n, base: 0x7ff600000000n, size: 0x1000, name: 'a.dll' })))
            .toEqual({ exceptionCode: '0xc000001d', module: 'unknown', rva: '0x0' });
    });
    it('rejects a module name outside the safe charset', () => {
        expect(parseMinidumpSignature(dump({ addr: 0x10n, base: 0n, size: 0x100, name: 'a b;c.dll' }))!.module).toBe('unknown');
    });
    it('is total: garbage, truncated and empty input return null', () => {
        expect(parseMinidumpSignature(new Uint8Array(0))).toBeNull();
        expect(parseMinidumpSignature(new Uint8Array(64))).toBeNull();
        expect(parseMinidumpSignature(dump({ addr: 1n, base: 0n, size: 2, name: 'a.dll' }).slice(0, 120))).toBeNull();
    });
});

describe('CrashStrikeStore', () => {
    const mem = () => { const f: Record<string, string> = {}; return { f, fs: {
        readFileSync: (p: string) => { if (!(p in f)) throw new Error('ENOENT'); return f[p]; },
        writeFileSync: (p: string, d: string) => { f[p] = d; },
        renameSync: (a: string, b: string) => { f[b] = f[a]; delete f[a]; },
    } }; };
    it('only 0xC000001D strikes (signed and unsigned); an access violation does not', () => {
        expect(isIllegalInstructionExit(-1073741795)).toBe(true);
        expect(isIllegalInstructionExit(0xC000001D)).toBe(true);
        expect(isIllegalInstructionExit(-1073741819)).toBe(false);
        const m = mem(); const s = new CrashStrikeStore(m.fs, () => 'x.json', true);
        expect(s.note(-1073741819, 1000)).toBe(false);
        expect(s.active(1001)).toBe(false);
    });
    it('strikes, persists across a new instance (next launch) and expires', () => {
        const m = mem(); const a = new CrashStrikeStore(m.fs, () => 'x.json', true);
        expect(a.note(-1073741795, 5000)).toBe(true);
        const b = new CrashStrikeStore(m.fs, () => 'x.json', true);
        expect(b.active(5000 + 1)).toBe(true);
        expect(b.active(5000 + STRIKE_TTL_MS)).toBe(false);
    });
    it('disabled store keeps the strike in memory only', () => {
        const m = mem(); const a = new CrashStrikeStore(m.fs, () => 'x.json', false);
        a.note(-1073741795, 1); expect(a.active(2)).toBe(true); expect(Object.keys(m.f)).toEqual([]);
    });
});

describe('dump scan + prune', () => {
    const files = (spec: Record<string, { m: number; b: Uint8Array }>) => ({
        readdirSync: () => Object.keys(spec),
        statSync: (p: string) => { const e = spec[p.split('/').pop()!]; return { mtimeMs: e.m, size: e.b.length }; },
        readFileSync: (p: string) => spec[p.split('/').pop()!].b,
        unlinkSync: (p: string) => { delete spec[p.split('/').pop()!]; },
    });
    const j = (a: string, b: string) => `${a}/${b}`;
    const d = dump({ addr: 0x20n, base: 0x0n, size: 0x100, name: 'electron.exe' });
    it('reads the newest dump at/after the crash time; ignores older and non-dumps', () => {
        const fs = files({ 'old.dmp': { m: 100, b: d }, 'new.dmp': { m: 900, b: d }, 'x.txt': { m: 950, b: d } });
        expect(newestDumpSignature(fs, 'd', 500, j)).toBe('code=0xc000001d module=electron.exe rva=0x20');
        expect(newestDumpSignature(fs, 'd', 1000, j)).toBeNull();
    });
    it('prunes beyond DUMP_KEEP and anything older than 7 days', () => {
        const spec: Record<string, { m: number; b: Uint8Array }> = {};
        for (let i = 0; i < DUMP_KEEP + 2; i++) spec[`${i}.dmp`] = { m: 1_000_000 - i, b: d };
        spec['ancient.dmp'] = { m: 1, b: d };
        const removed = pruneDumps(files(spec), 'd', 1_000_000 + 3600_000, j);
        expect(removed).toBeGreaterThanOrEqual(2);
        expect(Object.keys(spec).length).toBeLessThanOrEqual(DUMP_KEEP);
    });
});
