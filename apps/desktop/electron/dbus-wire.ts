/**
 * A minimal D-Bus wire-format codec: just enough of the specification
 * (https://dbus.freedesktop.org/doc/dbus-specification.html, "Message
 * Protocol") to make a handful of method calls on the session bus. Pure: no
 * sockets, no `electron` import (unit-tested against byte vectors produced by
 * GLib's GDBus, an independent implementation).
 *
 * Why it exists: repairing a keyring that holds duplicate os_crypt keys
 * (oscrypt-duplicate-repair.ts) needs OpenSession, SearchItems and GetSecrets
 * on ONE connection (a Secret Service session belongs to the connection that
 * opened it), which the CLI tools (busctl, gdbus, dbus-send) cannot do across
 * separate invocations, and the npm D-Bus clients are either unmaintained
 * (dbus-next) or carry a general-purpose stack and XML parser into the main
 * process for five method calls.
 *
 * Scope, deliberately narrow:
 *   - every basic type except `h` (no Unix fd passing is ever negotiated),
 *     arrays, structs, dict entries and variants, both byte orders on read,
 *     little-endian on write;
 *   - every read is bounds-checked and throws on malformed input; nesting
 *     depth and message size are capped;
 *   - nothing here interprets message CONTENT: callers check reply signatures.
 */

/** Largest message we accept or produce. The spec allows 128 MiB; our replies are a few KB. */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** Spec: at most 32 nested arrays plus 32 nested structs; one counter of 64 is enough here. */
const MAX_DEPTH = 64;

export const MessageType = { MethodCall: 1, MethodReturn: 2, Error: 3, Signal: 4 } as const;
export type MessageType = typeof MessageType[keyof typeof MessageType];
export const FLAG_NO_REPLY_EXPECTED = 0x1;
/** The bus must not START a service to answer this call: absent means absent. */
export const FLAG_NO_AUTO_START = 0x2;

/** A variant value on the wire: its own signature plus the value. */
export interface Variant { signature: string; value: unknown }

/**
 * How values are represented in JavaScript:
 *   y n q i u -> number, x t -> bigint, d -> number, b -> boolean,
 *   s o g -> string, ay -> Buffer, a<T> -> T[], a{KV} -> Array<[K, V]> (wire
 *   order kept), (..) -> unknown[], v -> Variant.
 */
export type DictPairs<K = unknown, V = unknown> = Array<[K, V]>;

export interface DbusMessage {
    type: MessageType;
    flags: number;
    serial: number;
    path?: string;
    interface?: string;
    member?: string;
    errorName?: string;
    replySerial?: number;
    destination?: string;
    sender?: string;
    /** Body signature; '' or undefined = empty body. */
    signature?: string;
    body: unknown[];
}

const BASIC = 'ybnqiuxtdsog';
const ALIGN: Record<string, number> = {
    y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, v: 1, a: 4, '(': 8, '{': 8,
};

/** Index just past the single complete type that starts at `i`. Throws on anything malformed. */
function completeTypeEnd(sig: string, i: number, depth: number): number {
    if (depth > MAX_DEPTH) throw new Error('D-Bus signature nested too deeply');
    const c = sig[i];
    if (c === undefined) throw new Error(`truncated D-Bus signature "${sig}"`);
    if (BASIC.includes(c) || c === 'v') return i + 1;
    if (c === 'a') {
        if (sig[i + 1] === '{') {
            const k = sig[i + 2];
            if (k === undefined || !BASIC.includes(k)) throw new Error(`D-Bus dict key must be a basic type in "${sig}"`);
            const j = completeTypeEnd(sig, i + 3, depth + 1);
            if (sig[j] !== '}') throw new Error(`D-Bus dict entry must have exactly two types in "${sig}"`);
            return j + 1;
        }
        return completeTypeEnd(sig, i + 1, depth + 1);
    }
    if (c === '(') {
        let j = i + 1;
        if (sig[j] === ')') throw new Error(`empty D-Bus struct in "${sig}"`);
        while (sig[j] !== ')') {
            if (j >= sig.length) throw new Error(`unterminated D-Bus struct in "${sig}"`);
            j = completeTypeEnd(sig, j, depth + 1);
        }
        return j + 1;
    }
    throw new Error(`unsupported D-Bus type code "${c}" in "${sig}"`);
}

/** "sa{ss}(ao)" -> ["s", "a{ss}", "(ao)"]. Throws on a malformed or unsupported signature. */
export function splitSignature(sig: string): string[] {
    if (sig.length > 255) throw new Error('D-Bus signature longer than 255 bytes');
    const out: string[] = [];
    let i = 0;
    while (i < sig.length) {
        const j = completeTypeEnd(sig, i, 0);
        out.push(sig.slice(i, j));
        i = j;
    }
    return out;
}

/** A single complete type (what a variant may carry). */
export function isSingleCompleteType(sig: string): boolean {
    try { return splitSignature(sig).length === 1; } catch { return false; }
}

/** Members of a struct type "(abc)" or the two halves of a dict entry "{kv}". */
function innerTypes(t: string): string[] {
    return splitSignature(t.slice(1, -1));
}

// ── Object paths and names ───────────────────────────────────────────────

const OBJECT_PATH = /^\/$|^(\/[A-Za-z0-9_]+)+$/;
export function isObjectPath(p: unknown): p is string {
    return typeof p === 'string' && OBJECT_PATH.test(p);
}

// ── Writing ──────────────────────────────────────────────────────────────

class WireWriter {
    private buf = Buffer.alloc(256);
    len = 0;

    private ensure(n: number) {
        if (this.len + n > MAX_MESSAGE_BYTES) throw new Error('D-Bus message too large');
        if (this.len + n <= this.buf.length) return;
        const nb = Buffer.alloc(Math.max(this.buf.length * 2, this.len + n));
        this.buf.copy(nb, 0, 0, this.len);
        this.buf = nb;
    }
    align(n: number) {
        const pad = (n - (this.len % n)) % n;
        this.ensure(pad);
        this.buf.fill(0, this.len, this.len + pad);
        this.len += pad;
    }
    u8(v: number) { this.ensure(1); this.buf.writeUInt8(v, this.len); this.len += 1; }
    u16(v: number) { this.ensure(2); this.buf.writeUInt16LE(v, this.len); this.len += 2; }
    i16(v: number) { this.ensure(2); this.buf.writeInt16LE(v, this.len); this.len += 2; }
    u32(v: number) { this.ensure(4); this.buf.writeUInt32LE(v, this.len); this.len += 4; }
    i32(v: number) { this.ensure(4); this.buf.writeInt32LE(v, this.len); this.len += 4; }
    u64(v: bigint) { this.ensure(8); this.buf.writeBigUInt64LE(v, this.len); this.len += 8; }
    i64(v: bigint) { this.ensure(8); this.buf.writeBigInt64LE(v, this.len); this.len += 8; }
    f64(v: number) { this.ensure(8); this.buf.writeDoubleLE(v, this.len); this.len += 8; }
    bytes(b: Uint8Array) { this.ensure(b.length); this.buf.set(b, this.len); this.len += b.length; }
    setU32(at: number, v: number) { this.buf.writeUInt32LE(v, at); }
    result(): Buffer { return Buffer.from(this.buf.subarray(0, this.len)); }
    /** Overwrite the scratch buffer (it may have held secret bytes). */
    wipe() { this.buf.fill(0); }
}

function intIn(v: unknown, lo: number, hi: number, t: string): number {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new Error(`D-Bus "${t}" value out of range: ${String(v)}`);
    return v;
}

function encodeString(w: WireWriter, v: unknown, t: 's' | 'o') {
    if (typeof v !== 'string') throw new Error(`D-Bus "${t}" wants a string`);
    if (v.includes('\0')) throw new Error('D-Bus strings cannot contain NUL');
    if (t === 'o' && !isObjectPath(v)) throw new Error(`not a D-Bus object path: "${v}"`);
    const b = Buffer.from(v, 'utf8');
    w.align(4);
    w.u32(b.length);
    w.bytes(b);
    w.u8(0);
}

function encodeSignature(w: WireWriter, v: unknown) {
    if (typeof v !== 'string') throw new Error('D-Bus "g" wants a string');
    splitSignature(v); // validates
    const b = Buffer.from(v, 'latin1');
    if (b.length > 255) throw new Error('D-Bus signature longer than 255 bytes');
    w.u8(b.length);
    w.bytes(b);
    w.u8(0);
}

function encodeValue(w: WireWriter, t: string, v: unknown, depth: number): void {
    if (depth > MAX_DEPTH) throw new Error('D-Bus value nested too deeply');
    const c = t[0];
    switch (c) {
        case 'y': w.u8(intIn(v, 0, 0xff, t)); return;
        case 'b':
            if (typeof v !== 'boolean') throw new Error('D-Bus "b" wants a boolean');
            w.align(4); w.u32(v ? 1 : 0); return;
        case 'n': w.align(2); w.i16(intIn(v, -0x8000, 0x7fff, t)); return;
        case 'q': w.align(2); w.u16(intIn(v, 0, 0xffff, t)); return;
        case 'i': w.align(4); w.i32(intIn(v, -0x80000000, 0x7fffffff, t)); return;
        case 'u': w.align(4); w.u32(intIn(v, 0, 0xffffffff, t)); return;
        case 'x':
        case 't':
            if (typeof v !== 'bigint') throw new Error(`D-Bus "${c}" wants a bigint`);
            if ((c === 'x' ? BigInt.asIntN(64, v) : BigInt.asUintN(64, v)) !== v) throw new Error(`D-Bus "${c}" out of range`);
            w.align(8);
            if (c === 'x') w.i64(v); else w.u64(v);
            return;
        case 'd':
            if (typeof v !== 'number') throw new Error('D-Bus "d" wants a number');
            w.align(8); w.f64(v); return;
        case 's': encodeString(w, v, 's'); return;
        case 'o': encodeString(w, v, 'o'); return;
        case 'g': encodeSignature(w, v); return;
        case 'v': {
            const vv = v as Variant;
            if (!vv || typeof vv !== 'object' || typeof vv.signature !== 'string' || !isSingleCompleteType(vv.signature)) {
                throw new Error('D-Bus "v" wants { signature: <one complete type>, value }');
            }
            encodeSignature(w, vv.signature);
            encodeValue(w, vv.signature, vv.value, depth + 1);
            return;
        }
        case 'a': {
            const elem = t.slice(1);
            w.align(4);
            const lenAt = w.len;
            w.u32(0);
            w.align(ALIGN[elem[0]]);
            const start = w.len;
            if (elem === 'y') {
                if (!(v instanceof Uint8Array)) throw new Error('D-Bus "ay" wants a Buffer');
                w.bytes(v);
            } else if (elem[0] === '{') {
                if (!Array.isArray(v)) throw new Error('D-Bus dict wants an array of [key, value] pairs');
                const [kt, vt] = innerTypes(elem);
                for (const pair of v) {
                    if (!Array.isArray(pair) || pair.length !== 2) throw new Error('D-Bus dict entry wants [key, value]');
                    w.align(8);
                    encodeValue(w, kt, pair[0], depth + 1);
                    encodeValue(w, vt, pair[1], depth + 1);
                }
            } else {
                if (!Array.isArray(v)) throw new Error(`D-Bus "${t}" wants an array`);
                for (const e of v) encodeValue(w, elem, e, depth + 1);
            }
            const n = w.len - start;
            if (n > 64 * 1024 * 1024) throw new Error('D-Bus array longer than 64 MiB');
            w.setU32(lenAt, n);
            return;
        }
        case '(': {
            const members = innerTypes(t);
            if (!Array.isArray(v) || v.length !== members.length) throw new Error(`D-Bus struct "${t}" wants ${members.length} members`);
            w.align(8);
            members.forEach((mt, i) => encodeValue(w, mt, v[i], depth + 1));
            return;
        }
        default:
            throw new Error(`unsupported D-Bus type "${t}"`);
    }
}

/** Marshal `values` as a body of signature `sig` (offset 0 = an 8-aligned body start). */
export function encodeBody(sig: string, values: readonly unknown[]): Buffer {
    const types = sig ? splitSignature(sig) : [];
    if (types.length !== values.length) throw new Error(`D-Bus body "${sig}" wants ${types.length} values, got ${values.length}`);
    const w = new WireWriter();
    types.forEach((t, i) => encodeValue(w, t, values[i], 0));
    const out = w.result();
    w.wipe();
    return out;
}

const FIELD = { path: 1, interface: 2, member: 3, errorName: 4, replySerial: 5, destination: 6, sender: 7, signature: 8 } as const;
const FIELD_SIG: Record<number, string> = { 1: 'o', 2: 's', 3: 's', 4: 's', 5: 'u', 6: 's', 7: 's', 8: 'g', 9: 'u' };

/** One complete little-endian message. */
export function encodeMessage(m: DbusMessage): Buffer {
    if (!Number.isInteger(m.serial) || m.serial <= 0 || m.serial > 0xffffffff) throw new Error('D-Bus serial must be a non-zero uint32');
    const sig = m.signature ?? '';
    const body = encodeBody(sig, m.body);
    const fields: Array<[number, Variant]> = [];
    const add = (code: number, value: unknown) => { if (value !== undefined) fields.push([code, { signature: FIELD_SIG[code], value }]); };
    add(FIELD.path, m.path);
    add(FIELD.interface, m.interface);
    add(FIELD.member, m.member);
    add(FIELD.errorName, m.errorName);
    add(FIELD.replySerial, m.replySerial);
    add(FIELD.destination, m.destination);
    add(FIELD.sender, m.sender);
    if (sig) add(FIELD.signature, sig);
    const w = new WireWriter();
    w.u8(0x6c); // 'l' little-endian
    w.u8(m.type);
    w.u8(m.flags & 0xff);
    w.u8(1);
    w.u32(body.length);
    w.u32(m.serial);
    encodeValue(w, 'a(yv)', fields, 0);
    w.align(8);
    const head = w.result();
    if (head.length + body.length > MAX_MESSAGE_BYTES) throw new Error('D-Bus message too large');
    const out = Buffer.concat([head, body]);
    body.fill(0);
    return out;
}

// ── Reading ──────────────────────────────────────────────────────────────

class WireReader {
    pos: number;
    private readonly buf: Buffer;
    private readonly little: boolean;
    private readonly end: number;
    constructor(buf: Buffer, little: boolean, pos: number, end: number) {
        this.buf = buf;
        this.little = little;
        this.end = end;
        this.pos = pos;
    }
    private need(n: number) {
        if (n < 0 || this.pos + n > this.end) throw new Error('truncated D-Bus data');
    }
    /** Alignment is relative to the start of the message, which is offset 0 of `buf`. */
    align(n: number) {
        const pad = (n - (this.pos % n)) % n;
        this.need(pad);
        this.pos += pad;
    }
    u8(): number { this.need(1); return this.buf.readUInt8(this.pos++); }
    u16(): number { this.need(2); const v = this.little ? this.buf.readUInt16LE(this.pos) : this.buf.readUInt16BE(this.pos); this.pos += 2; return v; }
    i16(): number { this.need(2); const v = this.little ? this.buf.readInt16LE(this.pos) : this.buf.readInt16BE(this.pos); this.pos += 2; return v; }
    u32(): number { this.need(4); const v = this.little ? this.buf.readUInt32LE(this.pos) : this.buf.readUInt32BE(this.pos); this.pos += 4; return v; }
    i32(): number { this.need(4); const v = this.little ? this.buf.readInt32LE(this.pos) : this.buf.readInt32BE(this.pos); this.pos += 4; return v; }
    u64(): bigint { this.need(8); const v = this.little ? this.buf.readBigUInt64LE(this.pos) : this.buf.readBigUInt64BE(this.pos); this.pos += 8; return v; }
    i64(): bigint { this.need(8); const v = this.little ? this.buf.readBigInt64LE(this.pos) : this.buf.readBigInt64BE(this.pos); this.pos += 8; return v; }
    f64(): number { this.need(8); const v = this.little ? this.buf.readDoubleLE(this.pos) : this.buf.readDoubleBE(this.pos); this.pos += 8; return v; }
    /** A copy: the caller owns (and may wipe) it. */
    bytes(n: number): Buffer { this.need(n); const b = Buffer.from(this.buf.subarray(this.pos, this.pos + n)); this.pos += n; return b; }
    string(): string {
        this.align(4);
        const n = this.u32();
        this.need(n + 1);
        const s = this.buf.toString('utf8', this.pos, this.pos + n);
        if (this.buf[this.pos + n] !== 0) throw new Error('D-Bus string not NUL-terminated');
        if (this.buf.indexOf(0, this.pos) !== this.pos + n) throw new Error('D-Bus string contains NUL');
        this.pos += n + 1;
        return s;
    }
    signature(): string {
        const n = this.u8();
        this.need(n + 1);
        const s = this.buf.toString('latin1', this.pos, this.pos + n);
        if (this.buf[this.pos + n] !== 0) throw new Error('D-Bus signature not NUL-terminated');
        this.pos += n + 1;
        splitSignature(s); // validates
        return s;
    }
}

function decodeValue(r: WireReader, t: string, depth: number): unknown {
    if (depth > MAX_DEPTH) throw new Error('D-Bus value nested too deeply');
    const c = t[0];
    switch (c) {
        case 'y': return r.u8();
        case 'b': {
            r.align(4);
            const v = r.u32();
            if (v > 1) throw new Error('D-Bus boolean not 0 or 1');
            return v === 1;
        }
        case 'n': r.align(2); return r.i16();
        case 'q': r.align(2); return r.u16();
        case 'i': r.align(4); return r.i32();
        case 'u': r.align(4); return r.u32();
        case 'x': r.align(8); return r.i64();
        case 't': r.align(8); return r.u64();
        case 'd': r.align(8); return r.f64();
        case 's': return r.string();
        case 'o': {
            const p = r.string();
            if (!isObjectPath(p)) throw new Error(`malformed D-Bus object path "${p}"`);
            return p;
        }
        case 'g': return r.signature();
        case 'v': {
            const sig = r.signature();
            if (!isSingleCompleteType(sig)) throw new Error(`D-Bus variant signature "${sig}" is not one complete type`);
            return { signature: sig, value: decodeValue(r, sig, depth + 1) } satisfies Variant;
        }
        case 'a': {
            const elem = t.slice(1);
            r.align(4);
            const n = r.u32();
            if (n > 64 * 1024 * 1024) throw new Error('D-Bus array longer than 64 MiB');
            r.align(ALIGN[elem[0]]);
            const end = r.pos + n;
            if (elem === 'y') return r.bytes(n);
            const out: unknown[] = [];
            if (elem[0] === '{') {
                const [kt, vt] = innerTypes(elem);
                while (r.pos < end) {
                    r.align(8);
                    const k = decodeValue(r, kt, depth + 1);
                    const v = decodeValue(r, vt, depth + 1);
                    out.push([k, v]);
                }
            } else {
                while (r.pos < end) out.push(decodeValue(r, elem, depth + 1));
            }
            if (r.pos !== end) throw new Error('D-Bus array length does not match its elements');
            return out;
        }
        case '(': {
            r.align(8);
            return innerTypes(t).map(mt => decodeValue(r, mt, depth + 1));
        }
        default:
            throw new Error(`unsupported D-Bus type "${t}"`);
    }
}

/**
 * The total length of the message at the start of `buf`, or null when fewer
 * than its 16 fixed header bytes are there yet. Throws on a corrupt header.
 */
export function messageLength(buf: Buffer): number | null {
    if (buf.length < 16) return null;
    const little = buf[0] === 0x6c;
    if (!little && buf[0] !== 0x42) throw new Error('bad D-Bus byte-order mark');
    if (buf[3] !== 1) throw new Error('unsupported D-Bus protocol version');
    const bodyLen = little ? buf.readUInt32LE(4) : buf.readUInt32BE(4);
    const fieldsLen = little ? buf.readUInt32LE(12) : buf.readUInt32BE(12);
    const headerEnd = 16 + fieldsLen;
    const total = headerEnd + ((8 - (headerEnd % 8)) % 8) + bodyLen;
    if (total > MAX_MESSAGE_BYTES) throw new Error('D-Bus message too large');
    return total;
}

/** Decode exactly one complete message (`buf` = that message, nothing more). */
export function decodeMessage(buf: Buffer): DbusMessage {
    const total = messageLength(buf);
    if (total === null || total !== buf.length) throw new Error('decodeMessage wants exactly one complete D-Bus message');
    const little = buf[0] === 0x6c;
    const r = new WireReader(buf, little, 0, buf.length);
    r.u8();
    const type = r.u8() as MessageType;
    const flags = r.u8();
    r.u8();
    const bodyLen = r.u32();
    const serial = r.u32();
    if (serial === 0) throw new Error('D-Bus serial 0');
    const fields = decodeValue(r, 'a(yv)', 0) as Array<[number, Variant]>;
    r.align(8);
    if (buf.length - r.pos !== bodyLen) throw new Error('D-Bus body length mismatch');
    const m: DbusMessage = { type, flags, serial, body: [] };
    for (const [code, v] of fields) {
        const want = FIELD_SIG[code];
        if (want === undefined) continue; // unknown fields are ignored, per spec
        if (v.signature !== want) throw new Error(`D-Bus header field ${code} has signature "${v.signature}", want "${want}"`);
        switch (code) {
            case 1: m.path = v.value as string; break;
            case 2: m.interface = v.value as string; break;
            case 3: m.member = v.value as string; break;
            case 4: m.errorName = v.value as string; break;
            case 5: m.replySerial = v.value as number; break;
            case 6: m.destination = v.value as string; break;
            case 7: m.sender = v.value as string; break;
            case 8: m.signature = v.value as string; break;
            default: break;
        }
    }
    const sig = m.signature ?? '';
    if (sig) {
        // The body starts 8-aligned, so alignment relative to the message start is right as is.
        const types = splitSignature(sig);
        m.body = types.map(t => decodeValue(r, t, 0));
    }
    if (r.pos !== buf.length) throw new Error('D-Bus body has trailing bytes');
    return m;
}

// ── Bus addresses and authentication ─────────────────────────────────────

export interface BusAddress { kind: 'path' | 'abstract'; path: string }

function unescapeAddressValue(v: string): string {
    return v.replace(/%([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * The connectable entries of a D-Bus address list ("unix:path=...;unix:abstract=...,guid=...").
 * Only `unix:path` and `unix:abstract` are supported; tcp, launchd, autolaunch
 * and the rest are skipped (the repair then simply does not run).
 */
export function parseBusAddresses(addr: string): BusAddress[] {
    const out: BusAddress[] = [];
    for (const entry of addr.split(';')) {
        const colon = entry.indexOf(':');
        if (colon <= 0 || entry.slice(0, colon) !== 'unix') continue;
        const kv = new Map<string, string>();
        for (const part of entry.slice(colon + 1).split(',')) {
            const eq = part.indexOf('=');
            if (eq > 0) kv.set(part.slice(0, eq), unescapeAddressValue(part.slice(eq + 1)));
        }
        const p = kv.get('path');
        const a = kv.get('abstract');
        if (p) out.push({ kind: 'path', path: p });
        else if (a) out.push({ kind: 'abstract', path: a });
    }
    return out;
}

/** Where the session bus is: $DBUS_SESSION_BUS_ADDRESS, else systemd's $XDG_RUNTIME_DIR/bus (what libdbus and sd-bus fall back to). */
export function sessionBusAddresses(env: Record<string, string | undefined>): BusAddress[] {
    const a = env.DBUS_SESSION_BUS_ADDRESS;
    if (a && a.trim()) return parseBusAddresses(a.trim());
    const rt = env.XDG_RUNTIME_DIR;
    return rt && rt.startsWith('/') ? [{ kind: 'path', path: `${rt.replace(/\/+$/, '')}/bus` }] : [];
}

/** The NUL byte the spec requires first, then SASL EXTERNAL with our uid (as hex of its decimal string). */
export function authExternalRequest(uid: number): Buffer {
    const hex = Buffer.from(String(uid), 'ascii').toString('hex');
    return Buffer.concat([Buffer.from([0]), Buffer.from(`AUTH EXTERNAL ${hex}\r\n`, 'ascii')]);
}

/** The server's answer to AUTH: true = "OK <guid>", false = anything else (REJECTED, ERROR, ...). */
export function authAccepted(line: string): boolean {
    return /^OK [0-9a-fA-F]{32}$/.test(line.trim());
}

/** Pairs -> a plain object (later duplicates win, never inherited keys). */
export function pairsToRecord(pairs: unknown): Record<string, string> {
    const out: Record<string, string> = Object.create(null);
    if (!Array.isArray(pairs)) throw new Error('expected D-Bus dict pairs');
    for (const p of pairs) {
        if (!Array.isArray(p) || typeof p[0] !== 'string' || typeof p[1] !== 'string') throw new Error('expected a{ss}');
        out[p[0]] = p[1];
    }
    return out;
}

export function recordToPairs(rec: Record<string, string>): DictPairs<string, string> {
    return Object.keys(rec).sort().map(k => [k, rec[k]] as [string, string]);
}
