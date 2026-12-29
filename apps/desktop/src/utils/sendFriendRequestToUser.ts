import axios from 'axios';
import { API_BASE } from '../constants';
import { fetchProfile } from './profileCache';

/**
 * Send a friend request to someone known only by user id (group rosters and DM headers carry no #number,
 * which `POST /friends/request` requires). Rejects with the axios error, so callers can show the server's reason.
 */
export async function sendFriendRequestToUser(userId: string, token: string): Promise<void> {
    const { username, discriminator } = await fetchProfile(userId, token);
    await axios.post(`${API_BASE}/friends/request`, { target_username: username, target_discriminator: discriminator }, { headers: { Authorization: `Bearer ${token}` } });
}

/** The server's own words for a refused request, if it sent any. */
export function friendRequestErrorText(e: unknown): string | null {
    const message = axios.isAxiosError(e) ? (e.response?.data as { message?: unknown } | undefined)?.message : null;
    return typeof message === 'string' && message ? message : null;
}
