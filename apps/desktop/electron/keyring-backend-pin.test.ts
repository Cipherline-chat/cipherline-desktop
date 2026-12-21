import { describe, it, expect } from 'vitest';
import {
    backendToSwitch, parsePin, decidePasswordStore, backendToPin, nextBackendToTry, withTryArgs, writePin, readPin,
    PW_TRY_ARG, PW_TRIED_ARG, SEARCH_ORDER,
} from './keyring-backend-pin';

const locked = { platform: 'linux', storeStatus: 'locked', keyringState: 'unlocked', backend: 'kwallet6', wrappedPrefix: 'v11', pin: null as string | null, argv: ['app'] };

describe('keyring backend pin', () => {
    it('maps only real keyring backends', () => {
        expect(backendToSwitch('kwallet6')).toBe('kwallet6');
        expect(backendToSwitch('gnome_libsecret')).toBe('gnome-libsecret');
        expect(backendToSwitch('basic_text')).toBeNull();
        expect(backendToSwitch('__proto__')).toBeNull();
        expect(backendToSwitch(null)).toBeNull();
    });
    it('parses a pin strictly', () => {
        expect(parsePin('{"passwordStore":"kwallet5"}')).toBe('kwallet5');
        expect(parsePin('{"passwordStore":"basic"}')).toBeNull();
        expect(parsePin('{"passwordStore":"--evil"}')).toBeNull();
        expect(parsePin('nope')).toBeNull();
    });
    it('pins on Linux only, never over an explicit flag', () => {
        expect(decidePasswordStore({ platform: 'linux', argv: ['a'], pin: 'kwallet5' })).toBe('kwallet5');
        expect(decidePasswordStore({ platform: 'win32', argv: ['a'], pin: 'kwallet5' })).toBeNull();
        expect(decidePasswordStore({ platform: 'linux', argv: ['a', '--password-store=basic'], pin: 'kwallet5' })).toBeNull();
        expect(decidePasswordStore({ platform: 'linux', argv: ['a'], pin: null })).toBeNull();
    });
    it('a try argument beats the pin and must be a known value', () => {
        expect(decidePasswordStore({ platform: 'linux', argv: ['a', PW_TRY_ARG + 'kwallet'], pin: null })).toBe('kwallet');
        expect(decidePasswordStore({ platform: 'linux', argv: ['a', PW_TRY_ARG + 'x y'], pin: null })).toBeNull();
    });
    it('records the backend only after a good unwrap of a v11 key on a real keyring', () => {
        const ok = { platform: 'linux', storeStatus: 'ok', keyringState: 'unlocked', backend: 'kwallet6', wrappedPrefix: 'v11' };
        expect(backendToPin(ok)).toBe('kwallet6');
        expect(backendToPin({ ...ok, wrappedPrefix: 'v10' })).toBeNull();
        expect(backendToPin({ ...ok, backend: 'basic_text' })).toBeNull();
        expect(backendToPin({ ...ok, storeStatus: 'locked' })).toBeNull();
        expect(backendToPin({ ...ok, keyringState: 'denied' })).toBeNull();
    });
    it('searches the other backends once each, then stops', () => {
        const a = nextBackendToTry(locked)!;
        expect(a.next).toBe('kwallet5');
        expect(a.tried).toEqual(['kwallet6']);
        let argv = withTryArgs(['app'], a.next, a.tried);
        const seen = [a.next];
        for (let i = 0; i < 10; i++) {
            const n = nextBackendToTry({ ...locked, backend: seen[seen.length - 1].replace('-', '_'), argv });
            if (!n) break;
            seen.push(n.next);
            argv = withTryArgs(argv, n.next, n.tried);
        }
        expect(seen).toEqual(['kwallet5', 'kwallet', 'gnome-libsecret']);
        expect(new Set([...seen, 'kwallet6'])).toEqual(new Set(SEARCH_ORDER));
        expect(argv.filter(x => x.startsWith(PW_TRY_ARG))).toHaveLength(1);
        expect(argv.filter(x => x.startsWith(PW_TRIED_ARG))).toHaveLength(1);
    });
    it('does not search when it should not', () => {
        expect(nextBackendToTry({ ...locked, pin: 'kwallet6' })).toBeNull();
        expect(nextBackendToTry({ ...locked, wrappedPrefix: 'v10' })).toBeNull();
        expect(nextBackendToTry({ ...locked, wrappedPrefix: null })).toBeNull();
        expect(nextBackendToTry({ ...locked, keyringState: 'denied' })).toBeNull();
        expect(nextBackendToTry({ ...locked, storeStatus: 'ok' })).toBeNull();
        expect(nextBackendToTry({ ...locked, platform: 'darwin' })).toBeNull();
        expect(nextBackendToTry({ ...locked, argv: ['app', '--password-store=kwallet5'] })).toBeNull();
    });
    it('writes the pin atomically and only when it changed', () => {
        const files: Record<string, string> = {};
        const fs = {
            writeFileSync: (p: string, d: string) => { files[p] = d; },
            renameSync: (a: string, b: string) => { files[b] = files[a]; delete files[a]; },
            readFileSync: (p: string) => { if (!(p in files)) throw new Error('ENOENT'); return files[p]; },
        };
        expect(writePin('/d', 'basic_text', null, fs)).toBe(false);
        expect(writePin('/d', 'kwallet5', 'kwallet5', fs)).toBe(false);
        expect(writePin('/d', 'kwallet5', null, fs)).toBe(true);
        expect(readPin('/d', fs)).toBe('kwallet5');
    });
});
