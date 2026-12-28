import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { readEn } from '../test-support/enSource';

const src = readEn(resolve(__dirname, './ChatPane.tsx'));
const start = src.indexOf('const handleContextMenu = (e: React.MouseEvent, msg: any)');
// 20000: the menu grew by the card-style items (2026-11-17) and the bots' Apps rows (2026-12-26).
const menu = src.slice(start, start + 20000);

describe('message right-click menu — KLIPY GIFs', () => {
    it('offers Copy GIF link (the KLIPY media URL) and Save GIF / Remove from saved GIFs', () => {
        expect(menu).toContain("label: 'Copy GIF link'");
        expect(menu).toContain('writeToClipboard(klipyRef.media.url)');
        expect(menu).toContain("'Remove from favorites' : 'Favorite GIF'");
        expect(menu).toContain('addKlipyFavorite(klipyRef)');
    });

    it('does not offer "Copy Text" for a GIF (it has no text)', () => {
        // A sticker (a text message) is excluded the same way (utils/stickers/wire.ts).
        expect(menu).toContain('if (isTextLike && !isKlipyGif && !isStickerMsg) {');
    });

    it('keeps Save for me / Save to server for a GIF — the message saves and expires like text', () => {
        expect(menu).not.toContain('Saving unavailable');
        expect(menu).toContain("const saveAction = (isTextLike || (isAttachment && attId)) ? serverSaveActionFor(msg.id) : 'hidden';");
        expect(menu).toContain('if (isTextLike) retention.saveMessage(msg.id);');
    });

    it('lets a report carry the GIF reference instead of an empty snippet', () => {
        expect(menu).toContain('[KLIPY GIF');
    });
});

describe('hover bar + pasted links — KLIPY GIFs', () => {
    it('classifies a sent KLIPY GIF as text-like in the chat row, so Pin, Save and the expiry countdown all apply', () => {
        expect(src).toContain('const isTextLike = isTextLikeMessageType(msg.content?.type);');
        expect(src).not.toContain('isKlipyGifMsg');
    });

    it('routes a pasted KLIPY media link to the KLIPY embed, not the generic image-link fetcher that stores bytes', () => {
        // The per-URL embed dispatcher moved out of ChatPane to embeds/MessageEmbed.tsx (2026-11-23).
        const embed = readEn(resolve(__dirname, './embeds/MessageEmbed.tsx'));
        expect(embed).toContain('if (isKlipyMediaUrl(url)) return <KlipyLinkEmbed url={url} />;');
        expect(src).toMatch(/import \{ MessageEmbed \} from '\.\/embeds\/MessageEmbed'/);
    });
});

describe('GIF wording — "favorites", not "saved"', () => {
    const read = (f: string) => readEn(resolve(__dirname, f));
    const picker = read('./GifPicker.tsx');
    it('the picker tab, empty states and search placeholder say Favorites', () => {
        // The tab reads "Favorites · <count>" (and comes first: the picker opens on it).
        expect(picker).toMatch(/\[\['saved', gifs\.length \? `\$\{[^}]*Favorites[^}]*\} · \$\{gifs\.length\}`/);
        expect(picker).toContain('Show favorites');
        expect(picker).toContain("'Search your favorites'");
        expect(picker).not.toMatch(/saved GIFs/i);
    });
    it('the right-click and hover wording is "Favorite GIF" / "Remove from favorites"', () => {
        expect(src).toContain("'Remove from favorites' : 'Favorite GIF'");
        expect(read('./KlipyGifEmbed.tsx')).toContain("'Remove from favorites' : 'Favorite GIF'");
    });
});

describe('saved indicator follows the same per-chat retention as the sweep', () => {
    it('isEffectiveMsgSaved / isEffectiveAttachSaved use the shared resolver, and tap-to-save reads the effective state', () => {
        expect(src).toContain('resolveChatMessageRetention(retention.policy, convType, channelMessageRetention)');
        expect(src).toContain('resolveChatAttachmentRetention(retention.policy, convType, channelAttachmentRetention)');
        expect(src).toContain("if (isEffectiveMsgSaved(msg.id, msg.content?.type === 'klipy_gif')) retention.unsaveMessage(msg.id);");
        expect(src).not.toContain('if (retention.isMessageSaved(msg.id)) retention.unsaveMessage(msg.id);');
    });
});
