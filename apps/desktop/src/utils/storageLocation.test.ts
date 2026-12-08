import { describe, it, expect } from 'vitest';
import { preflightWarnings, preflightProblemText, warningText, kindLabel, formatBytes, type StoragePreflight, type StoragePreflightProblem } from './storageLocation';

const base: StoragePreflight = {
    token: 't', picked: '/mnt/x', target: '/mnt/x/Cipherline', toDefault: false, problem: null,
    kind: 'local', fsType: 'ext4', writeMBps: 300, slow: false, neededBytes: 1e9, freeBytes: 1e11, keyProtection: 'os_keystore',
};

describe('preflightWarnings', () => {
    it('a fast local drive needs no warning', () => expect(preflightWarnings(base)).toEqual([]));
    it('a network share always warns (slow is folded into it)', () => {
        expect(preflightWarnings({ ...base, kind: 'network', slow: true })).toEqual(['network']);
    });
    it('a slow local drive warns as slow', () => expect(preflightWarnings({ ...base, slow: true })).toEqual(['slow']));
    it('removable and unknown drives warn about disconnects', () => {
        expect(preflightWarnings({ ...base, kind: 'removable' })).toEqual(['removable']);
        expect(preflightWarnings({ ...base, kind: 'unknown' })).toEqual(['unknown-kind']);
    });
    it('a weak keystore warns on any move away from the default', () => {
        expect(preflightWarnings({ ...base, keyProtection: 'obfuscated' })).toEqual(['weak-key']);
    });
    it('moving back to the default never warns', () => {
        expect(preflightWarnings({ ...base, toDefault: true, kind: 'network', slow: true })).toEqual([]);
    });
});

describe('texts', () => {
    it('every problem has words; no-space names the numbers', () => {
        const all: StoragePreflightProblem[] = ['not-absolute', 'same-as-current', 'inside-current', 'contains-current', 'inside-bootstrap', 'not-empty', 'not-writable', 'no-space', 'weak-key-network', 'already-default'];
        for (const p of all) expect(preflightProblemText(p).length).toBeGreaterThan(10);
        expect(preflightProblemText('no-space', { neededBytes: 2 * 1024 ** 3, freeBytes: 1024 ** 3 })).toContain('2.0 GB');
    });
    it('the network warning says the type and the measured speed', () => {
        const t = warningText('network', { ...base, kind: 'network', fsType: 'cifs', writeMBps: 7.4 });
        expect(t.body).toContain('cifs');
        expect(t.body).toContain('7 MB/s');
    });
    it('kindLabel / formatBytes', () => {
        expect(kindLabel('network', 'nfs4')).toBe('Network (nfs4)');
        expect(kindLabel('network', 'network share')).toBe('Network share');
        expect(kindLabel('local', 'ext4')).toBe('This computer');
        expect(formatBytes(null)).toBe('—');
        expect(formatBytes(1024 * 1024 * 5)).toBe('5.0 MB');
    });
});
