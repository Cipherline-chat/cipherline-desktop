import { describe, it } from 'vitest';
import * as crypto from 'crypto';
import { secureLocalStore } from './secureLocalStore';
import * as messageStore from './messageStore';
/** Measuring tool, skipped unless CL_FREEZE_BENCH=1 and node --expose-gc (RAM round 2): JS heap held by a loaded history + load time + longest stretch. */
const RUN = process.env.CL_FREEZE_BENCH === '1';
const U = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const message = (i: number) => ({
    id: crypto.randomUUID(), conversation_id: 'c', channel_id: 'cccccccc-aaaa-4bbb-8ccc-333333333333', server_id: 'ssssssss-aaaa-4bbb-8ccc-333333333333',
    sender_user_id: U[i % 3], sender_device_id: U[(i % 3)] + '-d', sender_username: ['Mira', 'Jun', 'Dawson'][i % 3],
    content: { type: 'text', text: `message ${i} - ${'lorem ipsum dolor sit amet '.repeat(1 + (i % 4))}` },
    timestamp: new Date(1_760_000_000_000 + i * 60_000).toISOString(), status: 'delivered',
    reactions: i % 7 === 0 ? [{ emoji: '👍', count: 2, user_ids: [U[0], U[1]] }] : undefined,
});
describe.skipIf(!RUN)('history heap', () => {
    it('prints heap + time', async () => {
        const m = new Map<string, string>(); const s = secureLocalStore as any;
        s.getItem = (k: string) => m.get(k) ?? null; s.setItem = (k: string, v: string) => { m.set(k, v); };
        s.removeItem = (k: string) => { m.delete(k); }; s.keysWithPrefix = (p: string) => [...m.keys()].filter(k => k.startsWith(p));
        s.hydrateMessages = async () => {}; s.whenAccountReady = async () => {}; s.isAccountReady = () => true;
        let last = 0; let longest = 0;
        (globalThis as any).scheduler = { yield: () => { const now = performance.now(); longest = Math.max(longest, now - last); return new Promise<void>(r => setTimeout(() => { last = performance.now(); r(); }, 0)); } };
        const gc = (globalThis as any).gc as () => void; const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed / 1048576; };
        for (const n of [3000, 30000]) {
            messageStore._resetForTest(); m.clear();
            const key = messageStore.threadKey('channel', 'u', 'c');
            const chunks = Math.ceil(n / 500);
            for (let c = 0; c < chunks; c++) m.set(`${key}~k${c}`, JSON.stringify(Array.from({ length: Math.min(500, n - c * 500) }, (_, i) => message(c * 500 + i))));
            m.set(`${key}~m`, JSON.stringify({ v: 1, n: chunks }));
            const h0 = heap(); longest = 0; last = performance.now(); const t = performance.now();
            void 0; const out = await messageStore.loadAll('channel', 'u');
            const total = performance.now() - t; longest = Math.max(longest, performance.now() - last);
            const h1 = heap();
            require('fs').appendFileSync('/tmp/claude-1001/s/018139402616/scratchpad/heap.txt', `HEAP n=${n} heapMB=${(h1 - h0).toFixed(2)} stored=${[...m.values()].reduce((a, v) => a + v.length, 0) / 1048576 | 0} loadMs=${total.toFixed(0)} longestMs=${longest.toFixed(1)} kept=${out.c.length}\n`);
        }
    });
});
