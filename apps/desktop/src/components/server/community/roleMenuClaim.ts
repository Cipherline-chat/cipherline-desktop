/**
 * The member side of a role menu, as plain calls: read the server's menus, and claim ONE option. Shared by the channel strip
 * (`ChannelRoleMenus`) and the role-menu button on a card (`CardRoleMenuDialog`), so both honour the menu's mode and limits the
 * same way: the SERVER decides every click (mode, max picks, limits, required / blocked roles, expiry) and says why when it refuses;
 * the client only shows what the server last said (`viewMenu`) and the words for the answer (`selectWords`, `mapSelectError`).
 */
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { mapSelectError, selectBody, selectWords, type MemberMenu, type SelectAnswer } from './roleMenuModel';
import type { RoleMenuRow, RoleMenusView } from './welcomeModel';

/** Every menu of the server as this member sees it, or null when menus are not switched on / the read failed. */
export async function fetchMemberMenus(serverId: string, token: string): Promise<Array<RoleMenuRow & MemberMenu> | null> {
    try {
        const r = await axios.get<RoleMenusView>(apiUrl`/servers/${serverId}/role-menus`, { headers: { Authorization: `Bearer ${token}` } });
        if (r.data?.pending_migration) return null;
        return Array.isArray(r.data?.menus) ? r.data.menus as Array<RoleMenuRow & MemberMenu> : [];
    } catch { return null; }
}

export type ClaimResult =
    | { kind: 'done'; ok: boolean; text: string }
    /** The server refused or the call failed. `refresh` = the menu changed under the member: re-read it. */
    | { kind: 'error'; text: string; refresh: boolean };

/** Click one option: `POST role-menus/:mid/select` with the role CLICKED; the server toggles it by the menu's mode. */
export async function claimRoleMenuOption(
    serverId: string, token: string, menu: MemberMenu, roleId: string, roleName?: (roleId: string) => string | undefined,
): Promise<ClaimResult> {
    try {
        const r = await axios.post<SelectAnswer>(apiUrl`/servers/${serverId}/role-menus/${menu.id}/select`, selectBody(roleId), { headers: { Authorization: `Bearer ${token}` } });
        const nameOf = (id: string) => roleName?.(id) ?? menu.menu.options.find(o => o.role_id.toLowerCase() === id.toLowerCase())?.label ?? 'a role';
        const w = selectWords(r.data, nameOf);
        return { kind: 'done', ok: w.ok, text: w.text };
    } catch (e) {
        const m = mapSelectError(e);
        return { kind: 'error', text: m.message, refresh: m.refresh };
    }
}
