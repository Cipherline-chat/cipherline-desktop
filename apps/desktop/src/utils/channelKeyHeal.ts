import { isUndecryptablePlaceholder } from './channelHistoryMerge';
import { placeholderReason, placeholderRetryable } from './channelDecryptFailure';
import { pageNeedsKeyRequest, placeholderEpochsWantingKey } from './channelHistoryRetention';

/**
 * Re-trying cached "couldn't decrypt" rows after a key lands, for ANY channel
 * and ANY install path (connect, repair sweep, 75 s pull, WS), not only the
 * open channel's newest 100.
 */

/** Ids per by-id request (the API's page size). */
export const HEAL_PAGE_SIZE = 100;

type Row = { id: string; content?: unknown };

function rowEpoch(m: Row): number | undefined {
    const e = (m.content as { data?: { epoch?: unknown } } | undefined)?.data?.epoch;
    return typeof e === 'number' && Number.isInteger(e) && e >= 1 ? e : undefined;
}

/**
 * Every cached placeholder worth a by-id re-fetch, oldest first (no 100-row cap).
 * - `installed`: only rows under these epochs (rows that name no epoch are kept
 *   when anything installed, as before). Absent = every retryable placeholder.
 * - A row waiting on an epoch this device still does NOT hold is never fetched:
 *   the key it needs has not arrived.
 */
export function healCandidateIds(
    rows: readonly Row[],
    o: { installed?: ReadonlySet<number>; held?: ReadonlySet<number>; purged?: ReadonlySet<string>; skip?: ReadonlySet<string> },
): string[] {
    const out: string[] = [];
    for (const m of rows) {
        if (!isUndecryptablePlaceholder(m) || !placeholderRetryable(m)) continue;
        if (o.purged?.has(m.id) || o.skip?.has(m.id)) continue;
        const epoch = rowEpoch(m);
        if (epoch !== undefined) {
            if (o.installed && !o.installed.has(epoch)) continue;
            if (o.held && placeholderReason(m) === 'key_missing' && !o.held.has(epoch)) continue;
        }
        out.push(m.id);
    }
    return out;
}

export interface HealDeps {
    getRows: (channelId: string) => readonly Row[];
    getHeldEpochs: (channelId: string) => Promise<readonly number[]>;
    getPurged: (channelId: string) => ReadonlySet<string>;
    /** One by-id request of at most HEAL_PAGE_SIZE ids. */
    loadById: (serverId: string | undefined, channelId: string, ids: string[]) => Promise<unknown>;
    warn?: (msg: string, e: unknown) => void;
}

/**
 * After keys installed: for each channel that gained epochs, page through ALL
 * its cached placeholders under those epochs (only epochs now held).
 * Returns how many ids were requested per channel.
 */
export async function healInstalledEpochs(
    d: HealDeps,
    serverId: string | undefined,
    installedEpochs: ReadonlyMap<string, ReadonlySet<number>>,
    opts: { skip?: ReadonlySet<string> } = {},
): Promise<Map<string, number>> {
    const requested = new Map<string, number>();
    for (const [channelId, installed] of installedEpochs) {
        if (!installed.size) continue;
        let held: ReadonlySet<number> | undefined;
        try { held = new Set(await d.getHeldEpochs(channelId)); } catch { held = undefined; }
        const ids = healCandidateIds(d.getRows(channelId), {
            installed, held, purged: d.getPurged(channelId), skip: opts.skip,
        });
        if (!ids.length) continue;
        requested.set(channelId, ids.length);
        for (let i = 0; i < ids.length; i += HEAL_PAGE_SIZE) {
            try {
                await d.loadById(serverId, channelId, ids.slice(i, i + HEAL_PAGE_SIZE));
            } catch (e) {
                d.warn?.('[Channels] placeholder re-try failed:', e);
                break;
            }
        }
    }
    return requested;
}

/** The epochs a freshly loaded page of rows should ask for, or null when nothing on it waits on a key. */
export function epochsToAskForPage(
    kept: readonly Row[],
    purgedIds: ReadonlySet<string>,
): { epochs: number[] | undefined } | null {
    // pageNeedsKeyRequest/placeholderEpochsWantingKey take ChannelRow; same shape for what they read.
    const rows = kept as Parameters<typeof pageNeedsKeyRequest>[0];
    if (!pageNeedsKeyRequest(rows, purgedIds)) return null;
    return { epochs: placeholderEpochsWantingKey(rows, purgedIds) };
}
