/**
 * `access.get` (contract §5.5): who holds Use, Manage and each action in this install, as SAVED on the server, worked
 * out exactly like App Settings → Permissions shows it (ui/whoCanDo.ts). Members leave as per-app ids, and only
 * people who can view the app channel have one (the API's mapping), so an app learns nothing about anyone else.
 */
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { peekRoster, refreshRoster } from '../../utils/serverRosterCache';
import { roleFromWire } from '../../components/server/channelPerms/effectivePermissions';
import { miniappsApi } from '../api';
import type { ActionDecl, AppUserId } from '../contract';
import { combinedDraft, namedActions, withAppBase } from '../ui/appPermissions';
import { whoCanDo } from '../ui/whoCanDo';
import type { BridgeAccessView } from './settingsTab';

interface WireRole { role_id: string; name: string; position: number; is_everyone: boolean; permissions?: string | null; color?: number | null }

/** A packed 24-bit colour as `#rrggbb`; null for "no colour" (-1) or anything odd. */
export const roleColorHex = (c: number | null | undefined): string | null => {
    const n = roleColorNum(c);
    return n === null ? null : `#${n.toString(16).padStart(6, '0')}`;
};
/** The colour as it crosses the bridge: a number, since every `#…` in a result is cut by the key-fragment stripper (M1). */
export const roleColorNum = (c: number | null | undefined): number | null =>
    typeof c === 'number' && Number.isInteger(c) && c >= 0 && c <= 0xffffff ? c : null;

export async function loadAccessView(a: {
    token: string; serverId: string; installId: string; appName: string;
    /** The app's actions as its manifest names them. */
    declared: readonly ActionDecl[];
    toAppUserIds: (userIds: string[]) => Promise<Map<string, AppUserId>>;
    memberName: (userId: string) => string | null;
}): Promise<BridgeAccessView> {
    const [saved, wireRoles, roster] = await Promise.all([
        miniappsApi.access(a.token, a.installId),
        axios.get(apiUrl`/servers/${a.serverId}/roles`, { headers: { Authorization: `Bearer ${a.token}` } }).then(r => (r.data ?? []) as WireRole[]),
        refreshRoster(a.serverId, a.token).catch(() => peekRoster(a.serverId)),
    ]);
    const view = { ...saved, actions: namedActions(saved.actions, a.declared) };
    const roles = withAppBase(wireRoles.map(roleFromWire));
    const colors = new Map(wireRoles.map(r => [r.role_id, roleColorNum(r.color)]));
    const members = (roster?.members ?? []).map(m => ({ user_id: m.user_id, name: m.nickname || m.username, role_ids: m.role_ids }));
    const rows = whoCanDo({ appName: a.appName, actions: view.actions, roles, members, ownerUserId: null, draft: combinedDraft([], view.overrides, view.actions) });
    const named = [...new Set(rows.flatMap(r => r.members.map(m => m.user_id)))];
    const ids = named.length ? await a.toAppUserIds(named) : new Map<string, AppUserId>();
    return {
        actions: view.actions.map(x => ({ id: x.id, label: x.label.slice(0, 48), ...(x.description ? { description: x.description.slice(0, 200) } : {}) })),
        who: rows.map(r => ({
            action: r.action,
            everyone: r.everyone,
            roles: r.roles.slice(0, 250).map(x => ({ id: x.role_id, name: x.name.slice(0, 100), color: colors.get(x.role_id) ?? null })),
            members: r.members.filter(m => ids.has(m.user_id)).slice(0, 250)
                .map(m => ({ id: ids.get(m.user_id)!, name: (a.memberName(m.user_id) ?? m.name).slice(0, 64) })),
        })),
    };
}
