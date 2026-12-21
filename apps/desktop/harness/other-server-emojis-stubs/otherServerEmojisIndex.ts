// Fills the REAL session cache from a fixture, as GET /v1/emojis would.
import { emojiListCache } from '../../src/utils/emojiListCache';
import { FIXTURE } from '../other-server-emojis-fixture';
export async function ensureOtherServerEmojis(_t: string | null, ids: readonly string[]) {
    await new Promise(r => setTimeout(r, 50));
    for (const id of ids) emojiListCache.set(id, FIXTURE[id] ?? []);
}
export function markOtherServerEmojisStale() {}
export function resetOtherServerEmojis() {}
