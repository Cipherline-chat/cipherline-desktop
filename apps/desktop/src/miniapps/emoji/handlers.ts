/**
 * `ui.pickEmoji` and `emoji.get` (contract §21). The router has already checked the shape and, for the picker, a recent
 * click. `emoji.get` answers only for emojis on this app's own server; anything else is left out.
 */
import type { ServerEmoji } from '../../hooks/useServerEmojis';
import { refreshServerEmojis } from '../../hooks/useServerEmojis';
import { emojiListCache } from '../../utils/emojiListCache';
import { MiniappError } from '../contract';
import type { Handler } from '../bridge/router';
import { TokenBucket } from '../bridge/limits';
import { emojiStill } from './pictures';
import type { AskedRect } from './pickerState';

export interface EmojiHandlerDeps {
    serverId: string;
    token: string;
    now: () => number;
    /** Opens the picker over this app's frame. Absent on a view that has no frame to open it at. */
    pick?: (at?: AskedRect) => Promise<string | null>;
    /** Tests swap the list fetch. */
    refresh?: (serverId: string, token: string) => Promise<void>;
}

/** Calls a second, and how many may come at once: a page of emojis, then a trickle. */
const RATE = 4;
const BURST = 20;
/** An id that is not on the list asks for a fresh list, this often at most. */
const REFRESH_MS = 60_000;
const refreshedAt = new Map<string, number>();
export function _resetEmojiListAgeForTests(): void { refreshedAt.clear(); }

export function createEmojiHandlers(d: EmojiHandlerDeps): Record<string, Handler> {
    const bucket = new TokenBucket(RATE, BURST, d.now());
    const refresh = d.refresh ?? refreshServerEmojis;

    const listFor = async (ids: string[]): Promise<ServerEmoji[]> => {
        const have = emojiListCache.get(d.serverId);
        const known = new Set(have?.map(e => e.emoji_id));
        const stale = d.now() - (refreshedAt.get(d.serverId) ?? -Infinity) >= REFRESH_MS;
        if (have && (ids.every(id => known.has(id)) || !stale)) return have;
        try {
            await refresh(d.serverId, d.token);
            refreshedAt.set(d.serverId, d.now());
        } catch {
            // Not an answer: the app asks again later. With an older list, that one still says what it says.
            if (!have) throw new MiniappError('MINIAPP_OFFLINE', 'the server\'s emojis could not be loaded');
        }
        return emojiListCache.get(d.serverId) ?? [];
    };

    return {
        ...(d.pick ? {
            'ui.pickEmoji': async p => {
                const emoji = await d.pick!(p.at as AskedRect | undefined);
                return emoji ? { emoji } : null;
            },
        } : {}),
        'emoji.get': async p => {
            if (!bucket.take(d.now())) throw new MiniappError('MINIAPP_RATE_LIMITED', 'too many requests');
            const ids = [...new Set(p.ids as string[])];
            const byId = new Map((await listFor(ids)).map(e => [e.emoji_id, e] as const));
            const out = await Promise.all(ids.map(async id => {
                const e = byId.get(id);
                const still = e ? await emojiStill(e, d.token) : null;
                return e && still ? { id, name: e.name.slice(0, 64), mime: still.mime, bytes: still.bytes } : null;
            }));
            return out.filter(x => x !== null);
        },
    };
}
