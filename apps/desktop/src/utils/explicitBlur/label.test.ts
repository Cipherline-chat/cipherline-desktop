import { describe, expect, it } from 'vitest';
import { EXPLICIT_LABELS, explicitLabelOf, isExplicitLabel, klipyGifProblem, parseKlipyGifRef, stickerPayloadProblem, type ClientContent } from '@cipherline/shared';

/**
 * The label a sender puts inside the end-to-end encrypted content (packages/shared/explicit-label.ts). The server never parses content, so the
 * contract is: an optional, additive `explicit` on `attachment`, a sticker `text` message and `klipy_gif`; unknown values read as "no label";
 * every existing validator still accepts the same payloads, with or without it.
 */
const KLIPY = { type: 'klipy_gif' as const, slug: 'happy-cat', media: { url: 'https://static.klipy.com/ii/abc/def/x.gif', width: 200, height: 150, mime: 'image/gif' } };

describe('explicitLabelOf', () => {
    it('reads the two labels from any content object', () => {
        expect(EXPLICIT_LABELS).toEqual(['explicit', 'suggestive']);
        expect(explicitLabelOf({ type: 'attachment', explicit: 'explicit' })).toBe('explicit');
        expect(explicitLabelOf({ type: 'klipy_gif', explicit: 'suggestive' })).toBe('suggestive');
        expect(explicitLabelOf({ type: 'text', text: '[Sticker: wave]', explicit: 'explicit' })).toBe('explicit');
    });
    it('absent, unknown or malformed values and non-objects all read as no label (a newer sender\'s label is never guessed at)', () => {
        for (const v of [{}, { explicit: 'clean' }, { explicit: 'EXPLICIT' }, { explicit: true }, { explicit: 1 }, { explicit: null }, { explicit: ['explicit'] }, null, undefined, 'explicit', 5, ['explicit']]) {
            expect(explicitLabelOf(v)).toBeNull();
        }
        expect(isExplicitLabel('suggestive')).toBe(true);
        expect(isExplicitLabel('nope')).toBe(false);
    });
});

describe('round trip through the E2EE envelope (JSON), per content variant', () => {
    const roundTrip = <T>(c: T): T => JSON.parse(JSON.stringify(c)) as T;

    it('attachment', () => {
        const c: ClientContent = { type: 'attachment', attachment_id: 'a', filename: 'x.png', byte_size: 1, mime: 'image/png', file_key_b64: 'k', file_nonce_b64: 'n', enc_alg: 'aes256gcm', chunk_size: 0, explicit: 'explicit' };
        expect(explicitLabelOf(roundTrip(c))).toBe('explicit');
        const { explicit: _drop, ...clean } = c as typeof c & { explicit?: string };
        void _drop;
        expect(explicitLabelOf(roundTrip(clean))).toBeNull();
    });

    it('sticker message (a text message with a sticker; the label describes the sticker)', () => {
        const sticker = { source: 'personal' as const, id: 'p_' + '0'.repeat(32), name: 'wave', mime: 'image/png' };
        const c: ClientContent = { type: 'text', text: '[Sticker: wave]', sticker, explicit: 'suggestive' };
        const back = roundTrip(c) as { sticker?: unknown; explicit?: string };
        expect(explicitLabelOf(back)).toBe('suggestive');
        // the sticker payload's own validator never sees (or rejects) the top-level label
        expect(stickerPayloadProblem({ source: 'server', id: '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a', name: 'wave', server_id: '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6b' })).toBeNull();
    });

    it('KLIPY GIF: the reference validator accepts it with or without the label, and the copy it makes is unchanged', () => {
        const withLabel = { ...KLIPY, explicit: 'explicit' as const };
        expect(klipyGifProblem(withLabel)).toBeNull();
        expect(klipyGifProblem(KLIPY)).toBeNull();
        expect(parseKlipyGifRef(withLabel)).toEqual(parseKlipyGifRef(KLIPY));
        expect(explicitLabelOf(roundTrip(withLabel))).toBe('explicit');
    });
});
