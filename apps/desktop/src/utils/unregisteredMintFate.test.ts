import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideUnregisteredMintFate, isExplicitEpochRefusal } from './channelKeyDistribution';

const http = (status: number) => ({ response: { status } });
const base = { localEpoch: 7, localFingerprintB64: 'fpA' };

describe('decideUnregisteredMintFate', () => {
    it('success keeps', () => {
        expect(decideUnregisteredMintFate({ ...base, error: null, serverLatest: null })).toBe('keep');
    });
    it.each([400, 403, 409, 429])('explicit %i refusal discards even if the server shows our epoch', (st) => {
        expect(decideUnregisteredMintFate({ ...base, error: http(st), serverLatest: { epoch: 7, fingerprint_b64: 'fpA' } })).toBe('discard');
    });
    it('timeout + server shows our epoch and fingerprint keeps', () => {
        expect(decideUnregisteredMintFate({ ...base, error: new Error('timeout'), serverLatest: { epoch: 7, fingerprint_b64: 'fpA' } })).toBe('keep');
    });
    it('5xx + server shows our epoch and fingerprint keeps', () => {
        expect(decideUnregisteredMintFate({ ...base, error: http(503), serverLatest: { epoch: 7, fingerprint_b64: 'fpA' } })).toBe('keep');
    });
    it('timeout + server shows another fingerprint at our epoch discards', () => {
        expect(decideUnregisteredMintFate({ ...base, error: new Error('timeout'), serverLatest: { epoch: 7, fingerprint_b64: 'other' } })).toBe('discard');
    });
    it('timeout + server shows a different epoch discards', () => {
        expect(decideUnregisteredMintFate({ ...base, error: new Error('timeout'), serverLatest: { epoch: 6, fingerprint_b64: 'fpA' } })).toBe('discard');
    });
    it('timeout + server shows none / unreadable discards', () => {
        expect(decideUnregisteredMintFate({ ...base, error: new Error('timeout'), serverLatest: { epoch: 0, fingerprint_b64: null } })).toBe('discard');
        expect(decideUnregisteredMintFate({ ...base, error: new Error('timeout'), serverLatest: null })).toBe('discard');
    });
    it('isExplicitEpochRefusal only for 4xx', () => {
        expect(isExplicitEpochRefusal(http(409))).toBe(true);
        expect(isExplicitEpochRefusal(http(500))).toBe(false);
        expect(isExplicitEpochRefusal(new Error('x'))).toBe(false);
        expect(isExplicitEpochRefusal(null)).toBe(false);
    });
});

describe('source wiring', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(resolve(here, '../components/Dashboard.tsx'), 'utf8');
    it('recovery path discards the local epoch when registration fails', () => {
        const start = src.indexOf("rotation_reason: 'recovery'");
        const end = src.indexOf('resolveEpochClaim({', start);
        const seg = src.slice(start, end);
        expect(seg).toContain('catch (postErr)');
        expect(seg).toContain('decideUnregisteredMintFate');
        expect(seg).toContain('discardChannelKeyIfFingerprint');
        expect(seg).toContain('discardChannelKey(channelId, epoch)');
        expect(seg).toMatch(/fate === 'discard'[\s\S]*return;/);
    });
    it('bootstrap mint discards on an explicit refusal', () => {
        const start = src.indexOf("rotation_reason: 'create'");
        const seg = src.slice(start, start + 3000);
        expect(seg).toContain('decideUnregisteredMintFate');
        expect(seg).toContain('discardChannelKey');
    });
});
