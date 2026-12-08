import { secureLocalStore } from '../../utils/secureLocalStore';
import { randomHex } from '../../utils/randomId';
import { parseWaves, pruneWaves, WATCH_MAX_IDS, type WatchedWave } from './raidSignals';

/**
 * "Watch this wave": a join wave the moderator wants to keep an eye on, remembered for 30 days ON THIS DEVICE only
 * (encrypted secureLocalStore, per account and server). Never sent to the server and deliberately NOT in the encrypted
 * backup (backupRegistry: `cl_raid_waves_v1_`): a list of accounts some moderator suspected is local judgement, not
 * account data, and it should not reappear on another machine from a file.
 */
const key = (selfId: string, serverId: string) => `cl_raid_waves_v1_${selfId}_${serverId}`;

export function loadWatchedWaves(selfId: string | null, serverId: string, now = Date.now()): WatchedWave[] {
    if (!selfId) return [];
    try { return parseWaves(secureLocalStore.getItem(key(selfId, serverId)), now); } catch { return []; }
}

function save(selfId: string, serverId: string, waves: WatchedWave[]): void {
    try {
        if (waves.length === 0) secureLocalStore.removeItem(key(selfId, serverId));
        else secureLocalStore.setItem(`cl_raid_waves_v1_${selfId}_${serverId}`, JSON.stringify(waves));
    } catch { /* locked store: the watch simply is not remembered */ }
}

export function addWatchedWave(selfId: string | null, serverId: string, userIds: readonly string[], label: string, now = Date.now()): WatchedWave[] {
    if (!selfId || userIds.length === 0) return loadWatchedWaves(selfId, serverId, now);
    const wave: WatchedWave = { id: `${now.toString(36)}${randomHex(4)}`, createdAt: now, label: label.slice(0, 80), userIds: [...new Set(userIds)].slice(0, WATCH_MAX_IDS) };
    const next = pruneWaves([...loadWatchedWaves(selfId, serverId, now), wave], now);
    save(selfId, serverId, next);
    return next;
}

export function removeWatchedWave(selfId: string | null, serverId: string, id: string, now = Date.now()): WatchedWave[] {
    if (!selfId) return [];
    const next = loadWatchedWaves(selfId, serverId, now).filter(w => w.id !== id);
    save(selfId, serverId, next);
    return next;
}
