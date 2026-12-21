import { describe, it } from 'vitest';
import * as crypto from 'crypto';
import { secureLocalStore } from './secureLocalStore';
import * as messageStore from './messageStore';

/** Measuring tool, skipped unless CL_FREEZE_BENCH=1 (speed-hunt 2026-12-18): the longest stretch messageStore.loadAll
 *  keeps the main thread without yielding, for one long channel. "whole parse" = parsing every chunk in one go (what
 *  loadAll did before it yielded inside a thread). Yields are counted through scheduler.yield. */
const RUN = process.env.CL_FREEZE_BENCH === '1';
const message = (i: number) => ({
    id: crypto.randomUUID(), channel_id: 'c', sender_id: crypto.randomUUID(), sender_device_id: crypto.randomUUID(),
    sender_display_name: 'Someone', content: `message ${i} - ${'lorem ipsum dolor sit amet '.repeat(1 + (i % 4))}`,
    created_at: new Date(1_760_000_000_000 + i * 60_000).toISOString(), epoch: 3,
    reactions: i % 7 === 0 ? { up: ['a', 'b'] } : {}, reply_to: null, edited_at: null, decrypt_state: 'ok',
});
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

describe.skipIf(!RUN)('history load: longest main-thread stretch', () => {
    it('prints before/after', async () => {
        const m = new Map<string, string>();
        const s = secureLocalStore as any;
        s.getItem = (k: string) => m.get(k) ?? null;
        s.setItem = (k: string, v: string) => { m.set(k, v); };
        s.removeItem = (k: string) => { m.delete(k); };
        s.keysWithPrefix = (p: string) => [...m.keys()].filter(k => k.startsWith(p));
        s.hydrateMessages = async () => {};
        s.whenAccountReady = async () => {};
        s.isAccountReady = () => true;
        let last = 0; let longest = 0;
        (globalThis as any).scheduler = { yield: () => { const now = performance.now(); longest = Math.max(longest, now - last); return new Promise<void>(r => setTimeout(() => { last = performance.now(); r(); }, 0)); } };
        const rows: string[] = ['N | whole parse ms | longest stretch ms (after) | MB'];
        for (const n of [3000, 10000, 30000]) {
            messageStore._resetForTest(); m.clear();
            messageStore.saveAll('channel', 'u', { c: Array.from({ length: n }, (_, i) => message(i)) });
            const keys = [...m.keys()].filter(k => k.includes('~k'));
            const whole: number[] = [], after: number[] = [];
            for (let r = 0; r < 5; r++) {
                const t = performance.now(); for (const k of keys) JSON.parse(m.get(k)!); whole.push(performance.now() - t);
                messageStore._resetForTest();
                longest = 0; last = performance.now();
                await messageStore.loadAll('channel', 'u');
                longest = Math.max(longest, performance.now() - last);
                after.push(longest);
            }
            const mb = keys.reduce((a, k) => a + m.get(k)!.length, 0) / 1048576;
            rows.push(`${n} | ${median(whole).toFixed(1)} | ${median(after).toFixed(1)} | ${mb.toFixed(1)}`);
        }
        delete (globalThis as any).scheduler;
        console.log('\n' + rows.join('\n'));
    });
});
