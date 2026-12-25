/**
 * The channel keys that ride along with an own-device transfer (2026-12-20): ONE extra record, `keys:v1`, in the sealed container.
 * Until now a transfer moved the history only, so the new computer sat keyless on every server (new messages blank until another
 * member answered a key ask) and every server's rules stayed "Getting this server's rules" (their custom word lists open with the
 * policy channel's key). Contract: docs/handoff/transfer-keys.md in the cipherline-native (phone) repo.
 *
 *   { "v": 1, "userId": "<account>", "channels": { "<channel uuid>": { "<epoch>": { "keyHex": "<64 hex>", "rotatesAt": "<ISO>" } } } }
 *
 * That is, byte for byte, the stored form of `channel_keys:<id>` on the phones, Electron and Next. Own devices only, and only inside
 * the container authenticated under the transfer key; it is never part of a backup file (`buildBackupPlan` does not know it).
 * The receiver installs only the epochs it lacks; an epoch it holds with another key is left alone (the registry arbitrates).
 */
export const KEYS_RECORD_ID = 'keys:v1';
/** Fired after a transfer installed keys: the app re-reads what was waiting on them. `detail: { channels: string[] }`. */
export const NEAR_KEYS_INSTALLED_EVENT = 'cipherline:near-keys-installed';

export interface KeysRecord {
    v: 1;
    userId: string;
    channels: Record<string, Record<string, { keyHex: string; rotatesAt: string }>>;
}

/** Every channel key this device holds, as the record to send; `null` when there is nothing to send or no key store. */
export async function exportKeysRecord(userId: string): Promise<KeysRecord | null> {
    const api = window.electronAPI;
    if (!api?.exportAllChannelKeys) return null;
    try {
        const channels = await api.exportAllChannelKeys();
        return channels && Object.keys(channels).length > 0 ? { v: 1, userId, channels } : null;
    } catch (e) {
        console.warn('[near] could not read channel keys to send', e);
        return null;
    }
}

/** Installs a received record for `userId`'s account; returns how many epochs were new. Never throws. */
export async function installKeysRecord(userId: string, rec: unknown): Promise<number> {
    const api = window.electronAPI;
    if (!api?.installTransferredChannelKeys || !rec || typeof rec !== 'object') return 0;
    const r = rec as Partial<KeysRecord>;
    if (r.v !== 1 || r.userId !== userId || !r.channels || typeof r.channels !== 'object') return 0;
    try {
        const out = await api.installTransferredChannelKeys(r.channels);
        if (out.channels.length > 0) {
            try { window.dispatchEvent(new CustomEvent(NEAR_KEYS_INSTALLED_EVENT, { detail: { channels: out.channels } })); } catch { /* non-fatal */ }
        }
        return out.installed;
    } catch (e) {
        console.warn('[near] could not install transferred channel keys', e);
        return 0;
    }
}
