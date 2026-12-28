import { emojiListCache } from './emojiListCache';
import type { ServerEmoji } from '../hooks/useServerEmojis';

/** One server emoji by id, from whichever server's list this session holds. */
export function findServerEmoji(id: string): ServerEmoji | undefined {
    for (const serverId of emojiListCache.serverIds()) {
        const hit = emojiListCache.get(serverId)?.find(e => e.emoji_id === id);
        if (hit) return hit;
    }
    return undefined;
}
