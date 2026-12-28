import { miniappsApi } from '../../miniapps/api';

export interface AppStorageRow { id: string; name: string; bytes: number }

/** Installed apps that hold something, biggest first, named by their release manifest. */
export async function loadAppStorage(token: string, serverId: string): Promise<AppStorageRow[]> {
    const { installs } = await miniappsApi.installs(token, serverId);
    const rows = await Promise.all(installs.filter(i => i.stored_bytes > 0).map(async (i): Promise<AppStorageRow> => ({
        id: i.install_id,
        name: await miniappsApi.release(token, i.release_id).then(r => r.manifest.name, () => i.name ?? i.app_id),
        bytes: i.stored_bytes,
    })));
    return rows.sort((a, b) => b.bytes - a.bytes);
}
