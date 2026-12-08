import { useEffect, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { fetchMemberMenus } from '../community/roleMenuClaim';
import { normaliseMe } from '../community/activityModel';

/**
 * Which member pages behind the server menu have anything to show (owner 2026-12-06: "I don't wanna see some of these options if
 * they're not enabled"). `true` = known to be usable, `false` = known empty / switched off, `null` = not known yet (or the read failed):
 * the menu keeps a row it is unsure of, because a row that opens a quiet "nothing here" page is milder than one that vanished by accident.
 * UX only: the server still decides every read and write. Staff set these features up in Server settings, so hiding the row costs them nothing.
 */
export interface ServerMenuAvailability {
    /** Role menus exist (the server returned at least one). */
    roles: boolean | null;
    /** The server counts activity, so there is a leaderboard / "my activity" to show. */
    activity: boolean | null;
}

const UNKNOWN: ServerMenuAvailability = { roles: null, activity: null };

export function useServerMenuAvailability(serverId: string, token: string | null | undefined): ServerMenuAvailability {
    const [state, setState] = useState<{ serverId: string; a: ServerMenuAvailability }>({ serverId, a: UNKNOWN });
    useEffect(() => {
        if (!token || !serverId) return undefined;
        let live = true;
        const put = (patch: Partial<ServerMenuAvailability>) => {
            if (live) setState(s => ({ serverId, a: { ...(s.serverId === serverId ? s.a : UNKNOWN), ...patch } }));
        };
        fetchMemberMenus(serverId, token).then(m => { if (m) put({ roles: m.length > 0 }); }).catch(() => undefined);
        axios.get(apiUrl`/servers/${serverId}/activity/me`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => { const me = normaliseMe(r.data); put({ activity: !me.pending_migration && me.counting }); })
            .catch(() => undefined);
        return () => { live = false; };
    }, [serverId, token]);
    return state.serverId === serverId ? state.a : UNKNOWN;
}
