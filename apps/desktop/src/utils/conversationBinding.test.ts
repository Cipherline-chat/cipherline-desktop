import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const mem = new Map<string, string>();
const fakeStore = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
};
vi.mock('./secureLocalStore', () => ({ default: fakeStore, secureLocalStore: fakeStore }));

const { judgeConversationBinding, noteSenderDeviceBound, senderDeviceHasBound } = await import('./conversationBinding');

const ME = 'me';
const base = { myUserId: ME, deliveredConversationId: 'conv-a', senderUserId: 'bob', senderDeviceId: 'dev-1' };

beforeEach(() => mem.clear());

describe('judgeConversationBinding', () => {
    it('present but wrong cv -> mismatch', () => {
        expect(judgeConversationBinding({ ...base, bound: 'conv-b' })).toBe('mismatch');
    });
    it('present and right cv -> ok', () => {
        expect(judgeConversationBinding({ ...base, bound: 'conv-a' })).toBe('ok');
    });
    it('missing cv from a device never seen binding -> ok', () => {
        expect(judgeConversationBinding({ ...base, bound: undefined })).toBe('ok');
    });
    it('missing cv from a device that has bound before -> rejected', () => {
        noteSenderDeviceBound(ME, 'bob', 'dev-1');
        expect(judgeConversationBinding({ ...base, bound: undefined })).toBe('unbound_after_bound');
    });
    it('the bound record is per sender device and per sender user', () => {
        noteSenderDeviceBound(ME, 'bob', 'dev-1');
        expect(judgeConversationBinding({ ...base, senderDeviceId: 'dev-2', bound: undefined })).toBe('ok');
        expect(judgeConversationBinding({ ...base, senderUserId: 'carol', bound: undefined })).toBe('ok');
    });
    it('a missing sender device id cannot be tracked -> ok', () => {
        noteSenderDeviceBound(ME, 'bob', 'dev-1');
        expect(judgeConversationBinding({ ...base, senderDeviceId: undefined, bound: undefined })).toBe('ok');
    });
    it('the record is per account and lives under the classified key', () => {
        noteSenderDeviceBound(ME, 'bob', 'dev-1');
        expect(senderDeviceHasBound('other-me', 'bob', 'dev-1')).toBe(false);
        expect([...mem.keys()]).toEqual([`kv_cvbound_v1_${ME}`]);
    });
    it('a corrupt record reads as empty (permissive), never throws', () => {
        mem.set(`kv_cvbound_v1_${ME}`, '{not json');
        expect(judgeConversationBinding({ ...base, bound: undefined })).toBe('ok');
    });
});

// Every send call site must pass the conversation id (5th argument).
describe('every encryptAndAddress call passes a conversation id', () => {
    const root = join(__dirname, '..');
    const files: string[] = [];
    const walk = (d: string) => {
        for (const n of readdirSync(d)) {
            const p = join(d, n);
            if (statSync(p).isDirectory()) walk(p);
            else if (/\.(ts|tsx)$/.test(n) && !/\.test\./.test(n)) files.push(p);
        }
    };
    walk(root);

    function topLevelArgCount(src: string, open: number): number {
        let depth = 0, args = 0, tokenSinceComma = false;
        for (let i = open; i < src.length; i++) {
            const ch = src[i];
            if (ch === '(' || ch === '[' || ch === '{') { if (depth === 1) tokenSinceComma = true; depth++; }
            else if (ch === ')' || ch === ']' || ch === '}') { depth--; if (depth === 0) return args + (tokenSinceComma ? 1 : 0); }
            else if (ch === ',' && depth === 1) { if (tokenSinceComma) args++; tokenSinceComma = false; }
            else if (depth === 1 && !/\s/.test(ch)) tokenSinceComma = true;
        }
        return -1;
    }

    const CALL = /(?<![.\w])(?:deps\.)?encryptAndAddress\(/g;

    it('finds the real call sites (non-vacuous)', () => {
        const hits = files.flatMap(f => [...readFileSync(f, 'utf8').matchAll(CALL)]);
        expect(hits.length).toBeGreaterThanOrEqual(13);
    });

    it('passes >= 5 arguments at each', () => {
        const bad: string[] = [];
        for (const f of files) {
            const src = readFileSync(f, 'utf8');
            for (const m of src.matchAll(CALL)) {
                const before = src.slice(Math.max(0, m.index! - 20), m.index!);
                if (/function\s*$/.test(before)) continue; // the definition
                const n = topLevelArgCount(src, m.index! + m[0].length - 1);
                if (n < 5) bad.push(`${f.slice(root.length)}:${src.slice(0, m.index!).split('\n').length} (${n} args)`);
            }
        }
        expect(bad).toEqual([]);
    });
});
