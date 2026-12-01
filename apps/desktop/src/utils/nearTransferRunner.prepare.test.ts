import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('./nearHistoryTransfer', () => ({ sendHistoryOverNear: h.send, receiveHistoryOverNear: vi.fn() }));

import { NearTransferRunner } from './nearTransferRunner';
import type { NearHistoryPort, PrepareProgress } from './nearHistoryPort';
import { transferBannerView } from './nearTransferView';
import type { NearSnapshot } from '../types/near';

beforeEach(() => { h.send.mockReset(); });

const snap = (state: string): NearSnapshot => ({ seq: 1, role: 'own_sender', state } as unknown as NearSnapshot);
const ctx = { device: 'Pixel 9', direction: 'send' as const, eta: null, controls: { pause: true, cancel: true, details: true } };

describe('sender preparation progress and diagnostics', () => {
    it('the runner exposes "N of M messages" while the container is built, clears it after, and records what was left out', async () => {
        const seen: (PrepareProgress | null)[] = [];
        const port: NearHistoryPort = {
            estimate: async () => null, importContainer: async () => ({ messages: 0, attachments: 0 }),
            writeContainer: async (_s, o) => { o.onProgress?.({ messages: 12_400, totalMessages: 210_000, attachments: 0, totalAttachments: 9 }); return { attachmentsLeftOut: 4 }; },
        };
        h.send.mockImplementation(async (o: { writeContainer: (s: never) => Promise<void> }) => { await o.writeContainer({} as never); });
        const r = new NearTransferRunner();
        r.subscribe(() => seen.push(r.getSnapshot().prep));
        await r.startSend({ api: {} as never, port, includeAttachments: true, device: 'Pixel 9' });
        expect(seen.some(p => p?.messages === 12_400 && p.totalMessages === 210_000)).toBe(true);
        expect(r.getSnapshot()).toMatchObject({ prep: null, attachmentsLeftOut: 4, running: false });
    });

    it('the banner says "Preparing your history: 12,400 of 210,000 messages" instead of staying silent', () => {
        const v = transferBannerView(snap('approved'), { ...ctx, prep: { messages: 12_400, totalMessages: 210_000 } });
        expect(v).toMatchObject({ kind: 'preparing', description: 'Preparing your history: 12,400 of 210,000 messages', progress: { pct: 5, state: 'moving' } });
        expect(v?.actions).toEqual(['cancel']);
        expect(transferBannerView(snap('approved'), ctx)).toBeNull(); // control: no preparation, no banner
    });

    it('the sent banner names attachments that did not make it', () => {
        const v = transferBannerView(snap('done'), { ...ctx, attachmentsLeftOut: 3 });
        expect(v?.kind).toBe('done');
        expect(v?.description).toMatch(/3 attachments/);
    });

    it('writes near:prepare rows (start, built, outcome) with sizes, counts and timings only, and a failure says failed / aborted', async () => {
        const rows: Record<string, unknown>[] = [];
        const api = { nearTrace: async (f: Record<string, unknown>) => { rows.push(f); } } as never;
        const port: NearHistoryPort = { estimate: async () => null, importContainer: async () => ({ messages: 0, attachments: 0 }), writeContainer: async () => ({ attachmentsLeftOut: 2 }) };
        h.send.mockImplementation(async (o: { writeContainer: (s: never) => Promise<void>; onBuilt: (n: number) => void }) => { await o.writeContainer({} as never); o.onBuilt(90_000_000); });
        let t = 1000;
        await new NearTransferRunner().startSend({ api, port, includeAttachments: true, device: 'x', now: () => (t += 500) });
        expect(rows.map(r => r.stage)).toEqual(['start', 'done']);
        expect(rows[1]).toMatchObject({ bytes: 90_000_000, left_out: 2 });
        for (const row of rows) expect(Object.keys(row).every(k => ['stage', 'ms', 'msgs', 'msgs_total', 'atts', 'atts_total', 'bytes', 'left_out', 'heap_mb'].includes(k))).toBe(true);

        rows.length = 0;
        h.send.mockImplementation(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); });
        await new NearTransferRunner().startSend({ api, port, includeAttachments: true, device: 'x' });
        expect(rows.map(r => r.stage)).toEqual(['start', 'aborted']);
        rows.length = 0;
        h.send.mockImplementation(async () => { throw new Error('boom'); });
        await new NearTransferRunner().startSend({ api, port, includeAttachments: true, device: 'x' });
        expect(rows.map(r => r.stage)).toEqual(['start', 'failed']);
    });
});
