import { describe, it, expect } from 'vitest';
import { INFO_CARD_LIMITS } from '@cipherline/shared';
import {
    addButton, blankCard, cardDraftProblems, cardFromDraft, contentFromDraft, fallbackText, normaliseLink, patchButton, planCard, accentOf, type CardDraft,
} from './infoCardModel';
import { cardPreviewText } from './cardPreviewText';

const MENU = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const good = (over: Partial<CardDraft> = {}): CardDraft => ({ ...blankCard(), title: 'Rules', body: 'Be kind.', ...over });

describe('normaliseLink', () => {
    it.each([
        ['example.com/rules', 'https://example.com/rules'],
        ['  https://example.com  ', 'https://example.com/'],
    ])('accepts %s', (raw, out) => expect(normaliseLink(raw)).toBe(out));
    it.each(['', '   ', 'http://example.com', 'javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ftp://x.com', 'https://user:pw@example.com', 'https://localhost', 'not a url', 'mailto:a@b.co'])('refuses %j', raw => {
        expect(normaliseLink(raw)).toBeNull();
    });
});

describe('cardDraftProblems', () => {
    it('is empty for a good card', () => expect(cardDraftProblems(good())).toEqual([]));
    it('needs a title', () => expect(cardDraftProblems(good({ title: '   ' }))[0]).toMatch(/title/));
    it('title limit: 100 ok, 101 refused', () => {
        expect(cardDraftProblems(good({ title: 'a'.repeat(INFO_CARD_LIMITS.title) }))).toEqual([]);
        expect(cardDraftProblems(good({ title: 'a'.repeat(INFO_CARD_LIMITS.title + 1) }))[0]).toMatch(/title/);
    });
    it('body limit: 2000 ok, 2001 refused', () => {
        expect(cardDraftProblems(good({ body: 'a'.repeat(INFO_CARD_LIMITS.body) }))).toEqual([]);
        expect(cardDraftProblems(good({ body: 'a'.repeat(INFO_CARD_LIMITS.body + 1) }))[0]).toMatch(/text/);
    });
    it('buttons: at most 5, each with a label and an https link', () => {
        let d = good();
        for (let i = 0; i < 7; i++) d = addButton(d, 'link');
        expect(d.buttons).toHaveLength(INFO_CARD_LIMITS.buttons);
        expect(cardDraftProblems(d).some(p => /Button 1 needs a label/.test(p))).toBe(true);
        d = { ...d, buttons: d.buttons.map(b => ({ ...b, label: 'Go', url: 'https://example.com' })) };
        expect(cardDraftProblems(d)).toEqual([]);
        d = patchButton(d, d.buttons[0].id, { url: 'http://example.com' });
        expect(cardDraftProblems(d)[0]).toMatch(/Button 1 needs a web link/);
        d = patchButton(d, d.buttons[0].id, { url: 'https://example.com', label: 'x'.repeat(INFO_CARD_LIMITS.buttonLabel + 1) });
        expect(cardDraftProblems(d)[0]).toMatch(/too long/);
    });
    it('a role-menu button needs a menu', () => {
        let d = addButton(good(), 'role_menu');
        d = patchButton(d, d.buttons[0].id, { label: 'Pick roles' });
        expect(cardDraftProblems(d)[0]).toMatch(/role menu/);
        d = patchButton(d, d.buttons[0].id, { menu_id: MENU });
        expect(cardDraftProblems(d)).toEqual([]);
    });
});

describe('content built from a draft', () => {
    it('is a card message with fallback text and a normalised link', () => {
        const c = contentFromDraft(good({ buttons: [{ id: 'b1', kind: 'link', label: 'Rules', url: 'example.com/r', menu_id: '' }] }), 'id-1');
        expect(c).toMatchObject({ client_msg_id: 'id-1', type: 'card', card: { title: 'Rules', body: 'Be kind.', buttons: [{ kind: 'link', url: 'https://example.com/r' }] } });
        expect(c.fallback_text).toBe('Rules\nBe kind.\nRules: https://example.com/r');
    });
    it('omits colour and buttons when unset, keeps a chosen colour', () => {
        expect(cardFromDraft(good())).toEqual({ title: 'Rules', body: 'Be kind.' });
        expect(cardFromDraft(good({ color: '#4f8cff' })).color).toBe('#4f8cff');
    });
    it('fallback text is capped', () => expect(fallbackText({ title: 't', body: 'x'.repeat(5000) }).length).toBe(INFO_CARD_LIMITS.fallback));
});

describe('planCard (a received card is untrusted)', () => {
    const ok = { title: 'Hi', body: 'There', buttons: [{ kind: 'link', label: 'Go', url: 'https://example.com' }, { kind: 'role_menu', label: 'Roles', menu_id: MENU }] };
    it('a valid card is drawn as a card', () => expect(planCard({ card: ok, fallback_text: 'Hi' })).toEqual({ kind: 'card', card: ok }));
    const bad: Array<[string, unknown]> = [
        ['no card', undefined],
        ['array card', []],
        ['empty title', { title: ' ', body: '' }],
        ['title too long', { title: 'a'.repeat(101), body: '' }],
        ['body not a string', { title: 'a', body: 5 }],
        ['body too long', { title: 'a', body: 'x'.repeat(2001) }],
        ['bad colour', { title: 'a', body: '', color: 'red' }],
        ['css injection colour', { title: 'a', body: '', color: '#fff;background:url(x)' }],
        ['bad image id', { title: 'a', body: '', image_attachment_id: 'nope' }],
        ['six buttons', { title: 'a', body: '', buttons: Array.from({ length: 6 }, () => ({ kind: 'link', label: 'x', url: 'https://example.com' })) }],
        ['javascript link', { title: 'a', body: '', buttons: [{ kind: 'link', label: 'x', url: 'javascript:alert(1)' }] }],
        ['http link', { title: 'a', body: '', buttons: [{ kind: 'link', label: 'x', url: 'http://example.com' }] }],
        ['link with credentials', { title: 'a', body: '', buttons: [{ kind: 'link', label: 'x', url: 'https://u:p@example.com' }] }],
        ['link too long', { title: 'a', body: '', buttons: [{ kind: 'link', label: 'x', url: `https://example.com/${'a'.repeat(2100)}` }] }],
        ['button without label', { title: 'a', body: '', buttons: [{ kind: 'link', label: '', url: 'https://example.com' }] }],
        ['unknown button kind', { title: 'a', body: '', buttons: [{ kind: 'script', label: 'x' }] }],
        ['role menu with bad id', { title: 'a', body: '', buttons: [{ kind: 'role_menu', label: 'x', menu_id: 'abc' }] }],
        ['non-object button', { title: 'a', body: '', buttons: [null] }],
    ];
    it.each(bad)('degrades to the fallback text: %s', (_n, card) => {
        expect(planCard({ card, fallback_text: 'the plain words' })).toEqual({ kind: 'fallback', text: 'the plain words' });
    });
    it('a refused card with no fallback says so, never the raw object', () => {
        expect(planCard({ card: [] })).toEqual({ kind: 'fallback', text: 'A card that could not be shown.' });
        expect(planCard(null)).toEqual({ kind: 'fallback', text: 'A card that could not be shown.' });
    });
    it('an over-long fallback is refused as a card and clipped as text', () => {
        const p = planCard({ card: ok, fallback_text: 'y'.repeat(3000) });
        expect(p.kind).toBe('fallback');
        if (p.kind === 'fallback') expect(p.text.length).toBe(INFO_CARD_LIMITS.fallback);
    });
    it('only a validated #rrggbb becomes an accent', () => {
        expect(accentOf({ title: 'a', body: '', color: '#a1B2c3' })).toBe('#a1B2c3');
        expect(accentOf({ title: 'a', body: '', color: 'red' })).toBeUndefined();
    });
});

describe('cardPreviewText', () => {
    it('title and text for a card, collapsed and clipped', () => {
        expect(cardPreviewText({ card: { title: 'Rules', body: 'Be\n\nkind' }, fallback_text: 'x' })).toBe('Rules: Be kind');
        expect(cardPreviewText({ card: { title: 'Only title', body: '' }, fallback_text: 'x' })).toBe('Only title');
        expect(cardPreviewText({ card: { title: 'T', body: 'b'.repeat(500) }, fallback_text: 'x' }, 20).length).toBe(20);
    });
    it('the fallback text for a card that fails validation', () => {
        expect(cardPreviewText({ card: { title: '', body: '' }, fallback_text: 'plain words' })).toBe('plain words');
        expect(cardPreviewText(undefined)).toBe('A card that could not be shown.');
    });
});

// ── The card picture (an encrypted attachment, same shape as a link embed's thumbnail) ──────────────

const IMG_ID = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const KEY = 'A'.repeat(43) + '=';
const NONCE = 'B'.repeat(16);
const attachmentImage = (over: Record<string, unknown> = {}) => ({
    mime: 'image/webp', width: 640, height: 360, attachment_id: IMG_ID, file_key_b64: KEY, file_nonce_b64: NONCE, byte_size: 48_000, ...over,
});

describe('card image validation (a received picture reference is untrusted)', () => {
    const withImage = (image: unknown) => ({ card: { title: 'Hi', body: '', image }, fallback_text: 'Hi' });

    it('a well-formed attachment picture is accepted and the card stays a card', () => {
        expect(planCard(withImage(attachmentImage())).kind).toBe('card');
    });
    it('a tiny inline picture is accepted too (the same rule as a link embed thumbnail)', () => {
        const inline = Buffer.from(new Uint8Array(64).fill(7)).toString('base64');
        expect(planCard(withImage({ mime: 'image/png', width: 8, height: 8, inline_b64: inline })).kind).toBe('card');
    });
    const bad: Array<[string, unknown]> = [
        ['not an object', 'a.png'],
        ['no key', attachmentImage({ file_key_b64: undefined })],
        ['short key', attachmentImage({ file_key_b64: 'AAAA' })],
        ['bad nonce', attachmentImage({ file_nonce_b64: 'nope' })],
        ['bad attachment id', attachmentImage({ attachment_id: 'nope' })],
        ['a type we do not draw (svg)', attachmentImage({ mime: 'image/svg+xml' })],
        ['a type we do not draw (gif)', attachmentImage({ mime: 'image/gif' })],
        ['over the 150 KB size cap', attachmentImage({ byte_size: 150 * 1024 + 1 })],
        ['no size', attachmentImage({ byte_size: undefined })],
        ['wider than the 4096 px cap', attachmentImage({ width: 4097 })],
        ['zero height', attachmentImage({ height: 0 })],
        ['inline AND attachment at once', attachmentImage({ inline_b64: Buffer.from(new Uint8Array(64)).toString('base64') })],
    ];
    it.each(bad)('degrades the whole card to its fallback text: %s', (_n, image) => {
        expect(planCard(withImage(image))).toEqual({ kind: 'fallback', text: 'Hi' });
    });
    it('the legacy bare image_attachment_id is still validated but carries no key, so nothing is drawn from it', () => {
        expect(planCard({ card: { title: 'a', body: '', image_attachment_id: IMG_ID }, fallback_text: 'x' }).kind).toBe('card');
        expect(planCard({ card: { title: 'a', body: '', image_attachment_id: 'nope' }, fallback_text: 'x' }).kind).toBe('fallback');
    });
});

describe('the builder keeps the picture (preview and post)', () => {
    it('cardFromDraft and contentFromDraft carry the picture; a draft with only a picture is not blank', () => {
        const d = good({ image: attachmentImage() as never });
        expect(cardFromDraft(d).image).toEqual(attachmentImage());
        expect(contentFromDraft(d, 'id').card.image).toEqual(attachmentImage());
        expect(cardDraftProblems(d)).toEqual([]);
        expect(cardFromDraft(good()).image).toBeUndefined();
    });
    it('a draft whose picture is invalid is refused with a plain sentence, not posted', () => {
        const d = good({ image: attachmentImage({ byte_size: 999_999 }) as never });
        expect(cardDraftProblems(d).join(' ')).toMatch(/not valid/);
    });
});
