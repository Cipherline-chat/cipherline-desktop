/**
 * The page's side of a local history transfer: what to send, and how to apply what arrived. Everything goes
 * through the EXISTING backup machinery (`buildBackupPlan`, `ContainerWriter`, `openContainer`,
 * `applyBackupContainer`) and `utils/nearHistoryTransfer.ts` (which spools through the existing `backup*` bridge).
 * Injectable so the screens and tests do not need a vault.
 *
 * KEY (contract 11.15): the container is sealed under the transfer's raw 32-byte key `K_xfer` (the host derives it from the
 * session's key schedule and releases it to the page only after this device is approved: `nearTransferKey`), with the key
 * derivation skipped. The page holds the key for one write or one import and zeroes its copy after; nothing about it is stored
 * or logged here. A port with no key source (`transferKey` missing) refuses to write or import (`pending_key`), never sends
 * something the other side cannot open.
 */
import type { ByteSink, ByteSource } from './backupContainer';
import * as i18n from '../i18n';

export interface HistoryEstimate {
    /** Everything the container will hold, in bytes (attachments by their size hints). */
    totalBytes: number;
    messages: number;
    attachments: number;
    /** The attachment part of `totalBytes` (what the switch takes out). */
    attachmentBytes: number;
}

export interface HistoryCounts {
    messages: number;
    /** Attachments actually written (a split attachment counts once, and only when every part arrived). */
    attachments: number;
    /** Attachments in the container that were NOT imported (a part missing / out of order / insane, or a failed write). Not shown yet: the spec has no string for it. */
    attachmentsIncomplete?: number;
}

/** Progress of the sender's container build, for "Preparing your history: 12,400 of 210,000 messages". */
export interface PrepareProgress {
    messages: number;
    totalMessages: number;
    attachments: number;
    totalAttachments: number;
}

export interface WriteContainerOptions {
    includeAttachments: boolean;
    onProgress?: (p: PrepareProgress) => void;
    /** The phone gives up on a container that is not ready within its own wait (120 s). After this many ms from `startedAt`, attachments
     *  (optional records) stop being added and the container is finished with what it has; the messages are always all written. */
    attachmentBudgetMs?: number;
    now?: () => number;
}

export interface WriteContainerSummary {
    /** Attachments the account has that this container does not hold (ran out of time, or unavailable). */
    attachmentsLeftOut: number;
}

/** How long after the send starts the container still takes attachments. The phone's wait for the first frame (the manifest) is 120 s from
 *  the moment the proof is in, and the host still has to hash the file and send the manifest after the page is done. */
export const NEAR_ATTACHMENT_BUDGET_MS = 70_000;

export interface NearHistoryPort {
    /** `null` = nothing to size (no vault on this device). */
    estimate(): Promise<HistoryEstimate | null>;
    writeContainer(sink: ByteSink, opts: WriteContainerOptions): Promise<void | WriteContainerSummary>;
    importContainer(source: ByteSource, size: number): Promise<HistoryCounts>;
    /** "Keep what arrived" (contract 11.10): apply only the records whose bytes all lie inside `ranges` (`[offset, length]`, the
     *  verified parts of a stopped transfer). The container's header and index are in the first and last parts, which the
     *  sender sends first; a stopped transfer that does not hold them has nothing to apply and gets zero counts. */
    importPartial?(source: ByteSource, size: number, ranges: readonly (readonly [number, number])[]): Promise<HistoryCounts>;
}

/** True iff a record's whole frame `[offset, offset+len)` lies inside one of the held ranges. */
export function recordIsHeld(ref: { offset: number; len: number }, ranges: readonly (readonly [number, number])[]): boolean {
    return ranges.some(([o, l]) => ref.offset >= o && ref.offset + ref.len <= o + l);
}

/** How far the sender reads ahead of the writer (B6): the attachment loaders (IndexedDB + unwrap, or two server round trips on a
 *  cache miss) are the slow part of building the container, and are independent of each other. Memory stays bounded by `byteBudget`. */
export const NEAR_SEND_PREFETCH = { concurrency: 6, byteBudget: 96 * 1024 * 1024 } as const;

export class HistoryPortPending extends Error {
    readonly code = 'pending_key';
    constructor() { super(i18n.t('There is no transfer key for this local history transfer.')); this.name = 'HistoryPortPending'; }
}

interface PlanLike {
    records: { id: string; kind: 'json' | 'blob'; messages?: number; load(): Promise<Uint8Array | null> }[];
    attachmentIds: string[];
    attachmentSizeHints: Record<string, number>;
}

/** Sizes a backup plan without writing it: JSON records are loaded once to count; attachments use their hints. */
export async function estimateFromPlan(plan: PlanLike): Promise<HistoryEstimate> {
    let total = 0; let messages = 0; let attachmentBytes = 0;
    const dec = new TextDecoder();
    let n = 0;
    for (const r of plan.records) {
        if (r.id.startsWith('att:')) continue;
        // One record at a time, nothing kept; yield now and then so sizing a huge history does not freeze the window.
        if (++n % 64 === 0) await new Promise<void>(res => setTimeout(res, 0));
        const bytes = await r.load();
        if (!bytes) continue;
        total += bytes.length;
        if (r.id.startsWith('dm:') || r.id.startsWith('ch:')) {
            if (typeof r.messages === 'number') { messages += r.messages; continue; }
            try { const v = JSON.parse(dec.decode(bytes)) as unknown; if (Array.isArray(v)) messages += v.length; } catch { /* not a message list */ }
        }
    }
    for (const id of plan.attachmentIds) attachmentBytes += plan.attachmentSizeHints[id] ?? 0;
    return { totalBytes: total + attachmentBytes, messages, attachments: plan.attachmentIds.length, attachmentBytes };
}

export interface VaultPortOptions {
    userId: string;
    token?: string;
    /** Where `K_xfer` comes from (the host, after approval). `null` / absent: refuse to write or import. The port zeroes the bytes
     *  it was given as soon as it has used them. */
    transferKey?: (() => Promise<Uint8Array | null>) | null;
}

/** Installs the `keys:v1` record when the container holds one (and, for a stopped transfer, when it arrived whole). First, so the
 *  messages that follow find their keys. Never throws: a transfer without keys is still a transfer. */
async function installKeysFrom(records: readonly { id: string }[], read: (id: string) => Promise<unknown>, userId: string): Promise<void> {
    try {
        const { KEYS_RECORD_ID, installKeysRecord } = await import('./nearKeys');
        if (!records.some(r => r.id === KEYS_RECORD_ID)) return;
        await installKeysRecord(userId, await read(KEYS_RECORD_ID));
    } catch (e) {
        console.warn('[near] channel keys in the transfer were not installed', e);
    }
}

/** The real port, over the user's vault. Imports are account-bound (`applyBackupContainer` checks the user id). */
export function createVaultHistoryPort(o: VaultPortOptions): NearHistoryPort {
    const withKey = async <T,>(use: (key: Uint8Array) => Promise<T>): Promise<T> => {
        const key = o.transferKey ? await o.transferKey() : null;
        if (!key || key.length !== 32) throw new HistoryPortPending();
        try { return await use(key); } finally { key.fill(0); }
    };
    return {
        async estimate() {
            const { buildBackupPlan } = await import('../services/backupRecords');
            return estimateFromPlan(await buildBackupPlan(o.userId, { includeAttachments: true, token: o.token, lazy: true }));
        },
        writeContainer(sink, opts) {
            return withKey(async key => {
                const [{ buildBackupPlan, writeBackupRecords, fingerprintOfWritten, NEAR_ATTACHMENT_PART_BYTES }, { ContainerWriter }] = await Promise.all([import('../services/backupRecords'), import('./backupContainer')]);
                const now = opts.now ?? Date.now;
                const startedAt = now();
                // Lazy plan: the message records are serialised one at a time as they are written, never all at once (memory is bounded
                // by the largest record, not by the history). Attachments are cut into parts, never held whole.
                const plan = await buildBackupPlan(o.userId, { includeAttachments: opts.includeAttachments, token: o.token, lazy: true });
                const totalMessages = plan.records.reduce((n, r) => n + (r.messages ?? 0), 0);
                let messages = 0; let attachments = 0;
                const report = (): void => opts.onProgress?.({ messages, totalMessages, attachments, totalAttachments: plan.attachmentIds.length });
                report();
                const writer = await ContainerWriter.createRaw(key, sink);
                const budget = opts.attachmentBudgetMs ?? NEAR_ATTACHMENT_BUDGET_MS;
                let lastReport = 0;
                const result = await writeBackupRecords(plan, { fresh: writer }, {
                    token: o.token,
                    prefetch: NEAR_SEND_PREFETCH,
                    splitAttachmentBytes: NEAR_ATTACHMENT_PART_BYTES,
                    attachmentsOutOfTime: () => now() - startedAt > budget,
                    onRecord: spec => {
                        messages += spec.messages ?? 0;
                        if (spec.id.startsWith('att:')) attachments++;
                        const t = now();
                        if (t - lastReport >= 250) { lastReport = t; report(); }
                    },
                });
                report();
                // The channel keys ride along (utils/nearKeys.ts): a new computer is keyed the moment the history lands.
                const keysRec = await (await import('./nearKeys')).exportKeysRecord(o.userId);
                if (keysRec) await writer.addJson((await import('./nearKeys')).KEYS_RECORD_ID, keysRec);
                await writer.finish({ userId: o.userId, fingerprint: await fingerprintOfWritten(plan, result) });
                return { attachmentsLeftOut: plan.attachmentIds.length - result.attachmentsWritten };
            });
        },
        importContainer(source) {
            return withKey(async key => {
                const [{ applyBackupContainer }, { openContainer }] = await Promise.all([import('../services/backupRecords'), import('./backupContainer')]);
                const container = await openContainer(source, { rawKey: key });
                await installKeysFrom(container.index.records, id => container.readJson(id), o.userId);
                const r = await applyBackupContainer(o.userId, container, undefined, { merge: true });
                return { messages: 0, attachments: r.attachmentsApplied, attachmentsIncomplete: r.attachmentsIncomplete };
            });
        },
        importPartial(source, _size, ranges) {
            return withKey(async key => {
                const [{ applyBackupContainer }, { openContainer }] = await Promise.all([import('../services/backupRecords'), import('./backupContainer')]);
                const container = await openContainer(source, { rawKey: key });
                const held = container.index.records.filter(r => recordIsHeld(r, ranges));
                // `meta` is read first by the importer: without it nothing can be applied.
                if (!held.some(r => r.id === 'meta')) return { messages: 0, attachments: 0 };
                // Only the records that arrived; the rest of the index is not offered to the importer, so a record that did not
                // arrive is never read (it would be zeros) and is never counted as applied.
                const partial = { ...container, index: { ...container.index, records: held } };
                await installKeysFrom(held, id => container.readJson(id), o.userId);
                const r = await applyBackupContainer(o.userId, partial, undefined, { merge: true });
                return { messages: 0, attachments: r.attachmentsApplied, attachmentsIncomplete: r.attachmentsIncomplete };
            });
        },
    };
}
