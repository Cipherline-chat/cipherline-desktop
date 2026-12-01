import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    RefusedKeyLedger,
    REFUSED_KEY_TTL_MS,
    REFUSED_KEY_MAX_CHANNELS,
    isKeyRefusalError,
    decideStandDownCheck,
} from './channelKeyDistribution';
import { runChannelKeyPull, type ChannelKeyPullDeps, type PulledDecrypt } from './channelKeyPull';
import { HeldBackEnvelopes } from './channelKeyEnvelopes';

/**
 * 2026-11-29 (prod): the owner's PC re-linked with its old own-device ledger,
 * so his laptop was 'pending' there and the PC REFUSED the #37 key the laptop
 * delivered. Its stand-down check then saw "not held" and minted #38, a key only
 * it held, and nobody could read the announcements posted under it. A device
 * that refused an epoch's key must never mint a replacement for it.
 */
describe('RefusedKeyLedger', () => {
    it('remembers refusals per (channel, epoch)', () => {
        const l = new RefusedKeyLedger(() => 0);
        l.note('c1', 37);
        expect(l.refused('c1', 37)).toBe(true);
        expect(l.refused('c1', 36)).toBe(false);
        expect(l.refused('c2', 37)).toBe(false);
        expect(l.refusedAny('c1')).toBe(true);
        expect(l.refusedAny('c2')).toBe(false);
    });

    it('forgets after the TTL', () => {
        let t = 0;
        const l = new RefusedKeyLedger(() => t);
        l.note('c1', 37);
        t = REFUSED_KEY_TTL_MS - 1;
        expect(l.refused('c1', 37)).toBe(true);
        t = REFUSED_KEY_TTL_MS;
        expect(l.refused('c1', 37)).toBe(false);
        expect(l.refusedAny('c1')).toBe(false);
    });

    it('is bounded: the least recently noted channel goes first', () => {
        const l = new RefusedKeyLedger(() => 0);
        for (let i = 0; i <= REFUSED_KEY_MAX_CHANNELS; i++) l.note(`c${i}`, 1);
        expect(l.refusedAny('c0')).toBe(false);
        expect(l.refusedAny(`c${REFUSED_KEY_MAX_CHANNELS}`)).toBe(true);
    });

    it('ignores junk and clears', () => {
        const l = new RefusedKeyLedger(() => 0);
        l.note('', 1); l.note('c', 0); l.note('c', 1.5);
        expect(l.refusedAny('c')).toBe(false);
        l.note('c', 2); l.clear();
        expect(l.refusedAny('c')).toBe(false);
    });
});

describe('isKeyRefusalError', () => {
    it('matches the two refusal codes and nothing else', () => {
        expect(isKeyRefusalError(new Error('[E2EE:KEY_DISTRIBUTOR_REJECTED] epoch key rejected: distributor identity not attributable (unrecognized_verified)'))).toBe(true);
        expect(isKeyRefusalError(new Error('[E2EE:KEY_DISTRIBUTOR_NOT_AUTHORIZED] epoch key rejected'))).toBe(true);
        for (const m of ['[E2EE:REPLAY] envelope already opened', '[E2EE:KEY_ENVELOPE_MISMATCH] x', 'network error']) {
            expect(isKeyRefusalError(new Error(m))).toBe(false);
        }
        expect(isKeyRefusalError(null)).toBe(false);
    });
});

describe('decideStandDownCheck with a refused key', () => {
    it('refused here -> never ask, never rotate, at either check', () => {
        expect(decideStandDownCheck({ held: 36, expectedEpoch: 37, final: false, refusedHere: true })).toBe('refused_here');
        expect(decideStandDownCheck({ held: 36, expectedEpoch: 37, final: true, refusedHere: true })).toBe('refused_here');
    });
    it('control: the same state without the refusal still asks, then rotates', () => {
        expect(decideStandDownCheck({ held: 36, expectedEpoch: 37, final: false })).toBe('ask_and_wait');
        expect(decideStandDownCheck({ held: 36, expectedEpoch: 37, final: true })).toBe('rotate');
    });
    it('holding the key wins over a stale refusal (the user confirmed the device since)', () => {
        expect(decideStandDownCheck({ held: 37, expectedEpoch: 37, final: true, refusedHere: true })).toBe('done');
    });
});

describe('runChannelKeyPull reports a refused key', () => {
    const CH = 'c0000000-0000-4000-8000-000000000037';
    const KEY = Buffer.alloc(32, 7).toString('base64');
    function pullWith(verdict: string) {
        const env = { envelope_id: 'e1', channel_id: CH, epoch: 37, ciphertext_b64: 'ct', sender_user_id: 'me' };
        const onKeyRefused = vi.fn();
        const setChannelKey = vi.fn(async () => 'stored');
        const http = {
            get: vi.fn(async (url: string) => (url.includes('/channel-keys/pending') ? { data: [env] } : { data: { epoch: 37 } })),
            post: vi.fn(async () => ({ data: {} })),
        };
        const deps = {
            token: 't', deviceId: 'pc', userId: 'me', http,
            heldBack: new HeldBackEnvelopes<PulledDecrypt>(),
            decryptMessage: async () => ({
                contentJson: JSON.stringify({ type: 'channel_key', channel_id: CH, epoch: 37, key_b64: KEY, rotates_at: '2026-12-06T00:00:00Z' }),
                senderUserId: 'me', senderPub: 'laptop-pub', senderDeviceId: 'laptop',
            }),
            setChannelKey,
            listChannelEpochs: async () => [36],
            ensureUserKnown: async () => undefined,
            refreshOwnDevicesIfUnknown: async () => undefined,
            pinAndDetect: () => verdict,
            channelOf: () => ({ latest_epoch: 37, view_scope: 'all' as const }),
            rosterFacts: () => null,
            viewerFacts: () => null,
            distributorRefreshCount: new Map(), refreshHeldAt: new Map(), heldConflicts: new Map(), envelopeFailureCount: new Map(),
            arbitrationRound: () => async () => ({ fingerprint: null, consulted: true }),
            arbitrationRetryInMs: () => 0,
            followups: { isRefreshing: () => false, refreshedSince: () => false, request: () => {}, repullAfter: () => {} },
            recordDelivery: () => undefined,
            coolOff: () => {}, clearCoolOff: () => {}, onKeyStored: () => {}, onKeyDuplicate: () => {},
            onKeyRefused,
            maybeFileKeyRequest: () => undefined,
            afterAck: () => {}, afterInstall: () => {},
            log: { log: () => {}, warn: (...a: unknown[]) => { if (process.env.DBG) console.error('WARN', ...a); } },
        } as unknown as ChannelKeyPullDeps;
        return { deps, onKeyRefused, setChannelKey };
    }

    it('an unconfirmed own device\'s key (the 2026-11-29 case) is refused AND reported', async () => {
        const { deps, onKeyRefused, setChannelKey } = pullWith('unrecognized_verified');
        await runChannelKeyPull(deps, 's1');
        expect(setChannelKey).not.toHaveBeenCalled();
        expect(onKeyRefused).toHaveBeenCalledWith(CH, 37);
    });

    it('control: an accepted distributor installs and reports nothing', async () => {
        const { deps, onKeyRefused, setChannelKey } = pullWith('ok');
        await runChannelKeyPull(deps, 's1');
        expect(setChannelKey).toHaveBeenCalled();
        expect(onKeyRefused).not.toHaveBeenCalled();
    });
});

describe('wiring: Dashboard never mints over a refused key', () => {
    const dash = readFileSync(join(__dirname, '../components/Dashboard.tsx'), 'utf8');

    it('the pull feeds the ledger', () => {
        expect(dash).toContain('const [refusedKeys] = useState(() => new RefusedKeyLedger());');
        expect(dash).toContain('onKeyRefused: (cid, epoch) => refusedKeys.note(cid, epoch),');
        expect(dash).toMatch(/refusedKeys\.clear\(\); \}, \[userId,/);
    });

    it('the stand-down check passes the refusal and returns before asking or rotating', () => {
        const fn = dash.slice(dash.indexOf('const rotateCallsChannelKey = useCallback('));
        const body = fn.slice(0, fn.indexOf('const target = computeRotationEpoch('));
        expect(body).toContain('refusedHere: refusedKeys.refused(channelId, serverLatest)');
        const refused = body.indexOf("if (next === 'refused_here') {");
        const ask = body.indexOf("if (next === 'ask_and_wait') {");
        const rotate = body.indexOf('rotationOpsRef.current.schedule(serverId, channelId, reason);');
        expect(refused).toBeGreaterThan(-1);
        expect(refused).toBeLessThan(ask);
        expect(refused).toBeLessThan(rotate);
    });

    it('the recovery mint is skipped for a channel whose keys this device refused, before anything is read or minted', () => {
        const fn = dash.slice(dash.indexOf('const attemptFallbackRotation = useCallback'));
        const gate = fn.indexOf('if (refusedKeys.refusedAny(channelId)) {');
        const read = fn.indexOf('/recipient-devices`');
        const mint = fn.indexOf('rotateChannelKey(channelId, serverLatest + 1)');
        expect(gate).toBeGreaterThan(-1);
        expect(gate).toBeLessThan(read);
        expect(gate).toBeLessThan(mint);
    });
});
