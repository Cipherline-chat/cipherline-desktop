/**
 * One session-bus connection, used for a handful of Secret Service calls
 * (org.freedesktop.secrets: GNOME Keyring, KeePassXC, ...), for
 * oscrypt-duplicate-repair.ts. The wire format is dbus-wire.ts; this file is
 * the socket, the SASL handshake and the request/reply bookkeeping.
 *
 * Why ONE connection matters: a Secret Service session (OpenSession) belongs
 * to the connection that opened it, and GetSecrets needs a session. That is
 * exactly what busctl/gdbus/dbus-send cannot give across invocations.
 *
 * What it never does:
 *   - start a service: every Secret Service call carries NO_AUTO_START, so a
 *     keyring that is not running stays not running (the error just ends the
 *     repair, and safeStorage then behaves as it always did);
 *   - unlock anything or answer a prompt: a locked item is reported locked;
 *   - delete or create an item: the only writes it offers are an item's
 *     Attributes;
 *   - export objects or answer calls: incoming method calls are ignored.
 *
 * Secrets: the "plain" session algorithm, like Chromium's own async key
 * provider. The secret crosses the local Unix socket in clear, which is the
 * same trust as the process that is about to hold the derived key anyway.
 * Secret bytes handed back are copies the caller wipes; the receive buffers
 * are wiped as messages are consumed (best effort: Node's socket layer keeps
 * its own copies, so nothing here claims more than that).
 */
import * as net from 'net';
import {
    MessageType, FLAG_NO_AUTO_START, encodeMessage, decodeMessage, messageLength, authExternalRequest, authAccepted,
    sessionBusAddresses, pairsToRecord, recordToPairs, isObjectPath, type BusAddress, type DbusMessage, type Variant,
} from './dbus-wire';

export class DbusError extends Error {
    // Plain fields, not constructor parameter properties: the renderer's typecheck (tsconfig.app.json) reaches this file through
    // electron/storage.ts and runs with erasableSyntaxOnly.
    readonly dbusName: string;
    constructor(dbusName: string, message: string) {
        super(`${dbusName}: ${message}`);
        this.dbusName = dbusName;
        this.name = 'DbusError';
    }
}

export interface DbusCall {
    destination: string;
    path: string;
    interface: string;
    member: string;
    signature?: string;
    body?: unknown[];
    flags?: number;
}

export interface DbusReply { signature: string; body: unknown[] }

const MAX_AUTH_LINE = 16 * 1024;

type Pending = { resolve: (r: DbusReply) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

export class DbusConnection {
    private serial = 0;
    private readonly pending = new Map<number, Pending>();
    private rx: Buffer = Buffer.alloc(0);
    private closedWith: Error | null = null;
    private readonly sock: net.Socket;

    private constructor(sock: net.Socket) {
        this.sock = sock;
        sock.on('data', (c: Buffer) => this.onData(c));
        sock.on('error', (e) => this.fail(e));
        sock.on('close', () => this.fail(new Error('D-Bus connection closed')));
        sock.resume(); // paused by authenticate() between BEGIN and here
    }

    /** Connect, authenticate (SASL EXTERNAL) and say Hello. Tries each address in turn. */
    static async open(opts: {
        addresses?: BusAddress[];
        env?: Record<string, string | undefined>;
        uid: number;
        timeoutMs: number;
        /** Test seam. */
        connect?: (a: BusAddress) => net.Socket;
    }): Promise<DbusConnection> {
        const addresses = opts.addresses ?? sessionBusAddresses(opts.env ?? process.env);
        if (addresses.length === 0) throw new Error('no usable session bus address');
        const deadline = Date.now() + opts.timeoutMs;
        let last: unknown = null;
        for (const a of addresses) {
            const left = deadline - Date.now();
            if (left <= 0) break;
            try {
                const sock = await authenticate(a, opts.uid, left, opts.connect);
                const conn = new DbusConnection(sock);
                try {
                    await conn.call({
                        destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus',
                        interface: 'org.freedesktop.DBus', member: 'Hello',
                    }, Math.max(1, deadline - Date.now()));
                } catch (e) {
                    conn.close();
                    throw e;
                }
                return conn;
            } catch (e) {
                last = e;
            }
        }
        throw last instanceof Error ? last : new Error('could not connect to the session bus');
    }

    call(c: DbusCall, timeoutMs: number): Promise<DbusReply> {
        if (this.closedWith) return Promise.reject(this.closedWith);
        this.serial = this.serial >= 0xfffffffe ? 1 : this.serial + 1;
        const serial = this.serial;
        let bytes: Buffer;
        try {
            bytes = encodeMessage({
                type: MessageType.MethodCall, flags: c.flags ?? 0, serial,
                destination: c.destination, path: c.path, interface: c.interface, member: c.member,
                signature: c.signature, body: c.body ?? [],
            });
        } catch (e) {
            return Promise.reject(e instanceof Error ? e : new Error(String(e)));
        }
        return new Promise<DbusReply>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(serial);
                reject(new Error(`D-Bus call ${c.interface}.${c.member} timed out`));
            }, Math.max(1, timeoutMs));
            this.pending.set(serial, { resolve, reject, timer });
            this.sock.write(bytes, () => bytes.fill(0));
        });
    }

    close(): void {
        this.fail(new Error('D-Bus connection closed by us'));
        try { this.sock.destroy(); } catch { /* already gone */ }
    }

    private fail(e: Error) {
        if (!this.closedWith) this.closedWith = e;
        for (const [serial, p] of this.pending) {
            clearTimeout(p.timer);
            this.pending.delete(serial);
            p.reject(e);
        }
        this.rx.fill(0);
        this.rx = Buffer.alloc(0);
    }

    private onData(chunk: Buffer) {
        if (this.closedWith) { chunk.fill(0); return; }
        const all = this.rx.length ? Buffer.concat([this.rx, chunk]) : chunk;
        if (this.rx.length) { this.rx.fill(0); chunk.fill(0); }
        let off = 0;
        try {
            for (;;) {
                const view = all.subarray(off);
                const len = messageLength(view);
                if (len === null || view.length < len) break;
                const msg = decodeMessage(view.subarray(0, len));
                off += len;
                this.dispatch(msg);
            }
        } catch (e) {
            all.fill(0);
            this.fail(e instanceof Error ? e : new Error(String(e)));
            try { this.sock.destroy(); } catch { /* gone */ }
            return;
        }
        this.rx = Buffer.from(all.subarray(off));
        all.fill(0);
    }

    private dispatch(m: DbusMessage) {
        if (m.type !== MessageType.MethodReturn && m.type !== MessageType.Error) return; // signals, stray calls
        if (m.replySerial === undefined) return;
        const p = this.pending.get(m.replySerial);
        if (!p) return;
        this.pending.delete(m.replySerial);
        clearTimeout(p.timer);
        if (m.type === MessageType.Error) {
            const text = typeof m.body[0] === 'string' ? m.body[0] : '';
            p.reject(new DbusError(m.errorName ?? 'org.freedesktop.DBus.Error.Failed', text));
        } else {
            p.resolve({ signature: m.signature ?? '', body: m.body });
        }
    }
}

/** Socket + SASL EXTERNAL. Resolves with the socket switched to the binary protocol (after BEGIN). */
function authenticate(a: BusAddress, uid: number, timeoutMs: number, connect?: (a: BusAddress) => net.Socket): Promise<net.Socket> {
    return new Promise<net.Socket>((resolve, reject) => {
        const sock = connect ? connect(a) : net.connect({ path: a.kind === 'abstract' ? `\0${a.path}` : a.path });
        let line = '';
        let done = false;
        const finish = (e: Error | null) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            sock.removeListener('data', onData);
            sock.removeListener('error', onError);
            sock.removeListener('connect', onConnect);
            if (e) { try { sock.destroy(); } catch { /* gone */ } reject(e); return; }
            sock.pause(); // nothing may be read until DbusConnection has its listener on
            resolve(sock);
        };
        const timer = setTimeout(() => finish(new Error('D-Bus authentication timed out')), Math.max(1, timeoutMs));
        const onError = (e: Error) => finish(e);
        const onConnect = () => sock.write(authExternalRequest(uid));
        const onData = (c: Buffer) => {
            line += c.toString('latin1');
            const nl = line.indexOf('\r\n');
            if (nl < 0) {
                if (line.length > MAX_AUTH_LINE) finish(new Error('D-Bus authentication line too long'));
                return;
            }
            if (line.length > nl + 2) { finish(new Error('D-Bus server sent data before BEGIN')); return; }
            if (!authAccepted(line.slice(0, nl))) { finish(new Error(`D-Bus authentication refused: ${line.slice(0, nl).slice(0, 80)}`)); return; }
            sock.write('BEGIN\r\n');
            finish(null);
        };
        sock.on('error', onError);
        sock.on('data', onData);
        // A pre-connected socket (tests) may already be writable.
        if ((sock as net.Socket & { connecting?: boolean }).connecting === false && !sock.pending) onConnect();
        else sock.once('connect', onConnect);
    });
}

// ── The Secret Service subset ────────────────────────────────────────────

const SECRETS = 'org.freedesktop.secrets';
const SERVICE_PATH = '/org/freedesktop/secrets';
const SERVICE = 'org.freedesktop.Secret.Service';
const ITEM = 'org.freedesktop.Secret.Item';
const SESSION = 'org.freedesktop.Secret.Session';
const PROPS = 'org.freedesktop.DBus.Properties';

/** What oscrypt-duplicate-repair.ts needs from a keyring. The test fake implements the same. */
export interface SecretItemsKeyring {
    /** Service.SearchItems: every collection, exact match on every given attribute. */
    search(attributes: Record<string, string>): Promise<{ unlocked: string[]; locked: string[] }>;
    attributes(item: string): Promise<Record<string, string>>;
    /** The secret of each UNLOCKED item asked for (copies; the caller wipes them). Never prompts. */
    secrets(items: string[]): Promise<Map<string, Buffer>>;
    /** Replace an item's attributes (its secret, label and collection are untouched). */
    setAttributes(item: string, attributes: Record<string, string>): Promise<void>;
    close(): void;
}

function expectSignature(r: DbusReply, sig: string, what: string) {
    if (r.signature !== sig) throw new Error(`${what} replied "${r.signature}", expected "${sig}"`);
}

function objectPaths(v: unknown, what: string): string[] {
    if (!Array.isArray(v) || !v.every(isObjectPath)) throw new Error(`${what}: expected object paths`);
    return v as string[];
}

/** The Secret Service on the session bus, over one connection. */
export async function openSecretService(opts: {
    uid: number;
    timeoutMs: number;
    callTimeoutMs?: number;
    env?: Record<string, string | undefined>;
    addresses?: BusAddress[];
    connect?: (a: BusAddress) => net.Socket;
}): Promise<SecretItemsKeyring> {
    const conn = await DbusConnection.open(opts);
    const t = opts.callTimeoutMs ?? opts.timeoutMs;
    const call = (path: string, iface: string, member: string, signature?: string, body?: unknown[]) =>
        conn.call({ destination: SECRETS, path, interface: iface, member, signature, body, flags: FLAG_NO_AUTO_START }, t);
    let session: string | null = null;

    return {
        async search(attributes) {
            const r = await call(SERVICE_PATH, SERVICE, 'SearchItems', 'a{ss}', [recordToPairs(attributes)]);
            expectSignature(r, 'aoao', 'SearchItems');
            return { unlocked: objectPaths(r.body[0], 'SearchItems'), locked: objectPaths(r.body[1], 'SearchItems') };
        },
        async attributes(item) {
            if (!isObjectPath(item)) throw new Error('not an item path');
            const r = await call(item, PROPS, 'Get', 'ss', [ITEM, 'Attributes']);
            expectSignature(r, 'v', 'Get(Attributes)');
            const v = r.body[0] as Variant;
            if (v.signature !== 'a{ss}') throw new Error(`Attributes is "${v.signature}", expected a{ss}`);
            return pairsToRecord(v.value);
        },
        async secrets(items) {
            if (!items.every(isObjectPath)) throw new Error('not an item path');
            if (session === null) {
                const r = await call(SERVICE_PATH, SERVICE, 'OpenSession', 'sv', ['plain', { signature: 's', value: '' }]);
                expectSignature(r, 'vo', 'OpenSession');
                const s = r.body[1];
                if (!isObjectPath(s) || s === '/') throw new Error('OpenSession returned no session');
                session = s;
            }
            const r = await call(SERVICE_PATH, SERVICE, 'GetSecrets', 'aoo', [items, session]);
            expectSignature(r, 'a{o(oayays)}', 'GetSecrets');
            const out = new Map<string, Buffer>();
            for (const [path, secret] of r.body[0] as Array<[string, [string, Buffer, Buffer, string]]>) {
                secret[1].fill(0); // "parameters": empty for plain; wiped regardless
                if (items.includes(path) && !out.has(path)) out.set(path, secret[2]);
                else secret[2].fill(0);
            }
            return out;
        },
        async setAttributes(item, attributes) {
            if (!isObjectPath(item)) throw new Error('not an item path');
            const r = await call(item, PROPS, 'Set', 'ssv', [ITEM, 'Attributes', { signature: 'a{ss}', value: recordToPairs(attributes) }]);
            expectSignature(r, '', 'Set(Attributes)');
        },
        close() {
            const s = session;
            session = null;
            if (s) {
                // Best effort: closing the connection ends the session anyway.
                conn.call({ destination: SECRETS, path: s, interface: SESSION, member: 'Close', flags: FLAG_NO_AUTO_START }, 500)
                    .catch(() => { /* the connection close below ends it too */ })
                    .finally(() => conn.close());
            } else {
                conn.close();
            }
        },
    };
}
