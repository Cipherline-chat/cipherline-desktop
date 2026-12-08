import { describe, it, expect } from 'vitest';
import { isUrlOnlyEchoEmbed, stripImportUrlEcho } from './urlEcho';
import { importedMessageText } from './history/convert';
import { isBareMediaLinkMessage } from '../formatting/bareMediaLink';
import type { ImportMessage } from './types';

const TENOR = 'https://tenor.com/view/hmusicruof4-rowley-diary-of-a-wimpy-kid-gif-26773802';
const ctx = { roles: {}, channels: {}, emojiIds: {} };
const msg = (o: Partial<ImportMessage> = {}): ImportMessage => ({
    id: '900000000000000100', ts: '2023-12-10T18:55:00.000Z', edited: false,
    author: { id: '900000000000000001', name: 'AimlessBot', username: 'theaimlessbot', kind: 'user', avatarRef: null },
    content: '', mentionNames: {}, replyTo: null, files: [], embeds: [], stickers: [], poll: null, pinned: false, ...o,
});
const urlOnly = (url: string) => ({ title: null, description: null, url, fields: [], author: null, footer: null });

describe('a Discord gifv preview (URL only) no longer becomes a quote of its own link', () => {
    it('the owner\'s case: a Tenor link imports as just the link, which reads as a bare GIF link', () => {
        const t = importedMessageText(msg({ content: TENOR, embeds: [urlOnly(TENOR)] }), ctx, [], false);
        expect(t).toBe(TENOR);
        expect(isBareMediaLinkMessage(t)).toBe(true);
    });
    it('the same page written differently (www, trailing slash) still counts as the same link', () => {
        expect(isUrlOnlyEchoEmbed(urlOnly('https://www.tenor.com/view/x-gif-1/'), 'https://tenor.com/view/x-gif-1')).toBe(true);
    });
    it('kept: a URL-only preview whose link is NOT in the words (a bot embed)', () => {
        const t = importedMessageText(msg({ content: 'look', embeds: [urlOnly(TENOR)] }), ctx, [], false);
        expect(t).toBe(`look\n> ${TENOR}`);
    });
    it('kept: a preview with a title or description, even for a link in the words', () => {
        expect(isUrlOnlyEchoEmbed({ ...urlOnly(TENOR), title: 'Rowley' }, TENOR)).toBe(false);
        expect(isUrlOnlyEchoEmbed({ ...urlOnly(TENOR), description: 'gif' }, TENOR)).toBe(false);
        expect(isUrlOnlyEchoEmbed({ ...urlOnly(TENOR), fields: [{ name: 'a', value: 'b' }] }, TENOR)).toBe(false);
    });
    it('a forward: the link in the forwarded words counts', () => {
        const t = importedMessageText(msg({ forwarded: { content: TENOR, ts: null }, embeds: [urlOnly(TENOR)] } as Partial<ImportMessage>), ctx, [], false);
        expect(t).not.toContain(`> ${TENOR}\n`);
        expect(t.endsWith(`> ${TENOR}`)).toBe(true); // the forwarded words themselves, quoted once
        expect(t.split(TENOR).length - 1).toBe(1);
    });
});

describe('rows imported before the fix: the echo quote is dropped at display time', () => {
    it('the owner\'s row: link, then the same link quoted -> just the link (now a bare GIF link)', () => {
        const out = stripImportUrlEcho(`${TENOR}\n> ${TENOR}`);
        expect(out).toBe(TENOR);
        expect(isBareMediaLinkMessage(out)).toBe(true);
    });
    it('two GIF links, both echoed in one quote run', () => {
        const b = 'https://tenor.com/view/other-gif-1';
        expect(stripImportUrlEcho(`${TENOR} ${b}\n> ${TENOR}\n> ${b}`)).toBe(`${TENOR} ${b}`);
    });
    it('kept: a real preview quote (title line) in the same run', () => {
        const text = `${TENOR}\n> **[Rowley](${TENOR})**\n> ${TENOR}`;
        expect(stripImportUrlEcho(text)).toBe(text);
    });
    it('kept: a quoted URL that is not in the words', () => {
        const text = `look\n> ${TENOR}`;
        expect(stripImportUrlEcho(text)).toBe(text);
    });
    it('kept: a quote of other words, and the lines after the echo', () => {
        expect(stripImportUrlEcho(`${TENOR}\n> ${TENOR}\n-# Sticker: wave`)).toBe(`${TENOR}\n-# Sticker: wave`);
        expect(stripImportUrlEcho(`${TENOR}\n> nice gif`)).toBe(`${TENOR}\n> nice gif`);
    });
    it('never empties a message, and passes non-strings and plain text through', () => {
        expect(stripImportUrlEcho(`> ${TENOR}`)).toBe(`> ${TENOR}`);
        expect(stripImportUrlEcho('hello')).toBe('hello');
        expect(stripImportUrlEcho(undefined as unknown as string)).toBe(undefined);
    });
});
