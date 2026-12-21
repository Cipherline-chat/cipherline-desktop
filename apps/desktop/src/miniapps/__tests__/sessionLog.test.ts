import { describe, expect, it, vi } from 'vitest';
import { SessionLog } from '../sync/sessionLog';
import { EventReader, NOBODY, SKIPPED_TYPE, skippedEvent, type OpenedEvent, type OpenResult, type SealedEvent } from '../sync/eventReader';

const A = 'b'.repeat(26), B = 'c'.repeat(26);
const rec = (seq: number, author: string | null = A, sealed: unknown = { ok: true }): SealedEvent => ({ seq, author, sealed });
const opened = (e: SealedEvent, over: Partial<Extract<OpenResult, { ok: true }>> = {}): OpenResult => ({ ok: true, signer: e.author ?? NOBODY, device: 'd1', type: 't', body: e.seq, client_event_id: `c${e.seq}`, ...over });

function mk(open: (e: SealedEvent) => Promise<OpenResult> = async (e) => opened(e)) {
    const got: OpenedEvent[] = [];
    const refetch = vi.fn();
    const skipped = vi.fn();
    const reader = new EventReader(open, skipped);
    const log = new SessionLog({ read: r => reader.read(r), deliver: e => got.push(e), refetchAfter: refetch });
    return { log, got, reader, refetch, skipped, seqs: () => got.map(e => e.seq), shown: () => got.filter(e => e.type !== SKIPPED_TYPE).map(e => e.seq) };
}

describe('session log', () => {
    it('delivers in seq order, once, whatever order and how many times records arrive', async () => {
        const { log, seqs } = mk();
        await log.push([rec(2), rec(1), rec(2)]);
        await log.push([rec(1), rec(3)]);
        expect(seqs()).toEqual([1, 2, 3]);
    });

    it('a gap asks for a refetch instead of skipping ahead', async () => {
        const { log, seqs, refetch } = mk();
        await log.push([rec(1), rec(3)]);
        expect(seqs()).toEqual([1]);
        expect(refetch).toHaveBeenCalledWith(1);
        await log.fetched([rec(2)]);
        expect(seqs()).toEqual([1, 2, 3]);
    });

    it('a gap the server cannot fill is asked about once, and again when the next live record comes', async () => {
        const { log, refetch } = mk();
        await log.push([rec(3)]);
        await log.fetched([]);
        await log.fetched([rec(3)]);
        expect(refetch).toHaveBeenCalledTimes(1);
        await log.push([rec(4)]);
        expect(refetch).toHaveBeenCalledTimes(2);
    });

    it('never delivers what the app already loaded itself', async () => {
        const { log, seqs } = mk();
        log.advanceTo(5);
        await log.push([rec(4), rec(5), rec(6)]);
        expect(seqs()).toEqual([6]);
    });
});

describe('reading records (M5, contract 7.1a)', () => {
    it('what does not open, or was signed by somebody else, is never shown; its number is still delivered', async () => {
        const { log, seqs, shown, skipped, got } = mk(async (e) => (e.seq === 2 ? { ok: false, reason: 'bad_signature' } : opened(e, e.seq === 3 ? { signer: B } : {})));
        await log.push([rec(1), rec(2), rec(3), rec(4)]);
        expect(shown()).toEqual([1, 4]);
        expect(seqs()).toEqual([1, 2, 3, 4]);
        expect(got[1]).toEqual({ seq: 2, type: 'cl.skipped', body: { sv: 1 }, author: NOBODY, client_event_id: 'skipped-2' });
        expect(skipped.mock.calls).toEqual([[2, 'bad_signature'], [3, 'signer_mismatch']]);
    });

    it('a signed record counts once, whatever number the server gives it', async () => {
        const { reader } = mk(async (e) => opened(e, { client_event_id: (e.sealed as { id: string }).id, device: (e.sealed as { dev?: string }).dev ?? 'd1' }));
        const read = async (seq: number, id: string, dev?: string) => (await reader.read(rec(seq, A, { id, dev }))).type;
        expect(await read(5, 'move-1')).toBe('t');
        expect(await read(9, 'move-1')).toBe(SKIPPED_TYPE);
        reader.restart(); // `state.load` again
        expect(await read(5, 'move-1')).toBe('t');
        expect(await read(9, 'move-1')).toBe(SKIPPED_TYPE);
        expect(await read(6, 'move-1', 'd2')).toBe('t');
        expect(await read(7, 'move-2')).toBe('t');
    });

    it('a repeat stays a repeat when the server names somebody else (or nobody) as its author', async () => {
        const { reader } = mk(async (e) => opened(e, { client_event_id: 'move-1' }));
        expect((await reader.read(rec(1, null))).type).toBe(SKIPPED_TYPE);
        expect((await reader.read(rec(2, A))).type).toBe(SKIPPED_TYPE);
        expect((await reader.read(rec(1, A))).type).toBe('t');
    });

    it('a record that fails its checks cannot use up the id of the real one', async () => {
        const { reader } = mk(async (e) => (e.seq === 1 ? { ok: false, reason: 'bad_signature' } : opened(e, { client_event_id: 'move-1' })));
        expect((await reader.read(rec(1))).type).toBe(SKIPPED_TYPE);
        expect((await reader.read(rec(2))).type).toBe('t');
    });

    it('remembers why its view is not the whole story', async () => {
        const bad = (reason: Extract<OpenResult, { ok: false }>['reason']) => mk(async () => ({ ok: false, reason })).reader;
        const forged = bad('bad_signature'); await forged.read(rec(1));
        expect([forged.locked, forged.incomplete]).toEqual([null, false]); // everybody drops a forged record
        const keyless = bad('no_key'); await keyless.read(rec(1)); await keyless.read(rec(2));
        expect(keyless.locked).toEqual({ rec: rec(1), kind: 'event' });
        const gone = bad('no_author'); await gone.read(rec(1));
        expect(gone.incomplete).toBe(true);
        gone.restart();
        expect(gone.incomplete).toBe(false);
        await gone.read(rec(2, null, null));
        expect(gone.incomplete).toBe(true);
    });

    it('a stored event can not pretend to come from the host', async () => {
        const { reader, skipped } = mk(async (e) => opened(e, { type: 'cl.other' }));
        expect(await reader.read(rec(1))).toEqual(skippedEvent(1));
        expect(skipped).toHaveBeenCalledWith(1, 'host_type');
    });
});
