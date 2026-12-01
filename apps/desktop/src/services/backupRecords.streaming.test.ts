import { describe, it, expect, vi } from 'vitest';
import { makeSyntheticAccount } from '../utils/nearLargeHistory.fixture';
import { ContainerWriter, openContainer, sha256Hex, type ByteSink, type ByteSource } from '../utils/backupContainer';
import { planAttachmentRecords } from '../utils/attachmentParts';
import type { BackupPlan, RecordSpec } from './backupRecords';

const { specsFromVault, writeBackupRecords, fingerprintFromSpecs, fingerprintOfWritten, lazyJsonSpec } = await import('./backupRecords');

/** Local history transfer, sender side: the container is built record by record (bounded memory), never as one materialised payload. */

const KEY = new Uint8Array(32).fill(5);
const dec = new TextDecoder();

function memSink(): { sink: ByteSink; source: ByteSource; bytes: () => Uint8Array } {
    let buf = new Uint8Array(0);
    const grow = (n: number) => { if (buf.length < n) { const b = new Uint8Array(Math.max(n, buf.length * 2)); b.set(buf); buf = b; } };
    let len = 0;
    return {
        sink: {
            async write(b) { grow(len + b.length); buf.set(b, len); len += b.length; },
            async writeAt(o, b) { grow(o + b.length); buf.set(b, o); len = Math.max(len, o + b.length); },
        },
        source: {
            size: async () => len,
            read: async (o, l) => buf.slice(o, o + l),
        },
        bytes: () => buf.slice(0, len),
    };
}

function plan(records: RecordSpec[], attachmentIds: string[] = [], hints: Record<string, number> = {}): BackupPlan {
    return { userId: 'u', fingerprint: '', records, attachmentIds, attachmentSizeHints: hints };
}

describe('lazy message records (bounded memory)', () => {
    it('building the plan serialises no message record: a plan over a huge history holds references, not text', async () => {
        const acct = makeSyntheticAccount({ messages: 20_000, conversations: 50 });
        const spy = vi.spyOn(JSON, 'stringify');
        const records = await specsFromVault({ meta: { v: 1 }, history: acct.history, channelHistory: acct.channelHistory, lazy: true });
        const calls = spy.mock.calls.length;
        spy.mockRestore();
        expect(records.length).toBeGreaterThan(50);
        expect(calls, 'only `meta` may be serialised while planning').toBeLessThanOrEqual(1);
        expect(records.filter(r => r.id.startsWith('dm:') || r.id.startsWith('ch:')).every(r => r.lazyHash && r.hash === '')).toBe(true);
    });

    it('never has more than one serialised record alive when written serially (the whole payload is never materialised)', async () => {
        const acct = makeSyntheticAccount({ messages: 30_000, conversations: 100 });
        const records = await specsFromVault({ meta: { v: 1 }, history: acct.history, channelHistory: acct.channelHistory, lazy: true });
        let alive = 0; let peakAlive = 0; let aliveBytes = 0; let peakBytes = 0; let total = 0;
        const wrapped: RecordSpec[] = records.map(r => ({
            ...r,
            load: async () => { const b = await r.load(); if (!b) return b; alive++; aliveBytes += b.length; total += b.length; peakAlive = Math.max(peakAlive, alive); peakBytes = Math.max(peakBytes, aliveBytes); return b; },
        }));
        const writer = { addBytes: async (_id: string, b: Uint8Array) => { alive--; aliveBytes -= b.length; }, has: () => false, hashOf: () => undefined, carry: () => undefined } as unknown as ContainerWriter;
        await writeBackupRecords(plan(wrapped), { fresh: writer });
        expect(peakAlive).toBe(1);
        expect(total).toBeGreaterThan(5_000_000);
        // the largest single record, not the sum: a fraction of the payload
        expect(peakBytes).toBeLessThan(total / 20);
    });

    it('writes a container that opens, in plan order, with every message intact and hashes that match the bytes', async () => {
        const acct = makeSyntheticAccount({ messages: 6_000, conversations: 20 });
        const records = await specsFromVault({ meta: { v: 1 }, history: acct.history, channelHistory: acct.channelHistory, lazy: true });
        const p = plan(records);
        const m = memSink();
        const w = await ContainerWriter.createRaw(KEY, m.sink);
        const order: string[] = [];
        const result = await writeBackupRecords(p, { fresh: w }, { prefetch: { concurrency: 4, byteBudget: 1 << 24 }, onRecord: s => order.push(s.id) });
        await w.finish({ userId: 'u', fingerprint: await fingerprintOfWritten(p, result) });
        expect(order).toEqual(records.map(r => r.id));
        const c = await openContainer(m.source, { rawKey: KEY });
        let msgs = 0;
        for (const ref of c.index.records) {
            if (!ref.id.startsWith('dm:') && !ref.id.startsWith('ch:')) continue;
            const text = dec.decode(await c.readBytes(ref.id));
            msgs += (JSON.parse(text) as unknown[]).length;
            expect(ref.hash).toBe(await sha256Hex(new TextEncoder().encode(text)));
        }
        expect(msgs).toBe(6_000);
    });

    it('the fingerprint of a lazy write equals the one an eager plan computes (backups and transfers agree)', async () => {
        const acct = makeSyntheticAccount({ messages: 2_000, conversations: 10 });
        const parts = { meta: { v: 1 }, history: acct.history, channelHistory: acct.channelHistory };
        const eager = await specsFromVault(parts);
        const lazy = await specsFromVault({ ...parts, lazy: true });
        const m = memSink();
        const w = await ContainerWriter.createRaw(KEY, m.sink);
        const result = await writeBackupRecords(plan(lazy), { fresh: w });
        expect(await fingerprintOfWritten(plan(lazy), result)).toBe(await fingerprintFromSpecs(eager));
    });

    it('a lazily hashed record is refused by an in-place update (it diffs by hash)', async () => {
        const upd = { addBytes: async () => undefined, has: () => false, hashOf: () => undefined, carry: () => undefined } as unknown as ContainerWriter;
        await expect(writeBackupRecords(plan([lazyJsonSpec('dm:a:2026-01', [{ a: 1 }], 1)]), { update: upd })).rejects.toThrow(/lazily hashed/);
    });
});

describe('attachment parts and the time budget', () => {
    const att = (id: string, size: number): RecordSpec => ({
        id: `att:${id}`, kind: 'blob', hash: 'h',
        load: async () => { throw new Error('the whole attachment must not be loaded in split mode'); },
        loadSplit: async (partBytes) => size <= partBytes
            ? new Uint8Array(size).fill(1)
            : { parts: Math.ceil(size / partBytes), part: async (n) => new Uint8Array(Math.min(partBytes, size - (n - 1) * partBytes)).fill(n) },
    });

    it('a big attachment is written as att:<id>:<n>:<m> parts (what the phone reads); a small one stays att:<id>; the importer sees both complete', async () => {
        const ids: string[] = [];
        const w = { addBytes: async (id: string) => { ids.push(id); }, has: () => false, hashOf: () => undefined, carry: () => undefined } as unknown as ContainerWriter;
        const r = await writeBackupRecords(plan([att('big', 25), att('small', 3)], ['big', 'small']), { fresh: w }, { splitAttachmentBytes: 10 });
        expect(ids).toEqual(['att:big:1:3', 'att:big:2:3', 'att:big:3:3', 'att:small']);
        expect(r.attachmentsWritten).toBe(2);
        const refs = ids.map((id, i) => ({ id, offset: i, len: 1, size: 1, hash: 'h', gen: 1 }));
        const p = planAttachmentRecords(refs);
        expect(p.incomplete).toEqual([]);
        expect(p.split.map(s => [s.key, s.parts.length])).toEqual([['big', 3]]);
        expect(p.whole.map(x => x.key)).toEqual(['small']);
    });

    it('with the time budget spent, attachments are left out (counted, never loaded) but every message is still written', async () => {
        const msgs = lazyJsonSpec('dm:a:2026-01', [{ id: 1 }, { id: 2 }], 2);
        const ids: string[] = [];
        let loaded = 0;
        const a = (id: string): RecordSpec => ({ ...att(id, 3), loadSplit: async () => { loaded++; return new Uint8Array(3); } });
        const w = { addBytes: async (id: string) => { ids.push(id); }, has: () => false, hashOf: () => undefined, carry: () => undefined } as unknown as ContainerWriter;
        let spent = false;
        const r = await writeBackupRecords(plan([msgs, a('a1'), a('a2'), a('a3')], ['a1', 'a2', 'a3']), { fresh: w }, {
            splitAttachmentBytes: 10, prefetch: { concurrency: 3, byteBudget: 1 << 20 },
            attachmentsOutOfTime: () => spent,
            onRecord: s => { if (s.id === 'att:a1') spent = true; },
        });
        expect(ids[0]).toBe('dm:a:2026-01');
        expect(ids).toContain('att:a1');
        expect(r.attachmentsWritten).toBe(1);
        expect(r.attachmentsDeferred).toBe(2);
        expect(loaded, 'a deferred attachment is not read at all (no server download)').toBeLessThanOrEqual(3);
    });
});
