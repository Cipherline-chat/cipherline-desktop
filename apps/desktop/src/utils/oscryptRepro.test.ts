import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs script helper, no type declarations
import * as lib from '../../scripts/oscrypt-repro-lib.mjs';

/**
 * Helpers for scripts/oscrypt-first-launch-repro.mjs (the Linux os_crypt
 * double-key repro; electron/oscrypt-settle.ts is the fix). The script deletes
 * keyring items and launches real builds, so only its pure parts run here.
 */

const SEARCH_REPLY = `method return time=1 sender=:1.0 -> destination=:1.9 serial=7 reply_serial=2
   array [
      object path "/org/freedesktop/secrets/collection/login/2"
      object path "/org/freedesktop/secrets/collection/login/1"
   ]
   array [
      object path "/org/freedesktop/secrets/collection/login/1"
   ]`;

const ATTRS_REPLY = `method return time=1 sender=:1.0 -> destination=:1.9 serial=9 reply_serial=2
   variant       array [
         dict entry(
            string "application"
            string "Cipherline"
         )
         dict entry(
            string "xdg:schema"
            string "chrome_libsecret_os_crypt_password_v2"
         )
      ]`;

describe('D-Bus reply parsing', () => {
    it('object paths: in order, each once (the unlocked and locked arrays can repeat one)', () => {
        expect(lib.parseDbusObjectPaths(SEARCH_REPLY)).toEqual([
            '/org/freedesktop/secrets/collection/login/2',
            '/org/freedesktop/secrets/collection/login/1',
        ]);
        expect(lib.parseDbusObjectPaths('')).toEqual([]);
    });
    it('a{ss} attributes', () => {
        expect(lib.parseDbusStringDict(ATTRS_REPLY)).toEqual({ application: 'Cipherline', 'xdg:schema': lib.OS_CRYPT_SECRET_SCHEMA });
        expect(lib.parseDbusStringDict('garbage')).toEqual({});
    });
});

describe('countAppKeys', () => {
    const item = (application: string | undefined, schema = lib.OS_CRYPT_SECRET_SCHEMA) =>
        ({ path: '/x', attrs: { 'xdg:schema': schema, ...(application === undefined ? {} : { application }) } });
    it('counts only os_crypt items for this app name', () => {
        const items = [item('Cipherline'), item('Cipherline'), item('desktop'), item('Cipherline', lib.OS_CRYPT_DUMMY_SCHEMA), item(undefined)];
        expect(lib.countAppKeys(items, 'Cipherline')).toBe(2);
        expect(lib.countAppKeys(items, 'desktop')).toBe(1);
        expect(lib.countAppKeys([], 'Cipherline')).toBe(0);
    });
});

describe('classifyLaunchLog', () => {
    it('ok: the store opened', () => {
        expect(lib.classifyLaunchLog('[keyring] probe=unlocked\n[Main] secureStore initialized\n')).toBe('ok');
    });
    it('locked wins over the "initialized" line a locked init also prints', () => {
        expect(lib.classifyLaunchLog(
            '[SecureStore] master key could not be unlocked — entering locked state Error: Error while decrypting the ciphertext provided to safeStorage.decryptString.\n[Main] secureStore initialized\n',
        )).toBe('locked');
        expect(lib.classifyLaunchLog('[SecureStore] stored key is wrapped but safeStorage is unavailable — locked')).toBe('locked');
    });
    it('unknown: nothing decisive yet (still starting, or crashed)', () => {
        expect(lib.classifyLaunchLog('')).toBe('unknown');
        expect(lib.launchSettled('[keyring] probe=unlocked')).toBe(false);
        expect(lib.launchSettled('[Main] secureStore initialized')).toBe(true);
    });
});

describe('parseSettleLine', () => {
    it('reads the fixed build\'s wait line', () => {
        expect(lib.parseSettleLine('x\n[SecureStore] async key provider available after 37 ms, before the first safeStorage call\n'))
            .toEqual({ result: 'available', ms: 37 });
        expect(lib.parseSettleLine('[SecureStore] async key provider no-api after 0 ms')).toEqual({ result: 'no-api', ms: 0 });
    });
    it('null for a build without the fix', () => {
        expect(lib.parseSettleLine('[Main] secureStore initialized')).toBeNull();
    });
});

// Trimmed from a real capture (published 0.1.10-staging.310, first launch, two keys made).
const call = (t: string, sender: string, member: string, body = '') =>
    `method call time=${t} sender=${sender} -> destination=org.freedesktop.secrets serial=1 path=/org/freedesktop/secrets; interface=org.freedesktop.Secret.Service; member=${member}\n${body}`;
const SEARCH = '   array [\n      dict entry(\n         string "application"\n         string "Cipherline"\n      )\n   ]\n';
const CREATE = '   array [\n      dict entry(\n         string "org.freedesktop.Secret.Item.Attributes"\n         variant             array [\n               dict entry(\n                  string "xdg:schema"\n                  string "chrome_libsecret_os_crypt_password_v2"\n               )\n            ]\n      )\n   ]\n';
const DUMMY = '   array [\n      dict entry(\n                  string "xdg:schema"\n                  string "_chrome_dummy_schema_for_unlocking"\n      )\n   ]\n';
const PLAIN = '   string "plain"\n   variant       string ""\n';
const DH = '   string "dh-ietf1024-sha256-aes128-cbc-pkcs7"\n   variant       array of bytes [\n         00 cc\n      ]\n';

describe('analyzeSecretsTrace', () => {
    it('the double-key interleaving: both clients searched before either created -> race window HIT, two creators', () => {
        const text = [
            call('100.308', ':1.5', 'ReadAlias', '   string "default"\n'),
            call('100.310', ':1.5', 'OpenSession', PLAIN),
            call('100.311', ':1.5', 'SearchItems', SEARCH),             // async provider: nothing there
            call('100.323', ':1.15', 'OpenSession', DH),
            call('100.331', ':1.15', 'CreateItem', DUMMY),              // libsecret's unlock check: not a key
            call('100.339', ':1.15', 'SearchItems', SEARCH),            // sync: still nothing there
            call('100.341', ':1.15', 'CreateItem', CREATE),             // key 1 (wraps store.key)
            call('100.347', ':1.5', 'CreateItem', CREATE),              // key 2, on its stale "not found"
        ].join('');
        const r = lib.analyzeSecretsTrace(text, 'Cipherline');
        expect(r.creators).toBe(2);
        expect(r.raceWindowHit).toBe(true);
        expect(r.clients).toEqual([
            { sender: ':1.5', kind: 'async', searchedAt: 100.311, createdAt: 100.347 },
            { sender: ':1.15', kind: 'sync', searchedAt: 100.339, createdAt: 100.341 },
        ]);
    });

    it('the fixed order: async creates, THEN sync searches (and finds it) -> no hit, one creator', () => {
        const text = [
            call('1.000', ':1.5', 'OpenSession', PLAIN),
            call('1.001', ':1.5', 'SearchItems', SEARCH),
            call('1.010', ':1.5', 'CreateItem', CREATE),
            call('1.020', ':1.9', 'OpenSession', DH),
            call('1.021', ':1.9', 'CreateItem', DUMMY),
            call('1.022', ':1.9', 'SearchItems', SEARCH),
        ].join('');
        const r = lib.analyzeSecretsTrace(text, 'Cipherline');
        expect(r.creators).toBe(1);
        expect(r.raceWindowHit).toBe(false);
        expect(r.clients.map((c: { kind: string }) => c.kind)).toEqual(['async', 'sync']);
    });

    it('searches for ANOTHER app name and the dummy item do not count', () => {
        const text = call('1', ':1.2', 'SearchItems', SEARCH.replace('Cipherline', 'chrome-string_to_get_empty_result')) + call('2', ':1.2', 'CreateItem', DUMMY);
        expect(lib.analyzeSecretsTrace(text, 'Cipherline')).toEqual({ clients: [], creators: 0, raceWindowHit: false });
        expect(lib.analyzeSecretsTrace('', 'Cipherline')).toEqual({ clients: [], creators: 0, raceWindowHit: false });
    });
});

describe('summarize / formatSummary', () => {
    it('per-label totals, in first-seen order', () => {
        const rows = lib.summarize([
            { label: 'before', keys: 2, relaunch: 'locked' },
            { label: 'after', keys: 1, relaunch: 'ok' },
            { label: 'before', keys: 1, relaunch: 'ok' },
            { label: 'before', keys: 2, relaunch: 'ok' },
            { label: 'after', keys: 0, relaunch: 'unknown' },
        ]);
        expect(rows).toEqual([
            { label: 'before', n: 3, twoOrMore: 2, noKey: 0, relaunchLocked: 1, relaunchUnknown: 0, traced: 0, raceWindowHits: 0 },
            { label: 'after', n: 2, twoOrMore: 0, noKey: 1, relaunchLocked: 0, relaunchUnknown: 1, traced: 0, raceWindowHits: 0 },
        ]);
        expect(lib.formatSummary(rows)).toBe(
            'before: two keys in 2/3 first launches; relaunch LOCKED 1/3\n' +
            'after: two keys in 0/2 first launches; relaunch LOCKED 0/2; no key at all 1/2; relaunch undecided 1/2',
        );
    });
});

describe('summarize: traced runs', () => {
    it('traced runs add the race-window count', () => {
        const rows = lib.summarize([
            { label: 'b', keys: 2, relaunch: 'ok', trace: { raceWindowHit: true } },
            { label: 'b', keys: 1, relaunch: 'ok', trace: { raceWindowHit: false } },
        ]);
        expect(lib.formatSummary(rows)).toBe('b: two keys in 1/2 first launches; relaunch LOCKED 0/2; both clients searched before either created in 1/2 traced launches');
    });
});

describe('interleave', () => {
    it('ABAB, so load drift on the box hits each build alike', () => {
        expect(lib.interleave(['before', 'after'], 2)).toEqual([
            { label: 'before', i: 1 }, { label: 'after', i: 1 }, { label: 'before', i: 2 }, { label: 'after', i: 2 },
        ]);
    });
});

describe('parseArgs', () => {
    it('bins, trials, json', () => {
        const o = lib.parseArgs(['--bin', 'before=/a/cipherline', '--bin', 'after=/b/x=y/cipherline', '--trials', '25', '--json', '/tmp/o.json']);
        expect(o.bins).toEqual([{ label: 'before', bin: '/a/cipherline' }, { label: 'after', bin: '/b/x=y/cipherline' }]);
        expect(o.trials).toBe(25);
        expect(o.json).toBe('/tmp/o.json');
        expect(o.app).toBe('Cipherline');
        expect(o.trace).toBe(false);
        expect(lib.parseArgs(['--bin', 'a=/x', '--trace']).trace).toBe(true);
    });
    it('rejects what would make a meaningless run', () => {
        expect(() => lib.parseArgs([])).toThrow(/--bin/);
        expect(() => lib.parseArgs(['--bin', '/no/label'])).toThrow(/label=/);
        expect(() => lib.parseArgs(['--bin', 'a=/x', '--bin', 'a=/y'])).toThrow(/unique/);
        expect(() => lib.parseArgs(['--bin', 'a=/x', '--trials', '0'])).toThrow(/positive/);
        expect(() => lib.parseArgs(['--bin', 'a=/x', '--bogus'])).toThrow(/unknown/);
    });
});
