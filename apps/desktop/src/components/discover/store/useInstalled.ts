/**
 * What each server already has, for the store's "Added" marks: one request per server answers for every listing.
 * Asked again each time (an app may have been removed in Server settings); a failed read just leaves no mark, and the
 * install itself answers "already there".
 */
import { useCallback, useEffect, useState } from 'react';

export type InstalledByServer = Readonly<Record<string, ReadonlySet<string>>>;

/** Servers (by id) that already have `id`. */
export function serversWith(map: InstalledByServer, id: string): ReadonlySet<string> {
    return new Set(Object.keys(map).filter((sid) => map[sid].has(id)));
}

export function useInstalledByServer(fetchIds: ((serverId: string) => Promise<string[]>) | null, presetServerId: string | null) {
    const [byServer, setByServer] = useState<InstalledByServer>({});
    const learn = useCallback(async (serverIds: string[]) => {
        if (!fetchIds) return;
        await Promise.all(serverIds.slice(0, 50).map(async (sid) => {
            try {
                const ids = await fetchIds(sid);
                setByServer((m) => ({ ...m, [sid]: new Set(ids) }));
            } catch { /* unknown */ }
        }));
    }, [fetchIds]);
    const mark = useCallback((serverId: string, id: string) => {
        setByServer((m) => ({ ...m, [serverId]: new Set([...(m[serverId] ?? []), id]) }));
    }, []);
    // Pointed at one server (opened from its settings): know at once, so the whole list can say what is already there.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- results land when the request answers
    useEffect(() => { if (presetServerId) void learn([presetServerId]); }, [presetServerId, learn]);
    return { byServer, learn, mark };
}
