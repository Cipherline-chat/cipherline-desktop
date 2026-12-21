/** This member's "All / Only for me / None" for one app (contract §17.1). Kept on the server so it holds on every device. */
import { useCallback, useEffect, useState } from 'react';
import { miniappsApi, type NotifyLevel } from '../api';

export function useNotifyLevel(token: string, installId: string, enabled: boolean): { level: NotifyLevel; onChange: (l: NotifyLevel) => void } | null {
    const [got, setGot] = useState<{ installId: string; level: NotifyLevel } | null>(null);
    useEffect(() => {
        if (!enabled) return;
        let live = true;
        miniappsApi.notifyPrefs(token)
            .then(r => { if (live) setGot({ installId, level: r.prefs.find(p => p.install_id === installId)?.level ?? 'direct' }); })
            .catch(() => { /* no control rather than a guessed one */ });
        return () => { live = false; };
    }, [token, installId, enabled]);
    const level = enabled && got?.installId === installId ? got.level : null;
    const onChange = useCallback((next: NotifyLevel) => {
        const before = level;
        setGot({ installId, level: next });
        miniappsApi.setNotifyPref(token, installId, next).catch(() => { if (before) setGot({ installId, level: before }); });
    }, [token, installId, level]);
    return level ? { level, onChange } : null;
}
