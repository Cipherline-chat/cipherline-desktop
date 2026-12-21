import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';

/**
 * The one "make a new role" request (Server Settings > Roles, and the automation role pickers).
 * Name only: the API gives a new role no permissions and places it below the caller's highest role.
 * The API enforces MANAGE_ROLES and the name rule; a refusal rejects with the axios error.
 */
export async function createServerRole<R extends { role_id?: string } = { role_id?: string }>(serverId: string, token: string, name: string): Promise<R | undefined> {
    const res = await axios.post(apiUrl`/servers/${serverId}/roles`, { name }, { headers: { Authorization: `Bearer ${token}` } });
    return res.data as R | undefined;
}
