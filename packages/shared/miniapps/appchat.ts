/**
 * An app's own chat: the maker's choice (docs/plans/apps/app-chat.md, contract §2.1). This file is the one place that
 * answers "has this app a chat, and what may be written in it", for the server, the computer and the phones (test
 * vectors: vectors/app-chat-v1.json). Text and emojis are always allowed in a chat; every other kind of message
 * belongs to exactly one option.
 */
import type { ClientContent } from '../content';

export const APP_CHAT_OPTIONS = ['pictures', 'files', 'gifs', 'stickers', 'voice', 'polls', 'reactions', 'link_previews'] as const;
export type AppChatOption = (typeof APP_CHAT_OPTIONS)[number];
/** A chat and what it allows: every option answered. */
export type AppChat = Record<AppChatOption, boolean>;
/** As written in a manifest: `true`, `false`, or the options that differ from "on". */
export type AppChatDecl = boolean | Partial<AppChat>;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * null = the app has no chat (left out, `false`, or anything that is not a chat). A manifest that passed
 * `validateManifest` has only known options with true/false; for one that did not, a value that is not `true` switches
 * a known option off and an unknown key is ignored.
 */
export function appChatOf(manifest: { chat?: unknown } | null | undefined): AppChat | null {
    const chat = manifest?.chat;
    if (chat !== true && !isPlain(chat)) return null;
    const off = chat === true ? {} : chat;
    return Object.fromEntries(APP_CHAT_OPTIONS.map((k) => [k, !Object.prototype.hasOwnProperty.call(off, k) || (off as Record<string, unknown>)[k] === true])) as AppChat;
}

/** How the sentence about what a chat leaves out is put together; a translated app passes its own. */
export interface AppChatWords {
    nouns: Record<AppChatOption, string>;
    /** The last two of a list: "files or GIFs". */
    two: (a: string, b: string) => string;
    /** Each earlier pair: "files, GIFs". */
    more: (a: string, b: string) => string;
    sentence: (list: string) => string;
}
export const APP_CHAT_WORDS_EN: AppChatWords = {
    nouns: { pictures: 'pictures', files: 'files', gifs: 'GIFs', stickers: 'stickers', voice: 'voice messages', polls: 'polls', reactions: 'reactions', link_previews: 'link previews' },
    two: (a, b) => `${a} or ${b}`,
    more: (a, b) => `${a}, ${b}`,
    sentence: (list) => `This app's chat doesn't allow ${list}.`,
};

/** "This app's chat doesn't allow files, GIFs or voice messages." for the kinds given; '' for none. */
export function appChatOffSentence(off: readonly AppChatOption[], words: AppChatWords = APP_CHAT_WORDS_EN): string {
    const names = off.map((k) => words.nouns[k]);
    const last = names.pop();
    if (last === undefined) return '';
    return words.sentence(names.length ? words.two(names.reduce(words.more), last) : last);
}

/** What `validateManifest` says about the `chat` field; empty = fine. */
export function appChatErrors(chat: unknown): string[] {
    if (chat === undefined || typeof chat === 'boolean') return [];
    if (!isPlain(chat)) return ['chat: true, false, or an object of options, for example {"files": false}'];
    return Object.entries(chat).flatMap(([k, v]) => {
        if (!(APP_CHAT_OPTIONS as readonly string[]).includes(k)) return [`chat: unknown option "${k.slice(0, 40)}". Options: ${APP_CHAT_OPTIONS.join(', ')}`];
        return typeof v === 'boolean' ? [] : [`chat.${k}: true or false`];
    });
}

/**
 * `always`: text, allowed in every app chat. `by_content`: depends on the message (see `appChatKindOf`).
 * `not_written`: never comes out of a channel's message box (calls, keys, private messages).
 * A new content type does not compile until it is given a place here.
 */
export const APP_CHAT_KINDS: Record<ClientContent['type'] | 'miniapp_card', AppChatOption | 'always' | 'by_content' | 'not_written'> = {
    text: 'by_content', attachment: 'by_content', card: 'by_content',
    klipy_gif: 'gifs', reaction: 'reactions',
    edit: 'always', delete: 'always', server_invite: 'always', miniapp_card: 'always',
    system: 'not_written', call_key: 'not_written', call_key_request: 'not_written', call_event: 'not_written',
    pin: 'not_written', profile_update: 'not_written', group_update: 'not_written', pro_gift: 'not_written',
    safety_number: 'not_written', channel_key: 'not_written', channel_message: 'not_written',
};

/**
 * The option one message belongs to. A link preview is not a kind of message: with `link_previews` off the text is
 * sent (and drawn) without its `embeds`. No message kind belongs to `polls` yet.
 */
export function appChatKindOf(content: { type?: unknown; sticker?: unknown; voice?: unknown; mime?: unknown; card?: unknown }): AppChatOption | 'always' | 'not_written' {
    const type = typeof content.type === 'string' && Object.prototype.hasOwnProperty.call(APP_CHAT_KINDS, content.type) ? content.type as keyof typeof APP_CHAT_KINDS : null;
    if (!type) return 'not_written';
    const kind = APP_CHAT_KINDS[type];
    if (kind !== 'by_content') return kind;
    if (type === 'text') return content.sticker ? 'stickers' : 'always';
    if (type === 'card') return isPlain(content.card) && content.card.image ? 'pictures' : 'always';
    if (content.voice) return 'voice';
    return typeof content.mime === 'string' && /^(image|video)\//i.test(content.mime) ? 'pictures' : 'files';
}

/** Whether this message may be written in (and is drawn by) a chat that allows `chat`. */
export function appChatAllows(chat: AppChat, content: Parameters<typeof appChatKindOf>[0]): boolean {
    const kind = appChatKindOf(content);
    return kind === 'always' || (kind !== 'not_written' && chat[kind]);
}

/** No attachment at all may be uploaded into such a chat (the server's side: it cannot tell a picture from a file). */
export const appChatTakesUploads = (chat: AppChat): boolean => chat.pictures || chat.files || chat.voice;
