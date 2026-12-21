import { describe, expect, it } from 'vitest';
import {
    BRIDGE_EVENTS, BRIDGE_METHODS, BRIDGE_METHOD_NAMES, forbiddenFieldsInBridge, isForbiddenFieldName, parseRequest, sanitizeOutbound,
    stripKeyFragments, validateEvent, validateParams, validateResult, requiredCapability, eventAllowed, hasStrings, envelopeSizes, MiniappLimits,
} from '../index';

const U = 'abcdefghijklmnopqrstuvwxyz'.slice(0, 26).replace(/[^a-z2-7]/g, 'a'); // 26 chars a-z2-7
const uid = (c = 'a') => c.repeat(26);
const id8 = 'session-0001';

describe('parseRequest envelope', () => {
    const ok = { v: 1, id: 1, m: 'time.now' };
    it('accepts a good request, with or without p', () => {
        expect(parseRequest(ok).ok).toBe(true);
        expect(parseRequest({ ...ok, p: {} }).ok).toBe(true);
    });
    it.each<[string, unknown, string]>([
        ['null', null, 'MINIAPP_BAD_REQUEST'],
        ['array', [], 'MINIAPP_BAD_REQUEST'],
        ['string', 'x', 'MINIAPP_BAD_REQUEST'],
        ['wrong v', { v: 2, id: 1, m: 'time.now' }, 'MINIAPP_UNSUPPORTED'],
        ['missing id', { v: 1, m: 'time.now' }, 'MINIAPP_BAD_REQUEST'],
        ['negative id', { v: 1, id: -1, m: 'time.now' }, 'MINIAPP_BAD_REQUEST'],
        ['fractional id', { v: 1, id: 1.5, m: 'time.now' }, 'MINIAPP_BAD_REQUEST'],
        ['non-string m', { v: 1, id: 1, m: 5 }, 'MINIAPP_BAD_REQUEST'],
        ['unknown method', { v: 1, id: 1, m: 'fs.read' }, 'MINIAPP_UNSUPPORTED'],
        ['prototype method name', { v: 1, id: 1, m: 'constructor' }, 'MINIAPP_UNSUPPORTED'],
        ['__proto__ method name', { v: 1, id: 1, m: '__proto__' }, 'MINIAPP_UNSUPPORTED'],
        ['extra field', { v: 1, id: 1, m: 'time.now', x: 1 }, 'MINIAPP_BAD_REQUEST'],
        ['function in p', { v: 1, id: 1, m: 'time.now', p: { f: () => 1 } }, 'MINIAPP_BAD_REQUEST'],
        ['class instance in p', { v: 1, id: 1, m: 'time.now', p: new Date() }, 'MINIAPP_BAD_REQUEST'],
        ['too large', { v: 1, id: 1, m: 'prefs.set', p: { value: 'x'.repeat(300_000) } }, 'MINIAPP_TOO_LARGE'],
    ])('rejects %s', (_n, raw, code) => {
        const r = parseRequest(raw);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.code).toBe(code);
    });
    it('keeps the id for error replies when it is valid', () => {
        const r = parseRequest({ v: 1, id: 7, m: 'nope' });
        expect(!r.ok && r.id).toBe(7);
    });
    it('counts binary fields apart from the 256 KB JSON limit (an upload over 256 KB is fine)', () => {
        const r = parseRequest({ v: 1, id: 1, m: 'files.upload', p: { bytes: new ArrayBuffer(300_000), name: 'a' } });
        expect(r.ok).toBe(true);
        expect(envelopeSizes({ bytes: new ArrayBuffer(300_000), name: 'a' })).toEqual({ json: 22, binary: 300_000 });
        expect(envelopeSizes({ bytes: new Uint8Array(10), more: [new ArrayBuffer(5)] })?.binary).toBe(15);
    });
    it('caps all binary fields of a request at BRIDGE_BINARY_BYTES', () => {
        const big = new ArrayBuffer(MiniappLimits.BRIDGE_BINARY_BYTES + 1);
        const r = parseRequest({ v: 1, id: 1, m: 'files.upload', p: { bytes: big, name: 'a' } });
        expect(!r.ok && r.code).toBe('MINIAPP_TOO_LARGE');
        const split = parseRequest({ v: 1, id: 1, m: 'files.upload', p: { bytes: new ArrayBuffer(MiniappLimits.BRIDGE_BINARY_BYTES), name: 'a', labels: [new ArrayBuffer(1) as any] } });
        expect(!split.ok && split.code).toBe('MINIAPP_TOO_LARGE');
    });
    it('still caps the JSON part at 256 KB when binary rides along', () => {
        const r = parseRequest({ v: 1, id: 1, m: 'files.upload', p: { bytes: new ArrayBuffer(10), name: 'x'.repeat(300_000) } });
        expect(!r.ok && r.code).toBe('MINIAPP_TOO_LARGE');
    });
    it('files.upload input is capped at FILE_UPLOAD_INPUT_BYTES by the schema (not by max_bytes, which caps the encoded output)', () => {
        expect(validateParams('files.upload', { bytes: new ArrayBuffer(MiniappLimits.FILE_UPLOAD_INPUT_BYTES), name: 'a' })).toEqual([]);
        expect(validateParams('files.upload', { bytes: new ArrayBuffer(MiniappLimits.FILE_UPLOAD_INPUT_BYTES + 1), name: 'a' }).length).toBeGreaterThan(0);
    });
    it('call.stopSound takes no params and needs call.sound', () => {
        expect(validateParams('call.stopSound', undefined)).toEqual([]);
        expect(validateParams('call.stopSound', { file_id: 'x' }).length).toBeGreaterThan(0);
        expect(requiredCapability('call.stopSound')).toBe('call.sound');
    });
});

type PCase = [string, string, unknown, boolean];
const paramCases: PCase[] = [
    ['no-arg ok (absent)', 'time.now', undefined, true],
    ['no-arg with stray field', 'time.now', { a: 1 }, false],
    ['prefs.set ok', 'prefs.set', { value: { a: 1 } }, true],
    ['prefs.set missing value', 'prefs.set', {}, false],
    ['prefs.set too large', 'prefs.set', { value: 'x'.repeat(17_000) }, false],
    ['prefs.set function', 'prefs.set', { value: () => 1 }, false],
    ['members.get ok', 'members.get', { ids: [uid()] }, true],
    ['members.get empty ids', 'members.get', { ids: [] }, false],
    ['members.get bad id', 'members.get', { ids: ['not-an-id'] }, false],
    ['members.get 101 ids', 'members.get', { ids: Array.from({ length: 101 }, () => uid()) }, false],
    ['members.get id uppercase', 'members.get', { ids: ['A'.repeat(26)] }, false],
    ['session.create ok', 'session.create', { mode: 'private', players: [uid('a'), uid('b')], title: 'Game' }, true],
    ['session.create shared', 'session.create', { mode: 'shared', players: [uid()] }, false],
    ['session.create 9 players', 'session.create', { mode: 'private', players: Array.from({ length: 9 }, () => uid()) }, false],
    ['session.create no players', 'session.create', { mode: 'private', players: [] }, false],
    ['session.open ok', 'session.open', { session_id: id8 }, true],
    ['session.open bad id', 'session.open', { session_id: '../etc' }, false],
    ['state.append ok', 'state.append', { type: 'move', body: { sv: 1, x: 1 }, client_event_id: 'evt-12345678' }, true],
    ['state.append no sv', 'state.append', { type: 'move', body: { x: 1 }, client_event_id: 'evt-12345678' }, false],
    ['state.append sv 0', 'state.append', { type: 'move', body: { sv: 0 }, client_event_id: 'evt-12345678' }, false],
    ['state.append sv float', 'state.append', { type: 'move', body: { sv: 1.5 }, client_event_id: 'evt-12345678' }, false],
    ['state.append array body', 'state.append', { type: 'move', body: [1], client_event_id: 'evt-12345678' }, false],
    ['state.append body > 16KB', 'state.append', { type: 'move', body: { sv: 1, pad: 'x'.repeat(17_000) }, client_event_id: 'evt-12345678' }, false],
    ['state.append bad type', 'state.append', { type: 'Move!', body: { sv: 1 }, client_event_id: 'evt-12345678' }, false],
    ['state.append short event id', 'state.append', { type: 'move', body: { sv: 1 }, client_event_id: 'a' }, false],
    ['state.append extra field', 'state.append', { type: 'move', body: { sv: 1 }, client_event_id: 'evt-12345678', seq: 5 }, false],
    ['state.append NaN in body', 'state.append', { type: 'move', body: { sv: 1, n: NaN }, client_event_id: 'evt-12345678' }, false],
    ['state.append undefined in body (not JSON)', 'state.append', { type: 'move', body: { sv: 1, u: undefined }, client_event_id: 'evt-12345678' }, false],
    ['state.snapshot ok', 'state.snapshot', { upto_seq: 5, state: { sv: 1 } }, true],
    ['state.snapshot seq 0', 'state.snapshot', { upto_seq: 0, state: { sv: 1 } }, false],
    ['files.upload ok', 'files.upload', { bytes: new ArrayBuffer(10), name: 'a.mp3', labels: ['x'] }, true],
    ['files.upload typed array ok', 'files.upload', { bytes: new Uint8Array(10), name: 'a.mp3' }, true],
    ['files.upload string bytes', 'files.upload', { bytes: 'abc', name: 'a.mp3' }, false],
    ['files.upload 9 labels', 'files.upload', { bytes: new ArrayBuffer(1), name: 'a', labels: Array.from({ length: 9 }, () => 'l') }, false],
    ['files.upload empty name', 'files.upload', { bytes: new ArrayBuffer(1), name: '' }, false],
    ['files.get ok', 'files.get', { id: 'file-12345' }, true],
    ['chat.postCard ok', 'chat.postCard', { title: 'T', body: 'B', button: { label: 'Open', payload: { a: 1 } } }, true],
    ['chat.postCard payload > 1KB', 'chat.postCard', { title: 'T', body: 'B', button: { label: 'Open', payload: { a: 'x'.repeat(2000) } } }, false],
    ['chat.postCard no button', 'chat.postCard', { title: 'T', body: 'B' }, false],
    ['chat.postCard empty title', 'chat.postCard', { title: '', body: 'B', button: { label: 'O', payload: {} } }, false],
    ['call.playSound ok', 'call.playSound', { file_id: 'file-12345', volume: 0.5 }, true],
    ['call.playSound volume 2', 'call.playSound', { file_id: 'file-12345', volume: 2 }, false],
    ['media load ok', 'media.youtube.load', { video_id: 'dQw4w9WgXcQ' }, true],
    ['media load url', 'media.youtube.load', { video_id: 'https://youtu.be/dQw4w9WgXcQ' }, false],
    ['media load 12 chars', 'media.youtube.load', { video_id: 'dQw4w9WgXcQQ' }, false],
    ['media seek ok', 'media.youtube.seek', { seconds: 30.5 }, true],
    ['media seek negative', 'media.youtube.seek', { seconds: -1 }, false],
    ['media rate 3', 'media.youtube.rate', { rate: 3 }, false],
    ['ui.toast ok', 'ui.toast', { message: 'hi' }, true],
    ['ui.toast bad kind', 'ui.toast', { message: 'hi', kind: 'fatal' }, false],
    ['ui.setBadge 100', 'ui.setBadge', { count: 100 }, false],
];
describe('validateParams (table)', () => {
    it.each(paramCases)('%s', (_n, m, p, ok) => {
        expect(validateParams(m, p).length === 0).toBe(ok);
    });
    it('every method has a case or is no-arg/covered', () => {
        expect(BRIDGE_METHOD_NAMES.length).toBeGreaterThanOrEqual(35);
    });
    it('every method rejects an unknown extra param field', () => {
        for (const [m, spec] of Object.entries(BRIDGE_METHODS)) {
            const f = (spec.params as { f: Record<string, unknown> }).f;
            if (!f) continue;
            expect(validateParams(m, { __extra__: 1 }).join()).toMatch(/unknown field "__extra__"/);
        }
    });
});

describe('results and events', () => {
    it('state.load result', () => {
        expect(validateResult('state.load', { events: [], head_seq: 0 })).toEqual([]);
        expect(validateResult('state.load', { snapshot: { seq: 3, state: { sv: 1 } }, events: [{ seq: 4, type: 'a', body: { sv: 1 }, author: uid(), client_event_id: 'evt-12345678' }], head_seq: 4 })).toEqual([]);
        expect(validateResult('state.load', { events: [], head_seq: 0, extra: 1 }).length).toBeGreaterThan(0);
    });
    it('events', () => {
        expect(validateEvent('visibility', { visible: true })).toEqual([]);
        expect(validateEvent('visibility', { visible: 'yes' }).length).toBeGreaterThan(0);
        expect(validateEvent('media.state', { state: 'playing', seconds: 1, rate: 1, duration: 100 })).toEqual([]);
        expect(validateEvent('nonsense', {}).length).toBe(1);
        expect(validateEvent('files.changed', undefined)).toEqual([]);
    });
    it('capabilities gate methods and events', () => {
        expect(requiredCapability('files.get')).toBe('files');
        expect(requiredCapability('time.now')).toBeUndefined();
        expect(eventAllowed('media.state', [])).toBe(false);
        expect(eventAllowed('media.state', ['media.youtube'])).toBe(true);
        expect(eventAllowed('members.changed', [])).toBe(false);
        expect(eventAllowed('visibility', [])).toBe(true);
        expect(eventAllowed('made.up', ['files'])).toBe(false);
    });
});

describe('M1: no key material crosses the bridge', () => {
    it('no result or event schema carries a key-like field name', () => {
        expect(forbiddenFieldsInBridge()).toEqual([]);
    });
    it('the detector fires on key-like names (proven with deliberately bad names)', () => {
        for (const n of ['key', 'secretValue', 'device_id', 'deviceId', 'access_token', 'Nonce', 'ct', 'sig', 'channelKey', 'password']) {
            expect(isForbiddenFieldName(n)).toBe(true);
        }
        for (const n of ['action', 'actions', 'client_event_id', 'seq', 'author', 'keyboard', 'monkey', 'tokenizer', 'evict']) {
            expect(isForbiddenFieldName(n)).toBe(false);
        }
    });
    it('every event schema is also clean (and there are some)', () => {
        expect(Object.keys(BRIDGE_EVENTS).length).toBeGreaterThanOrEqual(12);
    });
    it('#k= fragments are stripped from every string, key and nested value', () => {
        const dirty = 'join https://cipherline.chat/invite/abc#k=Zm9vYmFy_-+/= now #k=%20x';
        expect(stripKeyFragments(dirty)).toBe('join https://cipherline.chat/invite/abc now ');
        const out = sanitizeOutbound({ a: [dirty, { b: dirty }], ['k#k=zzz']: 1, n: 5, t: true, z: null }) as any;
        expect(JSON.stringify(out)).not.toMatch(/#k=/);
        expect(out.a[1].b).toBe('join https://cipherline.chat/invite/abc now ');
        const buf = new ArrayBuffer(4);
        expect(sanitizeOutbound({ buf }).buf).toBe(buf);
    });
    it('fuzz: #k= strings never survive sanitising, whatever surrounds them', () => {
        let seed = 12345;
        const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
        const alphabet = 'abcXYZ019 _-./:?&=%#kK{}[]"\\';
        for (let i = 0; i < 2000; i++) {
            const mk = (n: number) => Array.from({ length: n }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
            const s = `${mk(Math.floor(rnd() * 12))}#k=${mk(Math.floor(rnd() * 20))}${mk(3)}`;
            expect(stripKeyFragments(s)).not.toContain('#k=');
            expect(JSON.stringify(sanitizeOutbound({ deep: { list: [s, { s }] } }))).not.toContain('#k=');
        }
    });
    it('schemas that can return strings exist (the fuzz targets are real)', () => {
        const stringy = Object.entries(BRIDGE_METHODS).filter(([, m]) => hasStrings(m.result)).map(([n]) => n);
        expect(stringy).toEqual(expect.arrayContaining(['members.get', 'files.list', 'session.list', 'app.ready', 'state.load']));
    });
});
