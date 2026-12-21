import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { vault, master, fake } = await vi.hoisted(async () => {
const nodeCrypto = await import('crypto');
const nodeOs = await import('os');
const vault = new Map<string, string>();
const master = nodeCrypto.randomBytes(32);
const rb = await import('./record-binding');
const fake = {
    get: (k: string) => vault.get(k) ?? null,
    keys: () => [...vault.keys()],
    set: (k: string, v: string) => { vault.set(k, v); },
    setDeferred: (k: string, v: string) => { vault.set(k, v); },
    flush: () => {},
    hasPendingWrites: () => false,
    whenDurable: () => Promise.resolve(),
    deleteDeferred: (k: string) => { vault.delete(k); },
    sealBlob: (name: string, plain: string) => JSON.stringify(rb.encryptEntry(master, name, plain, true)),
    openBlob: (name: string, text: string) => { try { return rb.decryptEntry(master, name, JSON.parse(text)); } catch { return null; } },
    profileDir: () => nodeOs.tmpdir(),
};
return { vault, master, fake };
});
vi.mock('./storage', () => ({ secureStore: fake }));
void master;

import { classifyChannelNonce, recordChannelNonce, flushChannelReplayLedger, resetChannelReplayForNewKey, __testing, CHANNEL_REPLAY_LEDGER_MAX } from './channel-replay';
import { SEG_SIZE, segFile, SegWriter, type SegJob } from './replay-segments';

let dir: string;
const CH = '622108d3-0000-4000-8000-000000000001';
const nonce = (i: number) => Buffer.from(`n${String(i).padStart(10, '0')}`).toString('base64');
const files = () => fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort();
const restart = () => __testing.reset();

beforeEach(() => {
    vault.clear();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-seg-'));
    __testing.useDir(dir);
    __testing.reset();
});
afterEach(() => { __testing.reset(); __testing.useDir(null); fs.rmSync(dir, { recursive: true, force: true }); });

function record(from: number, to: number) {
    for (let i = from; i < to; i++) recordChannelNonce(CH, nonce(i), `m${i}`, 'AAAA');
}

describe('channel replay ledger on disk (segments)', () => {
    it('writes one small file per 1,000 entries, only the newest is rewritten, and a restart still catches a replay', () => {
        record(0, 2500);
        flushChannelReplayLedger();
        expect(files()).toEqual([segFile(0), segFile(1), segFile(2)]);
        const m0 = fs.statSync(path.join(dir, segFile(0))).mtimeMs;
        const t2 = fs.readFileSync(path.join(dir, segFile(2)), 'utf8');
        record(2500, 2600);
        flushChannelReplayLedger();
        expect(fs.statSync(path.join(dir, segFile(0))).mtimeMs).toBe(m0);
        expect(fs.readFileSync(path.join(dir, segFile(2)), 'utf8')).not.toBe(t2);
        expect(vault.has('__chan_replay__')).toBe(false);

        restart();
        expect(classifyChannelNonce(CH, nonce(5), 'someone-else', 'AAAA')).toBe('replay');
        expect(classifyChannelNonce(CH, nonce(5), 'm5', 'AAAA')).toBe('same');
        expect(classifyChannelNonce(CH, nonce(99999), 'x', 'AAAA')).toBe('new');
        expect(__testing.state().size).toBe(2600);
    });

    it('imports the old vault entry once, then drops it', async () => {
        // An older build's ledger: written through the same recorder, then moved back into the vault entry.
        record(0, 1500);
        flushChannelReplayLedger();
        const all = files().flatMap(n => JSON.parse(fake.openBlob(`channel-replay-electron/${vault.get('__chan_replay_seg__')}/${Number(n.slice(4, 14))}`, fs.readFileSync(path.join(dir, n), 'utf8'))!));
        for (const n of files()) fs.unlinkSync(path.join(dir, n));
        vault.set('__chan_replay__', JSON.stringify(all));
        restart();
        expect(classifyChannelNonce(CH, nonce(1499), 'other', 'AAAA')).toBe('replay');
        expect(vault.has('__chan_replay__')).toBe(true); // not until it is safe on disk
        flushChannelReplayLedger();
        expect(files()).toHaveLength(2);
        expect(vault.has('__chan_replay__')).toBe(false);
        restart();
        expect(classifyChannelNonce(CH, nonce(1499), 'other', 'AAAA')).toBe('replay');
    });

    it('keeps at least the cap and deletes only whole old segments', () => {
        record(0, CHANNEL_REPLAY_LEDGER_MAX + 2500);
        flushChannelReplayLedger();
        expect(files()[0]).toBe(segFile(2));
        expect(files()).toHaveLength(31);
        restart();
        classifyChannelNonce(CH, nonce(1), 'x', 'AAAA'); // loads
        expect(__testing.state().size).toBeLessThanOrEqual(CHANNEL_REPLAY_LEDGER_MAX);
        expect(classifyChannelNonce(CH, nonce(CHANNEL_REPLAY_LEDGER_MAX + 2499), 'other', 'AAAA')).toBe('replay');
    });

    it('one unreadable segment is set aside, the rest loads and saving carries on (review S1)', () => {
        record(0, 2500);
        flushChannelReplayLedger();
        fs.writeFileSync(path.join(dir, segFile(0)), 'garbage');
        restart();
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(classifyChannelNonce(CH, nonce(2000), 'x', 'AAAA')).toBe('replay'); // segments 1 and 2 still count
        expect(__testing.state().loadState).toBe('loaded');
        expect(fs.readdirSync(dir).some(n => n.startsWith(segFile(0)) && n.includes('.unreadable-'))).toBe(true);
        record(5000, 5010);
        flushChannelReplayLedger();
        restart();
        expect(classifyChannelNonce(CH, nonce(5005), 'other', 'AAAA')).toBe('replay');
        err.mockRestore();
    });

    it('a segment that cannot be READ (I/O error) still holds every write', () => {
        record(0, 1200);
        flushChannelReplayLedger();
        fs.rmSync(path.join(dir, segFile(0)));
        fs.mkdirSync(path.join(dir, segFile(0))); // a directory where a file should be: readFileSync throws EISDIR
        restart();
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        classifyChannelNonce(CH, nonce(1), 'x', 'AAAA');
        expect(__testing.state().loadState).toBe('failed');
        err.mockRestore();
    });

    it('files made under an earlier vault key are moved aside and the ledger saves again (review R2)', () => {
        record(0, 1500);
        flushChannelReplayLedger();
        expect(vault.has('__chan_replay_seg__')).toBe(true);
        // Any re-key path other than the factory-reset hook: the new vault has no anchor, the old folder is still there.
        vault.delete('__chan_replay_seg__');
        restart();
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(classifyChannelNonce(CH, nonce(3), 'x', 'AAAA')).toBe('new');
        expect(__testing.state().loadState).toBe('loaded');
        expect(fs.readdirSync(path.dirname(dir)).some(n => n.startsWith(`${path.basename(dir)}.stale-`))).toBe(true);
        record(9000, 9010);
        flushChannelReplayLedger();
        expect(files()).toEqual([segFile(0)]);
        restart();
        expect(classifyChannelNonce(CH, nonce(9005), 'other', 'AAAA')).toBe('replay');
        err.mockRestore();
        for (const n of fs.readdirSync(path.dirname(dir))) if (n.startsWith(`${path.basename(dir)}.stale-`)) fs.rmSync(path.join(path.dirname(dir), n), { recursive: true, force: true });
    });

    it('factory reset deletes the folder and a writer from before it cannot add files (review R2)', async () => {
        record(0, 10);
        flushChannelReplayLedger();
        expect(files()).toHaveLength(1);
        record(10, 20); // pending, not yet written
        resetChannelReplayForNewKey();
        vault.delete('__chan_replay_seg__'); // the vault itself was wiped
        expect(fs.existsSync(dir)).toBe(false);
        flushChannelReplayLedger();
        expect(fs.existsSync(dir)).toBe(false);
        expect(classifyChannelNonce(CH, nonce(5), 'x', 'AAAA')).toBe('new');
        record(100, 105);
        flushChannelReplayLedger();
        expect(files()).toEqual([segFile(0)]);
        restart();
        expect(classifyChannelNonce(CH, nonce(102), 'other', 'AAAA')).toBe('replay');
        expect(classifyChannelNonce(CH, nonce(5), 'other', 'AAAA')).toBe('new');
    });

    it('an older background job never renames over a newer quit flush (review S2)', async () => {
        const w = new SegWriter(0);
        const mk = (gen: number, text: string): SegJob => ({ dir, writes: [{ s: 0, text }], keep: [0, 0], gen, endG: 1 });
        const slow = w.runAsync(mk(1, 'OLD'));
        // Wait until job 1 has started its temp file, then let the quit flush land while job 1 awaits its fsync.
        for (let i = 0; i < 1000 && !fs.existsSync(path.join(dir, `${segFile(0)}.1.tmp`)); i++) await new Promise(r => setImmediate(r));
        expect(fs.existsSync(path.join(dir, `${segFile(0)}.1.tmp`))).toBe(true);
        w.runSync(mk(2, 'NEW'));
        await slow;
        expect(fs.readFileSync(path.join(dir, segFile(0)), 'utf8')).toBe('NEW');
        expect(fs.readdirSync(dir).filter(n => n.endsWith('.tmp'))).toEqual([]);
    });

    it('leftover temp files of an interrupted write are removed at load', () => {
        record(0, 5);
        flushChannelReplayLedger();
        fs.writeFileSync(path.join(dir, `${segFile(0)}.7.tmp`), 'x');
        restart();
        classifyChannelNonce(CH, nonce(1), 'x', 'AAAA');
        expect(fs.readdirSync(dir).filter(n => n.endsWith('.tmp'))).toEqual([]);
    });

    it('a missing middle file renumbers instead of trusting the gap', () => {
        record(0, 3000);
        flushChannelReplayLedger();
        fs.unlinkSync(path.join(dir, segFile(1)));
        restart();
        expect(classifyChannelNonce(CH, nonce(10), 'x', 'AAAA')).toBe('replay');
        flushChannelReplayLedger();
        expect(files()).toEqual([segFile(0), segFile(1)]);
        restart();
        expect(classifyChannelNonce(CH, nonce(2999), 'x', 'AAAA')).toBe('replay');
        expect(classifyChannelNonce(CH, nonce(1500), 'x', 'AAAA')).toBe('new');
    });

    it('the background write lands and records its progress', async () => {
        vi.useFakeTimers();
        try {
            record(0, 10);
            await vi.advanceTimersByTimeAsync(2100);
            vi.useRealTimers();
            await __testing.settle();
            expect(files()).toEqual([segFile(0)]);
            expect(__testing.state().confirmedG).toBe(10);
            expect(__testing.state().dirty).toBe(false);
        } finally { vi.useRealTimers(); }
        expect(SEG_SIZE).toBe(1000);
    });
});
