/**
 * Scheduled and recurring messages, client side (docs/plans/mod-automations-api.md section 7; moderation plan 6.4.4).
 *
 * The author's device encrypts every occurrence NOW (channelSeal.ts) and uploads the envelope with its `release_at`; the server stores ciphertext
 * only and posts it later. A recurring series keeps the next <= 12 occurrences queued and asks a manager's device to top it up
 * (`server:schedule_refill`): only a device that still holds the series' source card can seal more, so that card is kept on THIS device in
 * secureLocalStore (keyed by the scheduled/series id, classified in services/backupRegistry.ts). Without it the series is shown as
 * "needs a refill from the device that made it" and runs until its queue is empty.
 *
 * The seal, the store and the clock are injected so every path is unit-tested without Electron (scheduledMessages.test.ts).
 */
import axios from 'axios';
import { INFO_CARD_LIMITS, infoCardProblem, type InfoCard } from '@cipherline/shared';
import { apiUrl } from './apiPath';
import { sealChannelContent, type SealContext, type SealDeps, type SealedEnvelope } from './channelSeal';
import { fallbackText } from '../components/messageCard/infoCardModel';
import { refillTimes, type SchedList } from '../components/server/community/scheduleModel';
import { t } from '../i18n';

// ── The copy this device keeps ──────────────────────────────────────────────────────────────────────

export const SCHED_SRC_PREFIX = 'cipherline_sched_src_';
export const sourceKey = (userId: string, id: string): string => `${SCHED_SRC_PREFIX}${userId}_${id}`;

/** What this device needs to seal more of a message: the card and, for a series, its rhythm. Plain text of a card the author wrote on this device. */
export interface ScheduleSource { v: 1; kind: 'once' | 'series'; server_id: string; channel_id: string; card: InfoCard; cron?: string; tz?: string; saved_at: number }

export function parseSource(raw: string | null | undefined): ScheduleSource | null {
    if (!raw) return null;
    try {
        const o = JSON.parse(raw) as Partial<ScheduleSource>;
        if (!o || o.v !== 1 || (o.kind !== 'once' && o.kind !== 'series')) return null;
        if (typeof o.server_id !== 'string' || typeof o.channel_id !== 'string') return null;
        if (infoCardProblem(o.card) !== null) return null;
        if (o.kind === 'series' && (typeof o.cron !== 'string' || typeof o.tz !== 'string')) return null;
        return o as ScheduleSource;
    } catch { return null; }
}

export interface SourceStore { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }

/** The encrypted per-account store. Loaded lazily so importing this file never touches it. */
export async function defaultSourceStore(): Promise<SourceStore> {
    const { secureLocalStore } = await import('./secureLocalStore');
    await secureLocalStore.whenAccountReady();
    return { get: k => secureLocalStore.getItem(k), set: (k, v) => secureLocalStore.setItem(k, v), remove: k => secureLocalStore.removeItem(k) };
}

export interface SchedCtx extends SealContext { token: string }
export interface SchedDeps { seal?: SealDeps; store?: SourceStore; now?: () => Date; newId?: () => string }

const storeOf = async (d?: SchedDeps): Promise<SourceStore> => d?.store ?? defaultSourceStore();
const headers = (ctx: SchedCtx) => ({ headers: { Authorization: `Bearer ${ctx.token}` } });

/** A card message with its own id (every occurrence is a distinct message). */
export const contentOf = (card: InfoCard, id: string) => ({ client_msg_id: id, type: 'card' as const, card, fallback_text: fallbackText(card).slice(0, INFO_CARD_LIMITS.fallback) });

export interface OccurrenceBody { release_at: string; sender_device_id: string; epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string; franking_commitment_b64?: string }

export function occurrenceBody(env: SealedEnvelope, at: Date, deviceId: string): OccurrenceBody {
    return {
        release_at: at.toISOString(), sender_device_id: deviceId, epoch: env.epoch, nonce_b64: env.nonce_b64, ciphertext_b64: env.ciphertext_b64, signature_b64: env.signature_b64,
        ...(env.commitment_b64 ? { franking_commitment_b64: env.commitment_b64 } : {}),
    };
}

/** Seal one message per time, one after another (the channel key ratchet is not for parallel use). */
export async function sealOccurrences(card: InfoCard, channelId: string, times: readonly Date[], ctx: SchedCtx, deps?: SchedDeps): Promise<OccurrenceBody[]> {
    const out: OccurrenceBody[] = [];
    for (const at of times) {
        const env = await sealChannelContent(contentOf(card, (deps?.newId ?? (() => crypto.randomUUID()))()), channelId, ctx, deps?.seal);
        out.push(occurrenceBody(env, at, ctx.deviceId));
    }
    return out;
}

export interface Created { id: string; kept: boolean }

/** Keep the source on this device. False when the store refused (the message is still scheduled; this device just cannot top it up or move it). */
async function keep(ctx: SchedCtx, id: string, src: ScheduleSource, deps?: SchedDeps): Promise<boolean> {
    try { (await storeOf(deps)).set(sourceKey(ctx.userId, id), JSON.stringify(src)); return true; } catch { return false; }
}

export async function scheduleOnce(serverId: string, channelId: string, card: InfoCard, at: Date, ctx: SchedCtx, deps?: SchedDeps): Promise<Created> {
    const occ = await sealOccurrences(card, channelId, [at], ctx, deps);
    const r = await axios.post(apiUrl`/servers/${serverId}/scheduled-messages`, { channel_id: channelId, occurrences: occ }, headers(ctx));
    const id = String(r.data?.ids?.[0] ?? '');
    const kept = id ? await keep(ctx, id, { v: 1, kind: 'once', server_id: serverId, channel_id: channelId, card, saved_at: (deps?.now ?? (() => new Date()))().getTime() }, deps) : false;
    return { id, kept };
}

export async function scheduleSeries(serverId: string, channelId: string, card: InfoCard, cron: string, tz: string, times: readonly Date[], ctx: SchedCtx, deps?: SchedDeps): Promise<Created> {
    const occ = await sealOccurrences(card, channelId, times, ctx, deps);
    const r = await axios.post(apiUrl`/servers/${serverId}/scheduled-messages`, { channel_id: channelId, occurrences: occ, series: { cron, tz } }, headers(ctx));
    const id = String(r.data?.series_id ?? '');
    const kept = id ? await keep(ctx, id, { v: 1, kind: 'series', server_id: serverId, channel_id: channelId, card, cron, tz, saved_at: (deps?.now ?? (() => new Date()))().getTime() }, deps) : false;
    return { id, kept };
}

export async function listScheduled(serverId: string, token: string): Promise<SchedList> {
    const r = await axios.get(apiUrl`/servers/${serverId}/scheduled-messages`, { headers: { Authorization: `Bearer ${token}` } });
    const d = (r.data ?? {}) as Partial<SchedList>;
    return { pending_migration: d.pending_migration === true, messages: Array.isArray(d.messages) ? d.messages : [], series: Array.isArray(d.series) ? d.series : [], ...(typeof d.refill_below === 'number' ? { refill_below: d.refill_below } : {}) };
}

export async function cancelScheduled(serverId: string, id: string, ctx: SchedCtx, deps?: SchedDeps): Promise<void> {
    await axios.delete(apiUrl`/servers/${serverId}/scheduled-messages/${id}`, headers(ctx));
    try { (await storeOf(deps)).remove(sourceKey(ctx.userId, id)); } catch { /* a stale local copy is harmless */ }
}
export async function cancelSeries(serverId: string, seriesId: string, ctx: SchedCtx, deps?: SchedDeps): Promise<void> {
    await axios.delete(apiUrl`/servers/${serverId}/scheduled-messages/series/${seriesId}`, headers(ctx));
    try { (await storeOf(deps)).remove(sourceKey(ctx.userId, seriesId)); } catch { /* a stale local copy is harmless */ }
}

/** Move a one-time message: seal it again (the server needs a whole new envelope) and send the new time. Needs this device's copy. */
export async function moveOnce(serverId: string, id: string, at: Date, ctx: SchedCtx, deps?: SchedDeps): Promise<'moved' | 'no_source'> {
    const src = parseSource((await storeOf(deps)).get(sourceKey(ctx.userId, id)));
    if (!src || src.kind !== 'once') return 'no_source';
    const [occ] = await sealOccurrences(src.card, src.channel_id, [at], ctx, deps);
    await axios.put(apiUrl`/servers/${serverId}/scheduled-messages/${id}`, occ, headers(ctx));
    return 'moved';
}

// ── Refill ──────────────────────────────────────────────────────────────────────────────────────────

export type RefillResult =
    | { status: 'refilled'; added: number }
    | { status: 'full' }
    /** This device never held (or lost) the card, so it cannot seal more. Nothing to retry. */
    | { status: 'no_source' }
    | { status: 'gone' }
    | { status: 'forbidden' }
    | { status: 'error'; message: string };

/**
 * Top one series back up to a full queue. Safe to repeat: the times come from the SERVER's current queue, and the server skips a time it already holds,
 * so a retry after a lost answer adds nothing twice.
 */
export async function refillSeries(serverId: string, seriesId: string, ctx: SchedCtx, deps?: SchedDeps): Promise<RefillResult> {
    try {
        const src = parseSource((await storeOf(deps)).get(sourceKey(ctx.userId, seriesId)));
        if (!src || src.kind !== 'series' || !src.cron || !src.tz) return { status: 'no_source' };
        const list = await listScheduled(serverId, ctx.token);
        const row = list.series.find(s => s.id === seriesId);
        if (!row) return { status: 'gone' };
        const pending = list.messages.filter(m => m.series_id === seriesId && m.status === 'pending').map(m => new Date(m.release_at));
        const times = refillTimes({ cron: row.cron, tz: row.tz }, pending, (deps?.now ?? (() => new Date()))());
        if (!times.length) return { status: 'full' };
        const occ = await sealOccurrences(src.card, src.channel_id, times, ctx, deps);
        await axios.post(apiUrl`/servers/${serverId}/scheduled-messages/series/${seriesId}/refill`, { occurrences: occ }, headers(ctx));
        return { status: 'refilled', added: occ.length };
    } catch (e) {
        const st = (e as { response?: { status?: number } })?.response?.status;
        if (st === 403) return { status: 'forbidden' };
        if (st === 404) return { status: 'gone' };
        return { status: 'error', message: e instanceof Error ? e.message : t('refill failed') };
    }
}

/** Waits before retry n (0-based) after a failed refill; after the last one it gives up until the next `server:schedule_refill` event. */
export const REFILL_BACKOFF_MS: readonly number[] = [5_000, 30_000, 2 * 60_000, 10 * 60_000];

export interface RefillRunner { request(serverId: string, seriesId: string): Promise<RefillResult>; dispose(): void; inFlight(): number }

/**
 * One refill per series at a time. A second request while one runs joins it. A failed one retries on the backoff above; a fresh request while a
 * retry is waiting runs straight away (the server just told us again that it is low). `no_source`, `forbidden`, `gone` and `full` never retry.
 */
export function createRefillRunner(
    run: (serverId: string, seriesId: string) => Promise<RefillResult>,
    timers: { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void } = { set: (fn, ms) => setTimeout(fn, ms), clear: h => clearTimeout(h as ReturnType<typeof setTimeout>) },
    backoff: readonly number[] = REFILL_BACKOFF_MS,
    onResult?: (serverId: string, seriesId: string, r: RefillResult) => void,
): RefillRunner {
    const flights = new Map<string, Promise<RefillResult>>();
    const waiting = new Map<string, unknown>();
    const attempts = new Map<string, number>();
    let disposed = false;
    const key = (s: string, id: string) => `${s}:${id}`;

    const request = (serverId: string, seriesId: string): Promise<RefillResult> => {
        const k = key(serverId, seriesId);
        const running = flights.get(k);
        if (running) return running;
        const w = waiting.get(k);
        if (w !== undefined) { timers.clear(w); waiting.delete(k); }
        const p = run(serverId, seriesId).catch((e): RefillResult => ({ status: 'error', message: e instanceof Error ? e.message : t('refill failed') })).then(r => {
            flights.delete(k);
            if (r.status === 'error') {
                const n = attempts.get(k) ?? 0;
                if (!disposed && n < backoff.length) {
                    attempts.set(k, n + 1);
                    waiting.set(k, timers.set(() => { waiting.delete(k); void request(serverId, seriesId); }, backoff[n]));
                }
            } else attempts.delete(k);
            onResult?.(serverId, seriesId, r);
            return r;
        });
        flights.set(k, p);
        return p;
    };
    return {
        request,
        inFlight: () => flights.size,
        dispose() { disposed = true; for (const w of waiting.values()) timers.clear(w); waiting.clear(); },
    };
}
