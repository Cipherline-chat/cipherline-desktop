/**
 * This member's "All / Only for me / None" for each app (contract §17.1). Kept on the server so it holds on every device,
 * and in one place here so that the app's header and its row's menu always say the same.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { miniappsApi, type NotifyLevel } from '../api';

/** null = not asked yet: no control rather than a guessed one. */
let levels: ReadonlyMap<string, NotifyLevel> | null = null;
let owner: string | null = null;
let asking: Promise<void> | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const emit = (next: ReadonlyMap<string, NotifyLevel> | null) => { levels = next; for (const l of listeners) l(); };

export function loadNotifyLevels(token: string): Promise<void> {
    if (owner !== token) { owner = token; asking = null; }
    asking ??= miniappsApi.notifyPrefs(token)
        .then(r => { if (owner === token) emit(new Map(r.prefs.map(p => [p.install_id, p.level]))); })
        .catch(() => { /* the next look asks again */ })
        .finally(() => { asking = null; });
    return asking;
}

export function setNotifyLevel(token: string, installId: string, level: NotifyLevel): void {
    const before = levels?.get(installId) ?? 'direct';
    emit(new Map(levels ?? []).set(installId, level));
    miniappsApi.setNotifyPref(token, installId, level).catch(() => emit(new Map(levels ?? []).set(installId, before)));
}

/** Every app's choice (no row on the server = "Only for me"), asked for when `enabled`. */
export function useNotifyLevels(token: string, enabled: boolean): ((installId: string) => NotifyLevel) | null {
    useEffect(() => { if (enabled) void loadNotifyLevels(token); }, [token, enabled]);
    const got = useSyncExternalStore(subscribe, () => levels, () => levels);
    return got && enabled ? (id: string) => got.get(id) ?? 'direct' : null;
}

export function useNotifyLevel(token: string, installId: string, enabled: boolean): { level: NotifyLevel; onChange: (l: NotifyLevel) => void } | null {
    const of = useNotifyLevels(token, enabled);
    const onChange = useCallback((next: NotifyLevel) => setNotifyLevel(token, installId, next), [token, installId]);
    return of ? { level: of(installId), onChange } : null;
}
