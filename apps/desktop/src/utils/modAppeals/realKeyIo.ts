/** The real IO behind `KeyIo`: the REST calls plus this device's channel-key store (Electron main, over the preload bridge). */
import { ensureInboxChannel, fetchInboxKeys, publishInboxKey } from './appealApi';
import { ensureHiddenChannelKey } from '../rules/rulesRegistry';
import type { KeyIo } from './modInboxKeys';

export function realKeyIo(serverId: string, token: string): KeyIo {
    return {
        async ensureChannel() {
            const r = await ensureInboxChannel(token, serverId);
            return r.ok ? { ok: true, channelId: r.channelId } : { ok: false, code: r.code };
        },
        ensureKey: (channelId) => ensureHiddenChannelKey(serverId, channelId),
        latestEpoch: async (channelId) => (await window.electronAPI?.getLatestChannelEpoch?.(channelId)) ?? null,
        keyB64: async (channelId, epoch) => (await window.electronAPI?.getChannelKey?.(channelId, epoch)) ?? null,
        async listKeys() {
            const r = await fetchInboxKeys(token, serverId);
            return r.ok ? { ok: true, keys: r.keys } : { ok: false, code: r.code };
        },
        async publish(epoch, pubB64) {
            const r = await publishInboxKey(token, serverId, epoch, pubB64);
            return r.ok ? { ok: true, matches: r.matches } : { ok: false, code: r.code };
        },
    };
}
