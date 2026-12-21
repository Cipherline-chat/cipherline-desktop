/**
 * Home clickable sooner (home-interactive, 2026-12-18): while last session's Home copy is painted over the boot
 * (utils/homeSnapshot.ts), put the pictures Home is about to draw back in memory from the on-disk avatar cache, so
 * they are ready BEFORE the Dashboard's first build (seconds later on a slow PC) instead of after it.
 *
 * Two gains: the first build's avatars paint solid (useEncryptedAvatar's initialiser finds them), and the Dashboard
 * no longer has to wait for this warm-up after its first build before it counts last session's lists as on screen,
 * so the copy can lift in the same task as the first build (Dashboard: the cache-settle layout effect).
 *
 * Same work, same bounds and same rules as the Dashboard's own warm-up (homeFirstPaintAvatarIds,
 * warmAvatarsFromDiskCache): local disk only, no network, a miss stays a miss. Only started when the copy painted.
 */
import secureLocalStore from './secureLocalStore';
import { readCachedConversations, readCachedFriends } from './bootListCache';
import { homeFirstPaintAvatarIds } from './homeSpotlight';

let doneFor: string | null = null;
let startedFor: string | null = null;

/** True once the warm-up for this account has finished (or had nothing to do). */
export function isHomeAvatarPrewarmDone(userId: string | null | undefined): boolean {
    return !!userId && doneFor === userId;
}

export function startHomeAvatarPrewarm(userId: string | null | undefined): Promise<void> {
    if (!userId || startedFor === userId) return Promise.resolve();
    startedFor = userId;
    const run = async () => {
        await secureLocalStore.whenAccountReady();
        if (!secureLocalStore.isAccountReady(userId)) return;
        // Both modules are part of the Dashboard's chunk graph, already loading by now: not pulled into the boot bundle.
        const [{ readCachedServerIconIds }, { warmAvatarsFromDiskCache }] = await Promise.all([
            import('../hooks/useServers'),
            import('../hooks/useEncryptedAvatar'),
        ]);
        const ids = homeFirstPaintAvatarIds({
            serverIcons: readCachedServerIconIds(userId),
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- cached rows are untyped JSON, the same shape the fetch returns
            conversations: (readCachedConversations(userId) ?? []) as any[],
            friends: readCachedFriends(userId)?.accepted ?? [],
        });
        if (ids.length) await warmAvatarsFromDiskCache(ids);
    };
    return run().catch(() => undefined).finally(() => { if (startedFor === userId) doneFor = userId; });
}

/** Test seam. */
export function resetHomeAvatarPrewarmForTests(): void {
    doneFor = null;
    startedFor = null;
}
