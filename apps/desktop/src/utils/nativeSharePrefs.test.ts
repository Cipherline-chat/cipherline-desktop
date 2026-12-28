import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, string>();
vi.mock('./secureLocalStore', () => ({
    default: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
    },
}));

import { getNativeShareEnabled, setNativeShareEnabled, getNativeShareRestoreToken, setNativeShareRestoreToken, nativeRestoreTokenFor, getNextNativeShareEnabled, setNextNativeShareEnabled, setNextNativeShareDefault, primeNextNativeShareDefault, forgetNextNativeShareAnswer, hasNextNativeShareChoice } from './nativeSharePrefs';

describe('hardware screen share preference: on unless switched off', () => {
    beforeEach(() => store.clear());
    it('never touched (no stored value) = ON', () => {
        expect(getNativeShareEnabled()).toBe(true);
    });
    it('switched off by the user = OFF, and stays off', () => {
        setNativeShareEnabled(false);
        expect(store.get('cipherline_native_share_hw')).toBe('0');
        expect(getNativeShareEnabled()).toBe(false);
    });
    it('switched back on = ON', () => {
        setNativeShareEnabled(false);
        setNativeShareEnabled(true);
        expect(getNativeShareEnabled()).toBe(true);
    });
    it('an older build\'s explicit "1" is still ON', () => {
        store.set('cipherline_native_share_hw', '1');
        expect(getNativeShareEnabled()).toBe(true);
    });
    it('switching off forgets the remembered capture grant', () => {
        setNativeShareRestoreToken('abc123');
        expect(getNativeShareRestoreToken()).toBe('abc123');
        setNativeShareEnabled(false);
        expect(getNativeShareRestoreToken()).toBeNull();
    });
});

describe('nativeRestoreTokenFor: a new share always shows the chooser', () => {
    it('an internal restart of the same live share keeps the remembered grant', () => {
        expect(nativeRestoreTokenFor(true, 'tok_1')).toBe('tok_1');
        expect(nativeRestoreTokenFor(true, null)).toBeNull();
    });
    it('NEGATIVE: a new share or a change of source never offers the stored token', () => {
        expect(nativeRestoreTokenFor(false, 'tok_1')).toBeNull();
    });
});

describe('Cipherline Next hardware screen share: OFF unless switched on', () => {
    beforeEach(() => store.clear());
    it('never touched = OFF; only an explicit on turns it on; independent of the Linux switch', () => {
        expect(getNextNativeShareEnabled()).toBe(false);
        setNativeShareEnabled(true);
        expect(getNextNativeShareEnabled()).toBe(false);
        setNextNativeShareEnabled(true);
        expect(store.get('cipherline_native_share_next')).toBe('1');
        expect(getNextNativeShareEnabled()).toBe(true);
        setNextNativeShareEnabled(false);
        expect(getNextNativeShareEnabled()).toBe(false);
        store.set('cipherline_native_share_next', 'yes');
        expect(getNextNativeShareEnabled()).toBe(false);
    });
});

describe('Next hardware share default: on only where direct NVENC opens, the person\'s choice always wins', () => {
    beforeEach(() => { store.clear(); setNextNativeShareDefault(false); });
    it('untouched and no NVENC answer = OFF (AMD / Intel keep the browser encoder)', () => {
        expect(getNextNativeShareEnabled()).toBe(false);
        expect(hasNextNativeShareChoice()).toBe(false);
    });
    it('untouched on an NVIDIA GPU where NVENC opens = ON', async () => {
        await primeNextNativeShareDefault({ probe: async () => ({ nvDirect: true }) });
        expect(getNextNativeShareEnabled()).toBe(true);
    });
    it('after a hardware share failed the host is asked again: no by default, but a choice made in Settings still wins', async () => {
        const probe = vi.fn(async () => ({ nvDirect: false }));
        setNextNativeShareDefault(true);
        await primeNextNativeShareDefault({ probe });
        expect(probe).not.toHaveBeenCalled();   // answered already in this app run (the test above)
        expect(getNextNativeShareEnabled()).toBe(true);
        forgetNextNativeShareAnswer();
        await primeNextNativeShareDefault({ probe });
        expect(probe).toHaveBeenCalledTimes(1);
        expect(getNextNativeShareEnabled()).toBe(false);
        setNextNativeShareEnabled(true);
        expect(getNextNativeShareEnabled()).toBe(true);
    });
    it('NEGATIVE: an explicit OFF stays off even when NVENC opens', () => {
        setNextNativeShareDefault(true);
        setNextNativeShareEnabled(false);
        expect(getNextNativeShareEnabled()).toBe(false);
        expect(hasNextNativeShareChoice()).toBe(true);
    });
    it('an explicit ON stays on without NVENC', () => {
        setNextNativeShareEnabled(true);
        expect(getNextNativeShareEnabled()).toBe(true);
    });
});
