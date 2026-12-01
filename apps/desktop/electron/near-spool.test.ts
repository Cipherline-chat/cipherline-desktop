import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isNearSpoolName, sweepNearSpool } from './near-spool';
import { formatTrailDetail } from './near-diag';

describe('near spool sweep', () => {
    it('removes leftover transfer spools (and only those) from the staging dir', async () => {
        const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nsp-'));
        for (const n of ['near-history-1700000000000.enc', 'near-history-1700000000001.enc.partial', 'backup-2026.enc', 'near-history-x.enc', 'notes.txt']) await fs.promises.writeFile(path.join(dir, n), 'x');
        expect(await sweepNearSpool(dir)).toBe(2);
        expect((await fs.promises.readdir(dir)).sort()).toEqual(['backup-2026.enc', 'near-history-x.enc', 'notes.txt']);
        expect(await sweepNearSpool(path.join(dir, 'missing'))).toBe(0);
        expect(isNearSpoolName('near-history-5.enc')).toBe(true);
        await fs.promises.rm(dir, { recursive: true, force: true });
    });
});

describe('near:prepare trail fields', () => {
    it('keeps sizes, counts and timings and drops anything else', () => {
        const d = formatTrailDetail({ stage: 'done', msgs: 210000, msgs_total: 210000, atts: 5, atts_total: 9, left_out: 4, bytes: 90000000, ms: 61000, heap_mb: 800, text: 'hello', stage2: 'x' });
        expect(d).toBe('stage=done msgs=210000 msgs_total=210000 atts=5 atts_total=9 left_out=4 bytes=90000000 ms=61000 heap_mb=800');
        expect(formatTrailDetail({ stage: 'whatever' })).toBe('');
    });
});
