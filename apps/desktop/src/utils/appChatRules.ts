/**
 * What the message box of an app's chat leaves out (contract §2.1). One list of allowed kinds (`appChatOf`), asked by
 * the attach, paste, drop and shared-file paths and by the buttons. Outside an app channel there is no list and
 * nothing here takes anything away.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../i18n';

const words = (): Miniapps.AppChatWords => ({
    nouns: {
        pictures: t('pictures'), files: t('files'), gifs: t('GIFs'), stickers: t('stickers'), voice: t('voice messages'),
        polls: t('polls'), reactions: t('reactions'), link_previews: t('link previews'),
    },
    two: (a, b) => t('{a} or {b}', { a, b }),
    more: (a, b) => t('{a}, {b}', { a, b }),
    sentence: (list) => t('This app\'s chat doesn\'t allow {list}.', { list }),
});

/** "This app's chat doesn't allow files or GIFs.", said when somebody tries. */
export const appChatOffText = (off: readonly Miniapps.AppChatOption[]): string => Miniapps.appChatOffSentence(off, words());

/** The files this chat takes, and why the others were left out. */
export function appChatFiles<F extends { type: string }>(files: F[], chat: Miniapps.AppChat | null): { ok: F[]; why: string | null } {
    if (!chat) return { ok: files, why: null };
    const kindOf = (f: F) => (/^(image|video)\//i.test(f.type) ? 'pictures' as const : 'files' as const);
    const ok = files.filter((f) => chat[kindOf(f)]);
    if (ok.length === files.length) return { ok, why: null };
    return { ok, why: appChatOffText((['pictures', 'files'] as const).filter((k) => !chat[k] && files.some((f) => kindOf(f) === k))) };
}

/** The list for an open channel: null for every channel that is not an app's. */
export function appChatOfChannel(channel: { kind?: string; miniapp_chat?: Miniapps.AppChat } | null | undefined): Miniapps.AppChat | null {
    return channel?.kind === 'app' ? channel.miniapp_chat ?? null : null;
}

/** An app's own chat is not a text channel: it is "Table Flip chat" wherever a channel would be "#general". */
export const channelLabel = (c: { name: string; kind?: string }): string =>
    (c.kind === 'app' ? t('{app} chat', { app: c.name }) : `#${c.name}`);
