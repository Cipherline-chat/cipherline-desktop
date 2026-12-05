import { describe, it, expect } from 'vitest';
import {
    MessageType, FLAG_NO_AUTO_START, splitSignature, isSingleCompleteType, encodeBody, encodeMessage, decodeMessage,
    messageLength, parseBusAddresses, sessionBusAddresses, authExternalRequest, authAccepted, pairsToRecord, recordToPairs,
    MAX_MESSAGE_BYTES,
} from './dbus-wire';

/**
 * Reference bytes from an INDEPENDENT implementation: GLib's GDBus
 * (python3-gi, Gio.DBusMessage.to_blob), generated once on the dev box. GDBus
 * writes the header fields in a different (equally valid) order than we do,
 * so whole messages are compared field by field after decoding, and BODIES
 * (where the encoding is fully determined by signature + values) byte for byte.
 */
const G = {
    hello: '6c01000100000000010000006e00000001016f00150000002f6f72672f667265656465736b746f702f4442757300000002017300140000006f72672e667265656465736b746f702e444275730000000006017300140000006f72672e667265656465736b746f702e4442757300000000030173000500000048656c6c6f000000',
    searchItems: '6c01020162000000030000009400000001016f00180000002f6f72672f667265656465736b746f702f736563726574730000000000000000020173001e0000006f72672e667265656465736b746f702e5365637265742e53657276696365000006017300170000006f72672e667265656465736b746f702e73656372657473000801670005617b73737d000000000000030173000b0000005365617263684974656d7300000000005a000000000000000b0000006170706c69636174696f6e000a0000004369706865726c696e6500000a0000007864673a736368656d610000250000006368726f6d655f6c69627365637265745f6f735f63727970745f70617373776f72645f763200',
    openSession: '6c01020115000000040000008c00000001016f00180000002f6f72672f667265656465736b746f702f736563726574730000000000000000020173001e0000006f72672e667265656465736b746f702e5365637265742e53657276696365000006017300170000006f72672e667265656465736b746f702e73656372657473000801670002737600030173000b0000004f70656e53657373696f6e000000000005000000706c61696e000173000000000000000000',
    getSecrets: '6c0102018c000000050000009300000001016f00180000002f6f72672f667265656465736b746f702f736563726574730000000000000000020173001e0000006f72672e667265656465736b746f702e5365637265742e53657276696365000006017300170000006f72672e667265656465736b746f702e73656372657473000801670003616f6f0000000000000000030173000a00000047657453656372657473000000000000600000002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f31002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f3200230000002f6f72672f667265656465736b746f702f736563726574732f73657373696f6e2f733100',
    setAttributes: '6c010201fa000000060000009c00000001016f002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f310000000000020173001f0000006f72672e667265656465736b746f702e444275732e50726f706572746965730006017300170000006f72672e667265656465736b746f702e736563726574730008016700037373760000000000000000030173000300000053657400000000001b0000006f72672e667265656465736b746f702e5365637265742e4974656d000a000000417474726962757465730005617b73737d000000ba000000000000000b0000006170706c69636174696f6e00260000004369706865726c696e65202871756172616e74696e6564206475706c6963617465206b657929000000000000270000006369706865726c696e653a71756172616e74696e65642d66726f6d2d6170706c69636174696f6e000a0000004369706865726c696e650000000000000a0000007864673a736368656d610000250000006368726f6d655f6c69627365637265745f6f735f63727970745f70617373776f72645f763200',
    exotic: '6c0100015f000000090000005200000001016f00020000002f610000000000000201730003000000612e6200000000000601730003000000612e620000000000080167000d79626e716975787464736f677600000000000003017300010000005800000000000000ff00000001000000fefffffff9ffffff00286bee00000000ffffffffffffdfffffffffffffffffff000000000000f83f0600000068c3a96c6c6f0000040000002f782f790005617b73767d0001760004286179290000000003000000000102',
    exoticBE: '420100010000005f000000090000005201016f00000000022f610000000000000201730000000003612e6200000000000601730000000003612e620000000000080167000d79626e716975787464736f677600000000000003017300000000015800000000000000ff00000000000001fffefffffffffff9ee6b280000000000ffdfffffffffffffffffffffffffffff3ff80000000000000000000668c3a96c6c6f0000000000042f782f790005617b73767d0001760004286179290000000000000003000102',
    nested: '6c010001700000000a0000005200000001016f00020000002f610000000000000201730003000000612e6200000000000601730003000000612e62000000000008016700116161796128797629617b73617b73767d7d0000030173000100000059000000000000000c0000000200000061620000000000001e00000000000000010173000100000071000000000000000202617900000000020000007a7a00003000000000000000010000006b0000001000000000000000010000006e000175000000000500000001000000650000000000000000000000',
    searchReply: '6c02000198000000070000003800000007017300040000003a312e300000000006017300050000003a312e34320000000801670004616f616f000000000000000501750003000000600000002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f32002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f3100300000002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f3300',
    searchReplyBE: '4202000100000038000000070000003807017300000000043a312e300000000006017300000000053a312e34320000000801670004616f616f000000000000000501750000000003000000300000002b2f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f320000000000',
    getSecretsReply: '6c020001f7000000070000004000000007017300040000003a312e300000000006017300050000003a312e3432000000080167000c617b6f286f6179617973297d000000000000000501750005000000ef000000000000002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f3100230000002f6f72672f667265656465736b746f702f736563726574732f73657373696f6e2f733100000000000600000070772d6f6e6500000a000000746578742f706c61696e00002b0000002f6f72672f667265656465736b746f702f736563726574732f636f6c6c656374696f6e2f6c6f67696e2f3200230000002f6f72672f667265656465736b746f702f736563726574732f73657373696f6e2f733100000000000600000070772d74776f00000a000000746578742f706c61696e00',
    getAttrsReply: '6c0200016a000000070000003000000007017300040000003a312e300000000006017300050000003a312e34320000000801670001760000050175000800000005617b73737d00005a000000000000000b0000006170706c69636174696f6e000a0000004369706865726c696e6500000a0000007864673a736368656d610000250000006368726f6d655f6c69627365637265745f6f735f63727970745f70617373776f72645f763200',
    setReply: '6c02000100000000070000002800000007017300040000003a312e300000000006017300050000003a312e34320000000501750006000000',
    errorReply: '6c03000118000000070000006800000007017300040000003a312e300000000004017300280000006f72672e667265656465736b746f702e444275732e4572726f722e556e6b6e6f776e4f626a656374000000000000000006017300050000003a312e343200000008016700017300000501750006000000130000004e6f2073756368206f626a656374207061746800',
};
const blob = (k: keyof typeof G) => Buffer.from(G[k], 'hex');
/** The body of a whole message (it is the last `bodyLen` bytes). */
function bodyOf(b: Buffer): Buffer {
    const bodyLen = b[0] === 0x6c ? b.readUInt32LE(4) : b.readUInt32BE(4);
    return b.subarray(b.length - bodyLen);
}

const SECRETS = { destination: 'org.freedesktop.secrets', path: '/org/freedesktop/secrets', interface: 'org.freedesktop.Secret.Service' };
const ITEM1 = '/org/freedesktop/secrets/collection/login/1';
const ITEM2 = '/org/freedesktop/secrets/collection/login/2';
const ITEM3 = '/org/freedesktop/secrets/collection/login/3';
const SESSION = '/org/freedesktop/secrets/session/s1';
const EXOTIC = [255, true, -2, 65535, -7, 4000000000, -9007199254740993n, 18446744073709551615n, 1.5, 'héllo', '/x/y', 'a{sv}',
    { signature: 'v', value: { signature: '(ay)', value: [Buffer.from([0, 1, 2])] } }];
const NESTED = [
    [Buffer.from('ab'), Buffer.alloc(0)],
    [[1, { signature: 's', value: 'q' }], [2, { signature: 'ay', value: Buffer.from('zz') }]],
    [['k', [['n', { signature: 'u', value: 5 }]]], ['e', []]],
];

describe('signatures', () => {
    it('splits complete types', () => {
        expect(splitSignature('')).toEqual([]);
        expect(splitSignature('sa{ss}(ao)v')).toEqual(['s', 'a{ss}', '(ao)', 'v']);
        expect(splitSignature('a{o(oayays)}')).toEqual(['a{o(oayays)}']);
        expect(splitSignature('aaya(yv)a{sa{sv}}')).toEqual(['aay', 'a(yv)', 'a{sa{sv}}']);
    });
    it('rejects malformed and unsupported ones', () => {
        for (const bad of ['a', '(', '()', '(s', 'a{', 'a{s}', 'a{sss}', 'a{vs}', '{ss}', 'h', 'z', 'a{(s)s}', 'a'.repeat(300) + 's']) {
            expect(() => splitSignature(bad), bad).toThrow();
        }
        expect(() => splitSignature('a'.repeat(70) + 's')).toThrow(/deep/);
        expect(isSingleCompleteType('a{ss}')).toBe(true);
        expect(isSingleCompleteType('ss')).toBe(false);
        expect(isSingleCompleteType('')).toBe(false);
    });
});

describe('bodies: byte-identical to GDBus', () => {
    it('SearchItems a{ss}', () => {
        expect(encodeBody('a{ss}', [[['application', 'Cipherline'], ['xdg:schema', 'chrome_libsecret_os_crypt_password_v2']]]))
            .toEqual(bodyOf(blob('searchItems')));
    });
    it('OpenSession sv', () => {
        expect(encodeBody('sv', ['plain', { signature: 's', value: '' }])).toEqual(bodyOf(blob('openSession')));
    });
    it('GetSecrets aoo', () => {
        expect(encodeBody('aoo', [[ITEM1, ITEM2], SESSION])).toEqual(bodyOf(blob('getSecrets')));
    });
    it('Properties.Set(Attributes) ssv with a{ss} inside', () => {
        const attrs = recordToPairs({
            application: 'Cipherline (quarantined duplicate key)',
            'cipherline:quarantined-from-application': 'Cipherline',
            'xdg:schema': 'chrome_libsecret_os_crypt_password_v2',
        });
        expect(encodeBody('ssv', ['org.freedesktop.Secret.Item', 'Attributes', { signature: 'a{ss}', value: attrs }]))
            .toEqual(bodyOf(blob('setAttributes')));
    });
    it('every basic type, alignment after each (ybnqiuxtdsogv, nested variants)', () => {
        expect(encodeBody('ybnqiuxtdsogv', EXOTIC)).toEqual(bodyOf(blob('exotic')));
    });
    it('arrays of arrays, structs with variants, dicts of dicts (incl. empty)', () => {
        expect(encodeBody('aaya(yv)a{sa{sv}}', NESTED)).toEqual(bodyOf(blob('nested')));
    });
});

describe('whole messages', () => {
    it('decodes GDBus method calls to the same fields we encode', () => {
        const cases: Array<[keyof typeof G, Parameters<typeof encodeMessage>[0]]> = [
            ['hello', { type: MessageType.MethodCall, flags: 0, serial: 1, destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'Hello', body: [] }],
            ['openSession', { type: MessageType.MethodCall, flags: FLAG_NO_AUTO_START, serial: 4, ...SECRETS, member: 'OpenSession', signature: 'sv', body: ['plain', { signature: 's', value: '' }] }],
            ['getSecrets', { type: MessageType.MethodCall, flags: FLAG_NO_AUTO_START, serial: 5, ...SECRETS, member: 'GetSecrets', signature: 'aoo', body: [[ITEM1, ITEM2], SESSION] }],
        ];
        for (const [k, m] of cases) {
            const theirs = decodeMessage(blob(k));
            const ours = decodeMessage(encodeMessage(m));
            expect(ours, k).toEqual(theirs);
            expect(theirs.flags & FLAG_NO_AUTO_START, k).toBe(m.flags & FLAG_NO_AUTO_START);
            // Same body bytes, same total size (only the header field order differs).
            expect(bodyOf(encodeMessage(m)), k).toEqual(bodyOf(blob(k)));
            expect(encodeMessage(m).length, k).toBe(blob(k).length);
        }
    });

    it('decodes GDBus replies, little- AND big-endian', () => {
        const sr = decodeMessage(blob('searchReply'));
        expect(sr).toMatchObject({ type: MessageType.MethodReturn, replySerial: 3, serial: 7, sender: ':1.0', destination: ':1.42', signature: 'aoao' });
        expect(sr.body).toEqual([[ITEM2, ITEM1], [ITEM3]]);
        const be = decodeMessage(blob('searchReplyBE'));
        expect(be.body).toEqual([[ITEM2], []]);
        expect(be.replySerial).toBe(3);

        const gs = decodeMessage(blob('getSecretsReply'));
        expect(gs.signature).toBe('a{o(oayays)}');
        expect(gs.body).toEqual([[
            [ITEM1, [SESSION, Buffer.alloc(0), Buffer.from('pw-one'), 'text/plain']],
            [ITEM2, [SESSION, Buffer.alloc(0), Buffer.from('pw-two'), 'text/plain']],
        ]]);

        const ga = decodeMessage(blob('getAttrsReply'));
        expect(ga.body).toEqual([{ signature: 'a{ss}', value: [['application', 'Cipherline'], ['xdg:schema', 'chrome_libsecret_os_crypt_password_v2']] }]);
        expect(pairsToRecord((ga.body[0] as { value: unknown }).value)).toEqual({ application: 'Cipherline', 'xdg:schema': 'chrome_libsecret_os_crypt_password_v2' });

        expect(decodeMessage(blob('setReply'))).toMatchObject({ type: MessageType.MethodReturn, replySerial: 6, body: [] });
        expect(decodeMessage(blob('errorReply'))).toMatchObject({
            type: MessageType.Error, replySerial: 6, errorName: 'org.freedesktop.DBus.Error.UnknownObject', body: ['No such object path'],
        });
    });

    it('decodes every basic type and nesting from GDBus, both byte orders', () => {
        expect(decodeMessage(blob('exotic')).body).toEqual(EXOTIC);
        expect(decodeMessage(blob('exoticBE')).body).toEqual(EXOTIC);
        expect(decodeMessage(blob('nested')).body).toEqual(NESTED);
    });

    it('round-trips what it encodes', () => {
        const m = { type: MessageType.MethodCall, flags: 0, serial: 77, destination: 'a.b', path: '/a', interface: 'a.b', member: 'X', signature: 'ybnqiuxtdsogv', body: EXOTIC } as const;
        const d = decodeMessage(encodeMessage({ ...m, body: [...m.body] }));
        expect(d).toMatchObject({ serial: 77, member: 'X', signature: 'ybnqiuxtdsogv' });
        expect(d.body).toEqual(EXOTIC);
    });

    it('messageLength frames a stream: null until the fixed header is in, then the exact size', () => {
        const b = blob('getSecretsReply');
        expect(messageLength(b.subarray(0, 15))).toBeNull();
        expect(messageLength(b.subarray(0, 16))).toBe(b.length);
        expect(messageLength(Buffer.concat([b, blob('setReply')]))).toBe(b.length);
    });
});

describe('malformed input never decodes', () => {
    const good = blob('getSecretsReply');
    const mutate = (fn: (b: Buffer) => void) => { const b = Buffer.from(good); fn(b); return b; };
    it('rejects bad framing', () => {
        expect(() => decodeMessage(good.subarray(0, good.length - 1))).toThrow();
        expect(() => decodeMessage(Buffer.concat([good, Buffer.alloc(8)]))).toThrow();
        expect(() => messageLength(mutate(b => { b[0] = 0x58; }))).toThrow(/byte-order/);
        expect(() => messageLength(mutate(b => { b[3] = 2; }))).toThrow(/version/);
        expect(() => messageLength(mutate(b => { b.writeUInt32LE(MAX_MESSAGE_BYTES, 4); }))).toThrow(/too large/);
        expect(() => decodeMessage(mutate(b => { b.writeUInt32LE(0, 8); }))).toThrow(/serial 0/);
    });
    it('rejects bad contents', () => {
        // A string length that runs past the end of the message.
        const sr = blob('searchReply');
        const bodyAt = sr.length - sr.readUInt32LE(4);
        expect(() => decodeMessage(mutate(() => {}))).not.toThrow();
        expect(() => decodeMessage((() => { const b = Buffer.from(sr); b.writeUInt32LE(0xffff, bodyAt + 4); return b; })())).toThrow();
        // A missing NUL terminator.
        expect(() => decodeMessage((() => { const b = Buffer.from(sr); b[bodyAt + 8 + 43] = 0x41; return b; })())).toThrow();
        // A header field with the wrong type: REPLY_SERIAL (5) carried as the string "2", by hand.
        const wrongType = Buffer.from('6c02000100000000010000000a00000005017300010000003200000000000000', 'hex');
        expect(messageLength(wrongType)).toBe(wrongType.length);
        expect(() => decodeMessage(wrongType)).toThrow(/header field 5/);
        // The same message with the field typed right (u 2) decodes.
        const rightType = Buffer.from('6c0200010000000001000000080000000501750002000000', 'hex');
        expect(decodeMessage(rightType).replySerial).toBe(2);
    });
    it('rejects a boolean that is not 0/1 and an object path that is not one', () => {
        const b = encodeMessage({ type: MessageType.MethodCall, flags: 0, serial: 1, path: '/a', member: 'M', signature: 'b', body: [true] });
        const t = Buffer.from(b); t[t.length - 4] = 2;
        expect(() => decodeMessage(t)).toThrow(/boolean/);
        expect(() => encodeBody('o', ['not/a/path'])).toThrow(/object path/);
        expect(() => encodeBody('o', ['/a//b'])).toThrow(/object path/);
        const o = encodeMessage({ type: MessageType.MethodCall, flags: 0, serial: 1, path: '/a', member: 'M', signature: 's', body: ['/a//b'] });
        const asPath = Buffer.from(o); // retype the body signature s -> o
        const sigAt = asPath.indexOf(Buffer.from([0x08, 0x01, 0x67, 0x00, 0x01, 0x73]));
        asPath[sigAt + 5] = 0x6f;
        expect(() => decodeMessage(asPath)).toThrow(/object path/);
    });
    it('the encoder refuses values that do not fit their type', () => {
        expect(() => encodeBody('y', [256])).toThrow();
        expect(() => encodeBody('u', [-1])).toThrow();
        expect(() => encodeBody('i', [1.5])).toThrow();
        expect(() => encodeBody('t', [-1n])).toThrow();
        expect(() => encodeBody('x', [2n ** 63n])).toThrow();
        expect(() => encodeBody('s', ['a\0b'])).toThrow(/NUL/);
        expect(() => encodeBody('ay', ['not bytes'])).toThrow();
        expect(() => encodeBody('a{ss}', [{ a: 'b' }])).toThrow(/pairs/);
        expect(() => encodeBody('v', ['bare'])).toThrow();
        expect(() => encodeBody('(ss)', [['one']])).toThrow();
        expect(() => encodeBody('ss', ['one'])).toThrow();
        expect(() => encodeMessage({ type: MessageType.MethodCall, flags: 0, serial: 0, body: [] })).toThrow(/serial/);
    });
});

describe('bus addresses', () => {
    it('parses unix path and abstract entries, unescapes, skips the rest', () => {
        expect(parseBusAddresses('unix:path=/run/user/1000/bus')).toEqual([{ kind: 'path', path: '/run/user/1000/bus' }]);
        expect(parseBusAddresses('unix:abstract=/tmp/dbus-AbC,guid=0123456789abcdef0123456789abcdef'))
            .toEqual([{ kind: 'abstract', path: '/tmp/dbus-AbC' }]);
        expect(parseBusAddresses('tcp:host=localhost,port=1;unix:path=/tmp/a%20b;autolaunch:;unix:tmpdir=/tmp'))
            .toEqual([{ kind: 'path', path: '/tmp/a b' }]);
        expect(parseBusAddresses('')).toEqual([]);
    });
    it('falls back to $XDG_RUNTIME_DIR/bus like libdbus and sd-bus', () => {
        expect(sessionBusAddresses({ XDG_RUNTIME_DIR: '/run/user/1001/' })).toEqual([{ kind: 'path', path: '/run/user/1001/bus' }]);
        expect(sessionBusAddresses({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/x', XDG_RUNTIME_DIR: '/run/user/1' })).toEqual([{ kind: 'path', path: '/x' }]);
        expect(sessionBusAddresses({ XDG_RUNTIME_DIR: 'relative' })).toEqual([]);
        expect(sessionBusAddresses({})).toEqual([]);
    });
});

describe('SASL EXTERNAL', () => {
    it('sends the leading NUL, then our uid as hex of its decimal string', () => {
        expect(authExternalRequest(1001)).toEqual(Buffer.from('\0AUTH EXTERNAL 31303031\r\n', 'latin1'));
        expect(authExternalRequest(0)).toEqual(Buffer.from('\0AUTH EXTERNAL 30\r\n', 'latin1'));
    });
    it('accepts only OK <guid>', () => {
        expect(authAccepted('OK 0123456789abcdef0123456789abcdef')).toBe(true);
        expect(authAccepted('REJECTED EXTERNAL')).toBe(false);
        expect(authAccepted('OK')).toBe(false);
        expect(authAccepted('ERROR')).toBe(false);
    });
});

describe('a{ss} helpers', () => {
    it('pairs <-> record, sorted, no prototype keys', () => {
        const r = pairsToRecord([['b', '2'], ['a', '1'], ['__proto__', 'x']]);
        expect(Object.getPrototypeOf(r)).toBeNull();
        expect(r.__proto__).toBe('x');
        expect(recordToPairs({ b: '2', a: '1' })).toEqual([['a', '1'], ['b', '2']]);
        expect(() => pairsToRecord([['a', 1]])).toThrow();
        expect(() => pairsToRecord('x')).toThrow();
    });
});
