import { useEffect, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';

const NONE: ReadonlyMap<string, string> = new Map();

/**
 * Automation id -> name, so an inbox row can say WHICH automation sent it. Loaded once when `needed` (the inbox holds an automation alert).
 * Managers and moderators can read the list (moderators view-only); anyone else gets a 403 and an empty map, and the row says "An automation".
 */
export function useAutomationNames(serverId: string, token: string | null, needed: boolean): ReadonlyMap<string, string> {
    const [loaded, setLoaded] = useState<{ serverId: string; names: ReadonlyMap<string, string> } | null>(null);
    useEffect(() => {
        if (!needed || !token || loaded?.serverId === serverId) return;
        let live = true;
        axios.get(apiUrl`/servers/${serverId}/automations`, { headers: { Authorization: `Bearer ${token}` } })
            .then((r) => {
                const rows: Array<{ id?: unknown; name?: unknown }> = Array.isArray(r.data?.automations) ? r.data.automations : [];
                const m = new Map<string, string>();
                for (const x of rows) if (typeof x.id === 'string' && typeof x.name === 'string' && x.name) m.set(x.id, x.name);
                if (live) setLoaded({ serverId, names: m });
            })
            .catch(() => { if (live) setLoaded({ serverId, names: NONE }); });
        return () => { live = false; };
    }, [needed, token, serverId, loaded?.serverId]);
    return loaded?.serverId === serverId ? loaded.names : NONE;
}
