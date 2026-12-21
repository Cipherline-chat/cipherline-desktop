import { describe, it } from 'vitest';
import * as crypto from 'crypto';
import { secureLocalStore } from './secureLocalStore';
import * as messageStore from './messageStore';

/** Measuring tool, skipped unless CL_FREEZE_BENCH=1: renderer cost of persisting ONE new message
 *  into a thread of N cached messages. before = whole-thread JSON.stringify (the old saveAll cost),
 *  after = real messageStore.saveAll (changed chunk only). Also counts bytes handed to setItem. */
const RUN = process.env.CL_FREEZE_BENCH === '1';
const message = (i: number) => ({
    id: crypto.randomUUID(), channel_id: 'c', sender_id: crypto.randomUUID(), sender_device_id: crypto.randomUUID(),
    sender_display_name: 'Someone', content: `message ${i} - ${'lorem ipsum dolor sit amet '.repeat(1 + (i % 4))}`,
    created_at: new Date(1_760_000_000_000 + i * 60_000).toISOString(), epoch: 3,
    reactions: i % 7 === 0 ? { up: ['a', 'b'] } : {}, reply_to: null, edited_at: null, decrypt_state: 'ok',
});
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

describe.skipIf(!RUN)('history save cost per new message', () => {
    it('prints before/after', () => {
        const m = new Map<string, string>();
        const s = secureLocalStore as any;
        let bytes = 0;
        s.getItem = (k: string) => m.get(k) ?? null;
        s.setItem = (k: string, v: string) => { bytes += v.length; m.set(k, v); };
        s.removeItem = (k: string) => { m.delete(k); };
        s.keysWithPrefix = (p: string) => [...m.keys()].filter(k => k.startsWith(p));
        const rows: string[] = ['N | before ms | after ms | before KB | after KB'];
        for (const n of [500, 1000, 3000, 10000]) {
            messageStore._resetForTest(); m.clear();
            let thread: any[] = Array.from({ length: n }, (_, i) => message(i));
            messageStore.saveAll('channel', 'u', { c: thread });
            const before: number[] = [], after: number[] = []; let b = 0;
            for (let r = 0; r < 15; r++) {
                thread = [...thread, message(n + r)];
                let t = performance.now(); const str = JSON.stringify(thread); before.push(performance.now() - t); b = str.length;
                bytes = 0; t = performance.now(); messageStore.saveAll('channel', 'u', { c: thread }); after.push(performance.now() - t);
            }
            rows.push(`${n} | ${median(before).toFixed(2)} | ${median(after).toFixed(2)} | ${(b / 1024).toFixed(0)} | ${(bytes / 1024).toFixed(0)}`);
        }
        console.log('\n' + rows.join('\n'));
    });
});
