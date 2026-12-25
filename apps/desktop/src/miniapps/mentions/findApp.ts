/** Where an installed app is, among the servers this member is in (contract §9.5): what an app link, a card or an invite opens. */
export interface AppPlace { serverId: string; serverName: string; channelId: string; appId: string; name: string; platforms?: unknown }
interface Chan { channel_id: string; name: string; miniapp_install_id?: string | null; miniapp_app_id?: string | null; miniapp_platforms?: unknown }

/**
 * `known`: the list of my servers has been read. Until then (just started, from what this device kept) a server without a
 * name counts; after that, only servers I am in do: the channels of one I left can stay in memory for the rest of the session.
 */
export function findInstalledApp(
    channels: Readonly<Record<string, readonly unknown[] | undefined>>, servers: ReadonlyArray<{ server_id: string; name: string }>, known: boolean, installId: string,
): AppPlace | null {
    for (const [serverId, list] of Object.entries(channels)) {
        const ch = (list as readonly Chan[] | undefined)?.find(c => c.miniapp_install_id === installId);
        if (!ch) continue;
        const server = servers.find(x => x.server_id === serverId);
        if (!server && known) continue;
        return { serverId, serverName: server?.name ?? '', channelId: ch.channel_id, appId: ch.miniapp_app_id ?? '', name: ch.name, ...(ch.miniapp_platforms ? { platforms: ch.miniapp_platforms } : {}) };
    }
    return null;
}
