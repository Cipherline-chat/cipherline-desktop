import { describe, it, expect, afterEach } from 'vitest';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import {
    MessageType, FLAG_NO_AUTO_START, encodeMessage, decodeMessage, messageLength, pairsToRecord, recordToPairs,
    type DbusMessage, type Variant,
} from './dbus-wire';
import { DbusConnection, DbusError, openSecretService } from './secret-service-client';
import { repairOsCryptDuplicates, OS_CRYPT_V2_SCHEMA } from './oscrypt-duplicate-repair';

/**
 * The real client over a real Unix socket, against a FAKE bus + Secret
 * Service speaking the wire protocol (SASL, Hello, then the subset the repair
 * uses). It models what matters about GNOME Keyring: a session belongs to the
 * connection that opened it, locked items have no secret, Set replaces
 * attributes. The real thing is exercised by scripts/oscrypt-duplicate-repair-repro.mjs.
 */

type Item = { attrs: Record<string, string>; secret: Buffer; locked: boolean };
interface FakeOpts {
    rejectAuth?: boolean;
    /** Never reply to this member. */
    silentOn?: string;
    /** Reply to this member with an error. */
    errorOn?: string;
    /** Write replies one byte at a time. */
    dribble?: boolean;
    /** Send garbage instead of a reply to this member. */
    garbageOn?: string;
}

const dirs: string[] = [];
const servers: net.Server[] = [];
afterEach(() => {
    for (const s of servers.splice(0)) s.close();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function fakeBus(items: Map<string, Item>, opts: FakeOpts = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-dbus-'));
    dirs.push(dir);
    const sock = path.join(dir, 'bus');
    const seen: Array<{ conn: number; m: DbusMessage }> = [];
    const auth: string[] = [];
    let connNo = 0;
    let sessionNo = 0;
    const server = net.createServer((c) => {
        const conn = ++connNo;
        const sessions = new Set<string>();
        let text = '';
        let binary = false;
        let rx = Buffer.alloc(0);
        let serial = 100;
        const send = (m: Omit<DbusMessage, 'serial'>) => {
            const b = encodeMessage({ ...m, serial: ++serial } as DbusMessage);
            if (opts.dribble) for (let i = 0; i < b.length; i++) c.write(b.subarray(i, i + 1));
            else c.write(b);
        };
        const reply = (to: DbusMessage, signature: string, body: unknown[]) =>
            send({ type: MessageType.MethodReturn, flags: 0, replySerial: to.serial, sender: 'org.freedesktop.secrets', signature, body });
        const fail = (to: DbusMessage, name: string, text2: string) =>
            send({ type: MessageType.Error, flags: 0, replySerial: to.serial, errorName: name, signature: 's', body: [text2] });
        const handle = (m: DbusMessage) => {
            seen.push({ conn, m });
            if (m.member === opts.silentOn) return;
            if (m.member === opts.garbageOn) { c.write(Buffer.from('this is not D-Bus at all, not even close........')); return; }
            if (m.member === opts.errorOn) { fail(m, 'org.freedesktop.DBus.Error.Failed', 'nope'); return; }
            switch (`${m.interface}.${m.member}`) {
                case 'org.freedesktop.DBus.Hello':
                    reply(m, 's', [`:1.${conn}`]);
                    send({ type: MessageType.Signal, flags: 0, path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'NameAcquired', signature: 's', body: [`:1.${conn}`] });
                    return;
                case 'org.freedesktop.Secret.Service.SearchItems': {
                    const want = pairsToRecord(m.body[0]);
                    const hit = [...items].filter(([, it]) => Object.entries(want).every(([k, v]) => it.attrs[k] === v));
                    reply(m, 'aoao', [hit.filter(([, it]) => !it.locked).map(([p]) => p), hit.filter(([, it]) => it.locked).map(([p]) => p)]);
                    return;
                }
                case 'org.freedesktop.Secret.Service.OpenSession': {
                    if (m.body[0] !== 'plain') { fail(m, 'org.freedesktop.DBus.Error.NotSupported', 'algorithm'); return; }
                    const s = `/org/freedesktop/secrets/session/s${++sessionNo}`;
                    sessions.add(s);
                    reply(m, 'vo', [{ signature: 's', value: '' }, s]);
                    return;
                }
                case 'org.freedesktop.Secret.Service.GetSecrets': {
                    const [paths, session] = m.body as [string[], string];
                    if (!sessions.has(session)) { fail(m, 'org.freedesktop.Secret.Error.NoSession', 'session not on this connection'); return; }
                    const out: Array<[string, unknown[]]> = [];
                    for (const p of paths) {
                        const it = items.get(p);
                        if (it && !it.locked) out.push([p, [session, Buffer.alloc(0), Buffer.from(it.secret), 'text/plain']]);
                    }
                    reply(m, 'a{o(oayays)}', [out]);
                    return;
                }
                case 'org.freedesktop.DBus.Properties.Get': {
                    const it = items.get(m.path!);
                    if (!it || m.body[1] !== 'Attributes') { fail(m, 'org.freedesktop.DBus.Error.UnknownObject', 'no'); return; }
                    reply(m, 'v', [{ signature: 'a{ss}', value: recordToPairs(it.attrs) }]);
                    return;
                }
                case 'org.freedesktop.DBus.Properties.Set': {
                    const it = items.get(m.path!);
                    const v = m.body[2] as Variant;
                    if (!it || m.body[1] !== 'Attributes' || v.signature !== 'a{ss}') { fail(m, 'org.freedesktop.DBus.Error.InvalidArgs', 'no'); return; }
                    it.attrs = pairsToRecord(v.value);
                    reply(m, '', []);
                    return;
                }
                case 'org.freedesktop.Secret.Session.Close':
                    sessions.delete(m.path!);
                    reply(m, '', []);
                    return;
                default:
                    fail(m, 'org.freedesktop.DBus.Error.UnknownMethod', `${m.interface}.${m.member}`);
            }
        };
        c.on('data', (chunk: Buffer) => {
            if (!binary) {
                text += chunk.toString('latin1');
                for (;;) {
                    const nl = text.indexOf('\r\n');
                    if (nl < 0) return;
                    const line = text.slice(0, nl);
                    text = text.slice(nl + 2);
                    auth.push(line);
                    if (line.replace(/^\0/, '').startsWith('AUTH EXTERNAL ')) {
                        c.write(opts.rejectAuth ? 'REJECTED EXTERNAL\r\n' : `OK ${crypto.randomBytes(16).toString('hex')}\r\n`);
                    } else if (line === 'BEGIN') {
                        binary = true;
                        rx = Buffer.from(text, 'latin1');
                        text = '';
                        break;
                    }
                }
            } else {
                rx = Buffer.concat([rx, chunk]);
            }
            for (;;) {
                const n = messageLength(rx);
                if (n === null || rx.length < n) return;
                const m = decodeMessage(rx.subarray(0, n));
                rx = rx.subarray(n);
                handle(m);
            }
        });
        c.on('error', () => { /* client went away */ });
    });
    server.listen(sock);
    servers.push(server);
    return { addresses: [{ kind: 'path' as const, path: sock }], seen, auth, items };
}

const P = (n: number) => `/org/freedesktop/secrets/collection/login/${n}`;
const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
const osCrypt = (application = 'Cipherline') => ({ application, 'xdg:schema': OS_CRYPT_V2_SCHEMA });
function keyring() {
    return new Map<string, Item>([
        [P(1), { attrs: osCrypt(), secret: Buffer.from('wrong-password'), locked: false }],
        [P(2), { attrs: osCrypt(), secret: Buffer.from('right-password'), locked: false }],
        [P(3), { attrs: osCrypt('SomethingElse'), secret: Buffer.from('other'), locked: false }],
        [P(4), { attrs: osCrypt(), secret: Buffer.from('locked'), locked: true }],
    ]);
}

describe('DbusConnection', () => {
    it('authenticates with SASL EXTERNAL (our uid), says Hello first, ignores signals', async () => {
        const bus = fakeBus(keyring());
        const conn = await DbusConnection.open({ addresses: bus.addresses, uid, timeoutMs: 2000 });
        expect(bus.auth[0]).toBe(`\0AUTH EXTERNAL ${Buffer.from(String(uid)).toString('hex')}`);
        expect(bus.auth[1]).toBe('BEGIN');
        expect(bus.seen[0].m).toMatchObject({ member: 'Hello', destination: 'org.freedesktop.DBus' });
        const r = await conn.call({ destination: 'org.freedesktop.secrets', path: '/org/freedesktop/secrets', interface: 'org.freedesktop.Secret.Service', member: 'SearchItems', signature: 'a{ss}', body: [[['application', 'Cipherline']]] }, 1000);
        expect(r.signature).toBe('aoao');
        conn.close();
    });

    it('tries the next address when one does not connect', async () => {
        const bus = fakeBus(keyring());
        const conn = await DbusConnection.open({ addresses: [{ kind: 'path', path: '/nonexistent/bus' }, ...bus.addresses], uid, timeoutMs: 2000 });
        conn.close();
    });

    it('a refused authentication fails the open', async () => {
        const bus = fakeBus(keyring(), { rejectAuth: true });
        await expect(DbusConnection.open({ addresses: bus.addresses, uid, timeoutMs: 2000 })).rejects.toThrow(/refused/);
    });

    it('no usable address at all fails at once', async () => {
        await expect(DbusConnection.open({ env: {}, uid, timeoutMs: 2000 })).rejects.toThrow(/no usable/);
    });

    it('an error reply rejects with the D-Bus error name', async () => {
        const bus = fakeBus(keyring(), { errorOn: 'SearchItems' });
        const kr = await openSecretService({ addresses: bus.addresses, uid, timeoutMs: 2000 });
        const e = await kr.search({ application: 'Cipherline' }).catch((x: unknown) => x);
        expect(e).toBeInstanceOf(DbusError);
        expect((e as DbusError).dbusName).toBe('org.freedesktop.DBus.Error.Failed');
        kr.close();
    });

    it('a call that is never answered times out', async () => {
        const bus = fakeBus(keyring(), { silentOn: 'SearchItems' });
        const kr = await openSecretService({ addresses: bus.addresses, uid, timeoutMs: 2000, callTimeoutMs: 150 });
        await expect(kr.search({ application: 'Cipherline' })).rejects.toThrow(/timed out/);
        kr.close();
    });

    it('garbage on the wire fails every pending and later call', async () => {
        const bus = fakeBus(keyring(), { garbageOn: 'SearchItems' });
        const kr = await openSecretService({ addresses: bus.addresses, uid, timeoutMs: 2000, callTimeoutMs: 2000 });
        await expect(kr.search({ application: 'Cipherline' })).rejects.toThrow(/byte-order|D-Bus/);
        await expect(kr.attributes(P(1))).rejects.toThrow();
        kr.close();
    });

    it('replies that arrive one byte at a time are framed correctly', async () => {
        const bus = fakeBus(keyring(), { dribble: true });
        const kr = await openSecretService({ addresses: bus.addresses, uid, timeoutMs: 3000 });
        expect((await kr.search({ application: 'Cipherline' })).unlocked).toEqual([P(1), P(2)]);
        kr.close();
    });
});

describe('openSecretService', () => {
    it('search, attributes, secrets (unlocked only), set: on ONE connection, every call NO_AUTO_START', async () => {
        const bus = fakeBus(keyring());
        const kr = await openSecretService({ addresses: bus.addresses, uid, timeoutMs: 2000 });
        expect(await kr.search({ application: 'Cipherline' })).toEqual({ unlocked: [P(1), P(2)], locked: [P(4)] });
        expect(await kr.attributes(P(2))).toEqual(osCrypt());
        const s = await kr.secrets([P(1), P(2), P(4)]);
        expect([...s.keys()]).toEqual([P(1), P(2)]);
        expect(s.get(P(2))!.toString()).toBe('right-password');
        await kr.setAttributes(P(1), { ...osCrypt('Cipherline (quarantined duplicate key)'), marker: 'x' });
        expect(bus.items.get(P(1))!.attrs).toEqual({ ...osCrypt('Cipherline (quarantined duplicate key)'), marker: 'x' });
        expect(bus.items.get(P(1))!.secret.toString()).toBe('wrong-password'); // only attributes change
        kr.close();
        await new Promise(r => setTimeout(r, 50));
        const secretCalls = bus.seen.filter(x => x.m.destination === 'org.freedesktop.secrets');
        expect(secretCalls.length).toBeGreaterThanOrEqual(6);
        for (const { m } of secretCalls) expect(m.flags & FLAG_NO_AUTO_START).toBe(FLAG_NO_AUTO_START);
        expect(new Set(bus.seen.map(x => x.conn)).size).toBe(1);
        expect(bus.seen.find(x => x.m.member === 'OpenSession')!.m.body[0]).toBe('plain');
        expect(bus.seen.some(x => x.m.member === 'Close')).toBe(true);
        // Nothing but these calls ever reaches the service: no Delete, CreateItem, Unlock, SetSecret.
        expect(new Set(secretCalls.map(x => x.m.member))).toEqual(new Set(['SearchItems', 'Get', 'OpenSession', 'GetSecrets', 'Set', 'Close']));
    });

    it('a session belongs to its connection: why the CLI tools could not do this', async () => {
        const bus = fakeBus(keyring());
        const a = await openSecretService({ addresses: bus.addresses, uid, timeoutMs: 2000 });
        await a.secrets([P(1)]);
        const session = bus.seen.find(x => x.m.member === 'GetSecrets')!.m.body[1] as string;
        const b = await DbusConnection.open({ addresses: bus.addresses, uid, timeoutMs: 2000 });
        await expect(b.call({ destination: 'org.freedesktop.secrets', path: '/org/freedesktop/secrets', interface: 'org.freedesktop.Secret.Service', member: 'GetSecrets', signature: 'aoo', body: [[P(1)], session] }, 1000))
            .rejects.toThrow(/NoSession/);
        a.close(); b.close();
    });

    it('end to end: the repair over the real client quarantines the wrong item, leaves the rest alone', async () => {
        const master = crypto.randomBytes(32).toString('hex');
        const key = crypto.pbkdf2Sync(Buffer.from('right-password'), 'saltysalt', 1, 16, 'sha1');
        const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
        const wrapped = Buffer.concat([Buffer.from('v11'), c.update(master, 'latin1'), c.final()]);
        const items = keyring();
        items.get(P(4))!.locked = false; // a third item, unlocked, wrong
        const bus = fakeBus(items);
        const o = await repairOsCryptDuplicates({
            app: 'Cipherline', phase: 'before-first-call', wrappedKey: wrapped,
            validateKeyHex: (h) => h === master,
            openKeyring: () => openSecretService({ addresses: bus.addresses, uid, timeoutMs: 2000 }),
            nowIso: () => '2026-12-03T00:00:00.000Z',
        });
        expect(o).toEqual({ kind: 'repaired', items: 3, restored: 0, quarantined: 2, verified: true });
        expect(bus.items.get(P(2))!.attrs).toEqual(osCrypt());
        expect(bus.items.get(P(1))!.attrs.application).toBe('Cipherline (quarantined duplicate key)');
        expect(bus.items.get(P(4))!.attrs.application).toBe('Cipherline (quarantined duplicate key)');
        expect(bus.items.get(P(3))!.attrs).toEqual(osCrypt('SomethingElse')); // another app's item: never looked at
        expect(bus.items.size).toBe(4);
    });
});
