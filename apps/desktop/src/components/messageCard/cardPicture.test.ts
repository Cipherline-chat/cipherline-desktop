/**
 * The card builder's picture, pure parts: shrinking a chosen file to the readers' limits (150 KB, 4096 px, webp/jpeg/png), the error for each way
 * it can fail, keeping it in a saved draft safely, and turning it into the encrypted `image` reference when the card is used.
 */
import { describe, expect, it, vi } from 'vitest';
import { LINK_EMBED_THUMB_MAX_BYTES, sanitizeEmbedImage } from '@cipherline/shared';
import { base64ToBytes, bytesToBase64, sniffImageMime, type EncodedThumb } from '../../utils/linkEmbeds/thumb';
import {
    CARD_PICTURE_MAX_INPUT_BYTES, CardPictureUploadError, PICTURE_COPY, cleanPicture, pictureAttachmentIds, pictureFits, pictureLabel, prepareCardPicture, withUploadedPicture,
    type DraftPicture, type PicturePrepDeps,
} from './cardPicture';
import { blankCard, cardFromDraft, contentFromDraft, type CardDraft } from './infoCardModel';
import { cleanDraft, isBlankDraft, parseSaved, serializeSaved } from '../server/community/messages/messagesModel';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const WEBP_HEAD = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0]);
/** A "WebP" of `n` bytes: the magic number then filler. */
const webp = (n: number): Uint8Array => { const b = new Uint8Array(n); b.set(WEBP_HEAD); return b; };
const file = (bytes: Uint8Array): Blob => new Blob([bytes as BlobPart]);

const enc = (n: number, w = 640, h = 360): EncodedThumb => ({ blob: new Blob([webp(n) as BlobPart]), mime: 'image/webp', width: w, height: h });
const deps = (reencode: PicturePrepDeps['reencode']): PicturePrepDeps => ({ reencode, sniff: sniffImageMime, toBase64: bytesToBase64 });

describe('prepareCardPicture', () => {
    it('shrinks a PNG / JPEG / WebP to a picture within the limits, and keeps its size for the label', async () => {
        for (const head of [PNG, JPEG, webp(64)]) {
            const reencode = vi.fn(async () => enc(80_000));
            const r = await prepareCardPicture(file(head), deps(reencode));
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(r.picture).toMatchObject({ mime: 'image/webp', width: 640, height: 360, bytes: 80_000 });
            expect(sniffImageMime(base64ToBytes(r.picture.b64))).toBe('image/webp');
            expect(pictureLabel(r.picture)).toBe('640 × 360 · 78 KB');
            expect(reencode).toHaveBeenCalledTimes(1);
        }
    });

    it('wrong type: a GIF, a renamed text file, and empty-looking bytes are refused before any decoding', async () => {
        const reencode = vi.fn(async () => enc(1000));
        for (const bytes of [GIF, new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), new Uint8Array([1, 2, 3, 4])]) {
            expect(await prepareCardPicture(file(bytes), deps(reencode))).toEqual({ ok: false, reason: 'type' });
        }
        expect(reencode).not.toHaveBeenCalled();
    });

    it('judges the real bytes, not the name: a PNG called .txt is fine', async () => {
        const f = new File([PNG as BlobPart], 'notes.txt', { type: 'text/plain' });
        expect((await prepareCardPicture(f, deps(async () => enc(1000)))).ok).toBe(true);
    });

    it('too big after compression: the shrinker cannot get under the cap (null), throws, or hands back something over it', async () => {
        expect(await prepareCardPicture(file(PNG), deps(async () => null))).toEqual({ ok: false, reason: 'too_big' });
        expect(await prepareCardPicture(file(PNG), deps(async () => { throw new Error('decode'); }))).toEqual({ ok: false, reason: 'too_big' });
        expect(await prepareCardPicture(file(PNG), deps(async () => enc(LINK_EMBED_THUMB_MAX_BYTES + 1)))).toEqual({ ok: false, reason: 'too_big' });
        expect(await prepareCardPicture(file(PNG), deps(async () => enc(1000, 4097, 100)))).toEqual({ ok: false, reason: 'too_big' });
    });

    it('a damaged file with the right magic number is "couldn\u2019t read", not "too big"', async () => {
        expect(await prepareCardPicture(file(PNG), deps(async () => 'undecodable'))).toEqual({ ok: false, reason: 'unreadable' });
    });

    it('exactly at the 150 KB cap is accepted', async () => {
        expect((await prepareCardPicture(file(PNG), deps(async () => enc(LINK_EMBED_THUMB_MAX_BYTES)))).ok).toBe(true);
    });

    it('a file too large to even decode is refused up front', async () => {
        const reencode = vi.fn(async () => enc(1000));
        const huge = { size: CARD_PICTURE_MAX_INPUT_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) } as unknown as Blob;
        expect(await prepareCardPicture(huge, deps(reencode))).toEqual({ ok: false, reason: 'too_big' });
        expect(reencode).not.toHaveBeenCalled();
    });

    it('unreadable: a file that cannot be read, or has no bytes', async () => {
        const broken = { size: 10, arrayBuffer: async () => { throw new Error('io'); } } as unknown as Blob;
        expect(await prepareCardPicture(broken, deps(async () => enc(1000)))).toEqual({ ok: false, reason: 'unreadable' });
        expect(await prepareCardPicture(file(new Uint8Array()), deps(async () => enc(1000)))).toEqual({ ok: false, reason: 'unreadable' });
    });

    it('every failure has a plain sentence', () => {
        for (const k of ['type', 'too_big', 'unreadable', 'upload'] as const) expect(PICTURE_COPY[k].length).toBeGreaterThan(20);
        expect(PICTURE_COPY.too_big).toContain('150 KB');
        expect(PICTURE_COPY.type).toMatch(/PNG, JPEG or WebP/);
    });
});

const picture = (over: Partial<DraftPicture> = {}): DraftPicture => ({ mime: 'image/webp', width: 640, height: 360, b64: bytesToBase64(webp(3000)), bytes: 3000, ...over });
const draftWith = (over: Partial<CardDraft> = {}): CardDraft => ({ ...blankCard(), title: 'Rules', body: 'Be kind.', ...over });
const REF = { attachment_id: '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a', file_key_b64: 'A'.repeat(43) + '=', file_nonce_b64: 'B'.repeat(16), byte_size: 3000 };

describe('withUploadedPicture: the picture becomes the encrypted reference in the card', () => {
    it('uploads the picture’s bytes and replaces `picture` with a valid `image` (the id and key go into the card, never the bytes)', async () => {
        const seen: Blob[] = [];
        const out = await withUploadedPicture(draftWith({ picture: picture() }), async b => { seen.push(b); return REF; });
        expect(seen).toHaveLength(1);
        expect(new Uint8Array(await seen[0].arrayBuffer())).toEqual(webp(3000));
        expect(out.picture).toBeUndefined();
        expect(out.image).toMatchObject({ mime: 'image/webp', width: 640, height: 360, attachment_id: REF.attachment_id, file_key_b64: REF.file_key_b64, file_nonce_b64: REF.file_nonce_b64, byte_size: 3000 });
        expect(sanitizeEmbedImage(out.image)).toBeTruthy();
        const content = contentFromDraft(out, 'id-1');
        expect(content.card.image?.attachment_id).toBe(REF.attachment_id);
        expect(JSON.stringify(content)).not.toContain(picture().b64);
    });

    it('a draft with no local picture is returned as it is (and one that already carries an image keeps it)', async () => {
        const up = vi.fn(async () => REF);
        const d = draftWith();
        expect(await withUploadedPicture(d, up)).toBe(d);
        const withImage = draftWith({ image: { mime: 'image/webp', width: 10, height: 10, ...REF } });
        expect(await withUploadedPicture(withImage, up)).toBe(withImage);
        expect(up).not.toHaveBeenCalled();
    });

    it('upload failed: throws CardPictureUploadError, so the card is never posted without its picture', async () => {
        await expect(withUploadedPicture(draftWith({ picture: picture() }), async () => { throw new Error('network'); })).rejects.toBeInstanceOf(CardPictureUploadError);
    });

    it('an upload answer the readers would refuse (no key) is a failed upload, not a broken card', async () => {
        await expect(withUploadedPicture(draftWith({ picture: picture() }), async () => ({ ...REF, file_key_b64: '' }))).rejects.toBeInstanceOf(CardPictureUploadError);
    });

    it('the raw picture bytes can never reach a card by accident: cardFromDraft ignores `picture`', () => {
        const card = cardFromDraft(draftWith({ picture: picture() }));
        expect(card.image).toBeUndefined();
        expect(JSON.stringify(card)).not.toContain(picture().b64);
    });

    it('lists the attachment a pin must save with the card', () => {
        expect(pictureAttachmentIds({ image: { mime: 'image/webp', width: 1, height: 1, ...REF } })).toEqual([REF.attachment_id]);
        expect(pictureAttachmentIds({})).toEqual([]);
        expect(pictureAttachmentIds({ image: { mime: 'image/webp', width: 1, height: 1, inline_b64: 'AAAAAAAAAAAAAAAAAAAAAAAA' } })).toEqual([]);
    });
});

describe('a picture in a saved draft', () => {
    it('survives save and reload', () => {
        const d = draftWith({ picture: picture() });
        const back = parseSaved(serializeSaved([{ id: 'a', name: 'Rules', draft: d, updated_at: 5 }]));
        expect(back[0].draft.picture).toEqual(picture());
    });

    it('the uploaded reference is NOT saved (an attachment may have expired by the time a draft is reopened)', () => {
        const d = draftWith({ image: { mime: 'image/webp', width: 10, height: 10, ...REF } });
        expect(cleanDraft(JSON.parse(JSON.stringify(d)))!.image).toBeUndefined();
    });

    it.each<[string, unknown]>([
        ['not an object', 'x'],
        ['bytes that are not the declared image', { ...picture(), mime: 'image/png' }],
        ['over the size cap', { ...picture(), b64: bytesToBase64(webp(LINK_EMBED_THUMB_MAX_BYTES + 5)), bytes: LINK_EMBED_THUMB_MAX_BYTES + 5 }],
        ['not base64', { ...picture(), b64: 'not base64 !!' }],
        ['a side over 4096', { ...picture(), width: 5000 }],
        ['a zero side', { ...picture(), height: 0 }],
        ['an unknown type', { ...picture(), mime: 'image/gif' }],
    ])('a stored picture that is %s is dropped, the rest of the draft stays', (_n, p) => {
        const d = cleanDraft({ ...draftWith(), picture: p })!;
        expect(d.picture).toBeUndefined();
        expect(d.title).toBe('Rules');
    });

    it('a draft with only a picture is not blank', () => {
        expect(isBlankDraft(blankCard())).toBe(true);
        expect(isBlankDraft({ ...blankCard(), picture: picture() })).toBe(false);
    });

    it('pictureFits and cleanPicture agree on the limits', () => {
        expect(pictureFits({ mime: 'image/png', width: 4096, height: 4096, bytes: LINK_EMBED_THUMB_MAX_BYTES })).toBe(true);
        expect(pictureFits({ mime: 'image/png', width: 4097, height: 1, bytes: 1 })).toBe(false);
        expect(cleanPicture(picture(), sniffImageMime, base64ToBytes)).toEqual(picture());
        expect(cleanPicture(null, sniffImageMime, base64ToBytes)).toBeNull();
    });
});
