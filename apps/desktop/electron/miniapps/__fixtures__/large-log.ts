/**
 * A session's log as the server holds it, sealed for real, in the sizes that decide whether an app opens at all: three members, each with a
 * device key of their own, and no saved state. Used by largeLog.e2e.test.ts (Node) and large-log-harness.ts (real Electron).
 */
import crypto from 'node:crypto';
import { sealRecord } from '../crypto';

export const INSTALL = '11111111-1111-4111-8111-111111111111';
export const CHANNEL = '22222222-2222-4222-8222-222222222222';
export const channelKey = crypto.createHash('sha256').update('large log test').digest();

export interface Row { seq: number; author_user_id: string; author_device_id: string; client_event_id: string; epoch: number; nonce: string; ct: string; sig: string }
export type SnapRow = Omit<Row, 'seq'> & { upto_seq: number };
export interface Person { user: string; device: string; app: string; ik: string; key: crypto.KeyObject }

/** The same keys in every process that loads this file (the Electron run has a server and a main process). */
const person = (n: number): Person => {
    const seed = crypto.createHash('sha256').update(`large log person ${n}`).digest();
    const key = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
    const pub = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }) as Buffer;
    return {
        user: `0000000${n}-0000-4000-8000-000000000000`, device: `000000d${n}-0000-4000-8000-000000000000`, app: 'abc'[n % 3].repeat(26),
        ik: pub.subarray(pub.length - 32).toString('base64'), key,
    };
};
export const people: Person[] = [person(1), person(2), person(3)];
export const deps = (p: Person) => ({ getChannelKey: () => Buffer.from(channelKey), signDigest: (d: Buffer) => crypto.sign(null, d, p.key) });

/** One entry as `p`'s computer would store it. `bytes` is about what it is in the app's JSON. */
export function entry(p: Person, seq: number, bytes: number, mark = ''): Row {
    const id = `ev-${p.device.slice(0, 8)}-${seq}`;
    const text = (mark + `entry ${seq} of a long game, `.repeat(Math.ceil(bytes / 20))).slice(0, Math.max(1, bytes - 150));
    const ctx = { channel_id: CHANNEL, epoch: 1, install_id: INSTALL, session_id: INSTALL, kind: 'event' as const, author_user_id: p.user, author_device_id: p.device, client_event_id: id };
    const s = sealRecord(deps(p), ctx, 'add', { sv: 1, n: seq, text }, { a: p.app });
    return { seq, author_user_id: p.user, author_device_id: p.device, client_event_id: id, epoch: 1, nonce: s.nonce_b64, ct: s.ciphertext_b64, sig: s.signature_b64 };
}

export const makeLog = (entries: number, bytesEach: number, mark = ''): Row[] => Array.from({ length: entries }, (_, i) => entry(people[i % 3], i + 1, bytesEach, mark));

/** The server's rule for who may store a state (contract §7.4). */
export function maySave(rows: Row[], saved: number, upto: number, manager: boolean): boolean {
    const since = rows.filter((r) => r.seq > saved && r.seq <= upto);
    const bytes = since.reduce((n, r) => n + (r.ct.length * 3) / 4, 0);
    return manager ? since.length >= 200 || bytes >= 1024 * 1024 : since.length >= 2000 || bytes >= 10 * 1024 * 1024;
}
