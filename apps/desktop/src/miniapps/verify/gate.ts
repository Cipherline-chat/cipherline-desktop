/**
 * Newcomers land in the check: when a member enters a server that has Verification and the SERVER says they still have
 * to do it, the app opens by itself, once per server and session. Closing it is respected. Nobody else notices anything,
 * and an answer that does not come changes nothing.
 */
import { useEffect } from 'react';
import { miniappsStore } from '../store';
import { VERIFY_APP_ID, verifyStanding } from './host';

interface Chan { channel_id: string; kind: string; miniapp_install_id?: string | null; miniapp_app_id?: string | null }
const looked = new Set<string>();

export const checkChannelOf = (list: readonly Chan[] | undefined): Chan | null =>
    list?.find(c => c.kind === 'app' && c.miniapp_app_id === VERIFY_APP_ID && !!c.miniapp_install_id) ?? null;

export async function openCheckIfNeeded(
    a: { token: string; userId: string; serverId: string; channel: Chan; here: () => boolean },
    standing: typeof verifyStanding = verifyStanding,
): Promise<boolean> {
    const install = a.channel.miniapp_install_id!;
    const key = `${a.userId}:${install}`;
    if (looked.has(key)) return false;
    looked.add(key);
    const s = await standing(a.token, install);
    if (!s) { looked.delete(key); return false; } // offline: the next visit asks again
    // Still in this server, and no app of their own choice open by now.
    if (!s.on || s.me !== 'needed' || !a.here() || miniappsStore.get().stage) return false;
    miniappsStore.openStage({ installId: install, serverId: a.serverId, channelId: a.channel.channel_id, appId: VERIFY_APP_ID });
    return true;
}
export const resetGateForTests = () => looked.clear();

export function useVerifyGate(a: { token: string | null; userId: string | null; serverId: string | null; channels: readonly Chan[] | undefined }): void {
    const channel = checkChannelOf(a.channels);
    const install = channel?.miniapp_install_id ?? null;
    useEffect(() => {
        if (!a.token || !a.userId || !a.serverId || !channel) return;
        let here = true;
        void openCheckIfNeeded({ token: a.token, userId: a.userId, serverId: a.serverId, channel, here: () => here });
        return () => { here = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `channel` is a new object on every list refresh; its install id is what counts
    }, [a.token, a.userId, a.serverId, install]);
}
