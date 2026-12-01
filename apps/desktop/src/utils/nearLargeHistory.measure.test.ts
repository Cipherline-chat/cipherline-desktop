/**
 * MEASUREMENT, not a regression test: skipped unless CL_MEASURE=1 (needs `--expose-gc`):
 *   CL_MEASURE=1 CL_MEASURE_MESSAGES=300000 npx vitest run src/utils/nearLargeHistory.measure.test.ts --pool=forks --poolOptions.forks.execArgv=--expose-gc
 * Prints the heap held ABOVE the resident history (which the app already holds in `messageStore`) while the container is built, and the
 * time until the container is complete (= until the host can send its first byte: the manifest needs every record's hash).
 */
import { describe, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { makeSyntheticAccount } from './nearLargeHistory.fixture';
import { ContainerWriter, type ByteSink } from './backupContainer';
import { specsFromVault, fingerprintFromSpecs, fingerprintOfWritten, writeBackupRecords, type BackupPlan } from '../services/backupRecords';

const RUN = process.env.CL_MEASURE === '1';
const MODE = process.env.CL_MEASURE_MODE === 'old' ? 'old' : 'new';
const N = Number(process.env.CL_MEASURE_MESSAGES ?? 300_000);
const gc = (): void => { (globalThis as { gc?: () => void }).gc?.(); };
const used = (): number => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
const mb = (n: number): string => `${(n / 1048576).toFixed(0)} MB`;

describe.skipIf(!RUN)('near history build: memory and time (large synthetic account)', () => {
    it('measures the container build', async () => {
        const acct = makeSyntheticAccount({ messages: N, conversations: 2000 });
        gc(); gc();
        const resident = used();
        let peak = resident;
        let calls = 0; let peakAt = 0;
        // a forced collection every 100 samples, so the number is what is LIVE, not what the collector has not got round to yet
        const sample = (): void => { if (++calls % Number(process.env.CL_GC_EVERY ?? 100) === 0) gc(); const u = used(); if (u > peak) { peak = u; peakAt = calls; } };
        let bytes = 0; let firstWrite = -1;
        const series: string[] = [];
        const t0 = performance.now();
        const sink: ByteSink = {
            async write(b) { bytes += b.length; if (calls % 2000 === 0) { gc(); series.push(mb(used() - resident)); } if (firstWrite < 0) firstWrite = performance.now() - t0; sample(); },
            async writeAt() { /* header / commit slot */ },
        };
        const key = new Uint8Array(32).fill(3);
        const lazy = MODE === 'new';
        const records = await specsFromVault({ meta: { v: 1 }, history: acct.history, channelHistory: acct.channelHistory, lazy });
        sample();
        const plan: BackupPlan = { userId: 'u', fingerprint: lazy ? '' : await fingerprintFromSpecs(records), records, attachmentIds: [], attachmentSizeHints: {} };
        sample();
        const afterPlan = used() - resident;
        const writer = await ContainerWriter.createRaw(key, sink);
        const result = await writeBackupRecords(plan, { fresh: writer }, { prefetch: { concurrency: 6, byteBudget: 96 * 1024 * 1024 } });
        await writer.finish({ userId: 'u', fingerprint: lazy ? await fingerprintOfWritten(plan, result) : plan.fingerprint });
        const total = performance.now() - t0;
        const line = (`[measure ${MODE}] ${N} messages, ${records.length} records, container ${mb(bytes)}: held after plan +${mb(afterPlan)}, peak +${mb(peak - resident)} above resident ${mb(resident)} (peak at sample ${peakAt}, series ${series.join('/')}), first byte written at ${firstWrite.toFixed(0)} ms, container complete (= first byte on the wire) at ${total.toFixed(0)} ms`); appendFileSync(process.env.CL_MEASURE_OUT ?? '/dev/stderr', line + '\n');
    }, 600_000);
});
