/**
 * Diagnostic report builder — ONE entry point (buildDiagnosticReport) that
 * turns already-gathered inputs into the exact schema-1 body the user will
 * preview, save or send (reportTypes.ts).
 *
 * Pure: no IPC, no DOM, no clock — `collect.ts` gathers the live inputs and
 * passes `now`. That is what lets bundle.test.ts plant identities in every
 * input and grep the result.
 *
 * Order of operations (it matters):
 *   1. Assemble the RAW payload for the category (the matrix below), capping
 *      row / sample / error counts, newest kept.
 *   2. Drop sensitive terms that collide with the report's own structured
 *      values (sensitiveTerms.ts filterTermsAgainstStructured — a friend
 *      called "video" must not turn `kind: 'video'` into `<name>`).
 *   3. scrubDeep(raw, scrubber, …, DIAGNOSTIC_VERBATIM_KEYS) — every string
 *      in the payload goes through the scrubber; verbatim keys must match
 *      their strict patterns. The description goes through scrubber.text().
 *   4. Fit DIAGNOSTIC_LIMITS.maxPayloadBytes by dropping the OLDEST perf rows,
 *      then call events (down to 60), then WebRTC samples, then error stacks / errors — only ever removing
 *      already-scrubbed items, never adding anything.
 */
import { createScrubber, scrubDeep, DEFAULT_DEEP_LIMITS } from './scrub';
import { filterTermsAgainstStructured } from './sensitiveTerms';
import {
    DIAGNOSTIC_LIMITS, DIAGNOSTIC_VERBATIM_KEYS,
    type CallEvent, type CrashInfo, type DiagnosticCategory, type DiagnosticPayload, type DiagnosticReportBody,
    type DiagnosticTrigger, type EntitlementInfo, type PerfRow, type PreviousSession, type RecentError, type SystemInfo,
    type WebrtcSummary,
} from './reportTypes';
import type { CallEventInput } from './callEventsSource';
import type { NetTimingSnapshot } from '../netTiming';
import { REPORT_CONTEXT_KINDS } from '../callEventLog';
import type { ScreenShareOptions } from '../../components/ScreenSharePickerModal';
import * as i18n from '../../i18n';

// ── Category matrix ──────────────────────────────────────────────────────────

export type SettingsGroup = 'general' | 'screen_share' | 'call' | 'camera' | 'notifications';
export type SettingsValue = string | number | boolean | null;
export type SettingsSnapshot = Partial<Record<SettingsGroup, Record<string, SettingsValue>>>;

export interface CategorySpec {
    settings: SettingsGroup[];
    entitlement: boolean;
    webrtc: boolean;
    crash: boolean;
    recentErrors: boolean;
    /** The call engine's decision log (`call_events`). */
    callEvents: boolean;
    /** Newest perf-log rows included. */
    perfRows: number;
}

export const CATEGORY_SPEC: Record<DiagnosticCategory, CategorySpec> = {
    crash:         { settings: ['general'],                          entitlement: false, webrtc: false, crash: true,  recentErrors: true,  callEvents: false, perfRows: 150 },
    screen_share:  { settings: ['general', 'screen_share', 'call'],  entitlement: true,  webrtc: true,  crash: false, recentErrors: false, callEvents: true, perfRows: 60 },
    call_audio:    { settings: ['general', 'call'],                  entitlement: true,  webrtc: true,  crash: false, recentErrors: false, callEvents: true, perfRows: 60 },
    video_camera:  { settings: ['general', 'camera', 'call'],        entitlement: true,  webrtc: true,  crash: false, recentErrors: false, callEvents: true, perfRows: 60 },
    performance:   { settings: ['general', 'screen_share'],          entitlement: false, webrtc: false, crash: false, recentErrors: true,  callEvents: true, perfRows: DIAGNOSTIC_LIMITS.maxPerfRows },
    notifications: { settings: ['general', 'notifications'],         entitlement: false, webrtc: false, crash: false, recentErrors: false, callEvents: false, perfRows: 60 },
    other:         { settings: ['general'],                          entitlement: false, webrtc: false, crash: false, recentErrors: false, callEvents: false, perfRows: 60 },
};

/** Plain-language "What's collected" lines for the Details step. */
export function describeCollection(category: DiagnosticCategory): string[] {
    const spec = CATEGORY_SPEC[category];
    const lines = ['App version, OS, CPU, memory, GPU model ids and driver, display sizes and refresh rates'];
    const groups = spec.settings.filter(g => g !== 'general');
    const label: Record<SettingsGroup, string> = {
        general: '', screen_share: 'screen-share settings (frame rate, resolution, codec, capture method)',
        call: 'call audio settings (noise suppression, gain, how many audio devices — never their names)',
        camera: 'camera settings (how many cameras — never their names)',
        notifications: 'notification settings and OS permission (on/off values only — never your keywords)',
    };
    lines.push(groups.length ? `Your ${groups.map(g => label[g]).join('; ')}` : 'Hardware acceleration on or off');
    lines.push(i18n.t('Whether this device’s stored data loaded (a status word and, if it failed, the step and error type — never file paths or contents)'));
    lines.push(i18n.t('Whether your last backup and restore worked and, if not, which step stopped and the error type (never folder or file names, or contents)'));
    lines.push(i18n.t('How push to talk is set up: on or off, which key or mouse button (e.g. “numpad1”, “mouse4”) and whether it works while another app is focused'));
    if (spec.entitlement) lines.push(i18n.t('Your plan’s limits (e.g. the highest screen-share frame rate you can pick)'));
    if (spec.webrtc) lines.push(i18n.t('Call quality numbers from the last ~2 minutes of your current or most recent call: frame rates, resolution, codec and encoder, bitrate, packet loss, round-trip time — tracks are labelled “screen-1”, “remote-video-1”, never with who they belong to'));
    if (spec.crash) lines.push(i18n.t('The crash: which process, Electron’s reason code and exit code, and the error name, message and stack with personal details removed'));
    if (spec.recentErrors) lines.push(i18n.t('Up to {maxRecentErrors} recent app errors, with personal details removed', { maxRecentErrors: DIAGNOSTIC_LIMITS.maxRecentErrors }));
    if (spec.callEvents) lines.push(i18n.t('The last {maxCallEvents} call events: what the call engine decided (connection type and whether a relay was used, codec choices and fallbacks, quality-limit changes, freezes) — with tracks labelled “self-camera”, “remote-video-1” or “remote-share-1” (a shared screen), never who they belong to', { maxCallEvents: DIAGNOSTIC_LIMITS.maxCallEvents }));
    lines.push(i18n.t('How long this session’s requests to our servers took, grouped by kind of request (for example “GET servers/:id/channels: 12 requests, median 180 ms”), the 10 slowest, and how long the live connection took to open — never who, which server or channel, or any content'));
    lines.push(i18n.t('The last {perfRows} Performance log rows (freezes, window and power events, CPU and memory use)', { perfRows: spec.perfRows }));
    if (spec.crash) lines.push(i18n.t('If the app closed unexpectedly: the last ~50 Performance log rows of the session that ended, whether a call, screen share or camera was live, and when that session started and was last seen running'));
    return lines;
}

/**
 * Highest screen-share fps this account may pick. The picker
 * (ScreenSharePickerModal) offers 15 / 30 / 60 / 90 to everyone who can share
 * at all; screen sharing itself is gated on `canPublishVideo` (Pro or trial —
 * ControlBar routes a free account to the upgrade sheet, and the LiveKit token
 * allows audio only). So the ceiling is 90 when canPublishVideo, else 0. The
 * annotation pins 90 to the picker's own frameRate union: if the top choice
 * ever changes, this stops compiling instead of silently reporting a stale 90.
 */
export const TOP_SCREEN_SHARE_FPS: ScreenShareOptions['frameRate'] = 90;
export function maxScreenShareFps(canPublishVideo: boolean): number {
    return canPublishVideo ? TOP_SCREEN_SHARE_FPS : 0;
}

// ── Inputs ───────────────────────────────────────────────────────────────────

export interface PerfLogInput { at: number; source: PerfRow['source']; ms: number; activity: string }
export type { CallEventInput } from './callEventsSource';
export interface RecentErrorInput { at: number; kind: RecentError['kind']; name?: string; message: string; stack?: string }

/** Rows of the dead session kept in a report. */
export const PREVIOUS_SESSION_MAX_ROWS = 70;
/** Newest local-transfer trail rows (`near:*`) always kept in `perf_log`, beyond the category's row cap. */
export const NEAR_TRAIL_MAX_ROWS = 40;

/** Endpoint rows kept in `net_timing` (the snapshot is sorted worst-first). */
const NET_TIMING_MAX_ENDPOINTS = 40;

export interface BundleInput {
    category: DiagnosticCategory;
    trigger: DiagnosticTrigger;
    /** ms since epoch — becomes `generated_at`; every `t_s` is relative to it. */
    now: number;
    description?: string;
    replyEmail?: string;
    system: SystemInfo;
    settings: SettingsSnapshot;
    entitlement?: { isPaid: boolean; canPublishVideo: boolean; maxUploadBytes: number } | null;
    /** Any order; newest are kept. */
    perfLog?: readonly PerfLogInput[];
    /** utils/netTiming.ts snapshot (already pattern-only). */
    netTiming?: NetTimingSnapshot | null;
    webrtc?: WebrtcSummary | null;
    crash?: CrashInfo | null;
    /** Main's record of the session that died (pending-crash entry); used for `unclean_exit` only. */
    previousSession?: PreviousSession | null;
    /** Main's counts of unclean exits it did not offer (`diagGetSuppressedUnclean`), crash-category reports only. */
    suppressedUnclean?: Readonly<Record<string, number>> | null;
    recentErrors?: readonly RecentErrorInput[];
    /** The call engine's event log (callEventsSource.ts). Any order; newest are kept. */
    callEvents?: readonly CallEventInput[];
    /**
     * Share-context events pinned past the ring (callEventLog PINNED_KINDS): merged
     * into `call_events`, minus any the ring still holds, at most MAX_PINNED_IN_REPORT.
     */
    pinnedCallEvents?: readonly CallEventInput[];
    /** Report-time 1 s samples of the active shares (shareSnapshot.ts); at most MAX_SNAPSHOT_IN_REPORT kept. */
    snapshotCallEvents?: readonly CallEventInput[];
    scrub: { sensitiveTerms: readonly string[]; homeDir?: string };
}

export interface BuiltReport {
    body: DiagnosticReportBody;
    /** UTF-8 bytes of JSON.stringify(body.payload). */
    payloadBytes: number;
    /** UTF-8 bytes of JSON.stringify(body) — what is uploaded. */
    bodyBytes: number;
    /** Sections that were trimmed to fit the size limit. */
    trimmed: string[];
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const SUPPRESSED_UNCLEAN_KEYS: readonly string[] = ['installer_replaced', 'os_restart', 'external_kill_suspected'];
/** Known class names only, counts as small positive integers; null when nothing is left. */
export function sanitizeSuppressedUnclean(v: unknown): Record<string, number> | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out: Record<string, number> = {};
    for (const k of SUPPRESSED_UNCLEAN_KEYS) {
        const n = (v as Record<string, unknown>)[k];
        if (typeof n === 'number' && Number.isInteger(n) && n > 0) out[k] = Math.min(n, 999);
    }
    return Object.keys(out).length ? out : null;
}

const KEY_OK = /^[a-z][a-z0-9_]{0,63}$/;
const EMAIL_OK = /^[^\s@<>()[\]\\,;:"]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const tS = (at: number, now: number) => Math.round(((at - now) / 1000) * 10) / 10;
const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

function flattenSettings(snapshot: SettingsSnapshot, groups: readonly SettingsGroup[]): Record<string, SettingsValue> {
    const out: Record<string, SettingsValue> = {};
    for (const g of groups) {
        for (const [k, v] of Object.entries(snapshot[g] ?? {})) {
            if (!KEY_OK.test(k) || k in out) continue;
            if (v === null || typeof v === 'boolean') out[k] = v;
            else if (typeof v === 'number') { if (Number.isFinite(v)) out[k] = v; }
            else if (typeof v === 'string') out[k] = v.slice(0, 64);
            // objects / arrays are not settings — dropped, never stringified
        }
    }
    return out;
}

const CALL_EVENT_NAME_RE = DIAGNOSTIC_VERBATIM_KEYS.event;
const CALL_EVENT_DETAIL_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
/**
 * `detail` string values that are plain technical vocabulary (ICE types,
 * codecs, limitation reasons, …). Only these join the "structured strings"
 * that suppress colliding sensitive terms — so a friend called "relay" does not
 * turn `type: relay` into `<name>`. Every other `detail` string stays subject to
 * every term: the producer is not trusted to keep an identity out of it.
 */
const CALL_EVENT_VOCAB = /^(?:relay|host|srflx|prflx|udp|tcp|tls|none|cpu|bandwidth|other|vp8|vp9|av1|h\.?26[45]|hevc|opus|red|simulcast|svc|true|false|auto|hardware|software|accepted|declined|offered|ignored|camera|screen|video|audio|mic)$/i;

/**
 * Validate, order, cap and shape the call-event log: newest
 * DIAGNOSTIC_LIMITS.maxCallEvents kept; an event whose name is not a snake_case
 * identifier is dropped whole; `detail` keeps only short scalars (boolean,
 * finite number, string ≤ maxCallEventDetailChars) under identifier keys, at
 * most maxCallEventDetailKeys of them — nested values are dropped, never
 * stringified. Strings are scrubbed afterwards by scrubDeep, like everything else.
 */
export function shapeCallEvents(input: readonly CallEventInput[] | undefined, now: number, limit: number = DIAGNOSTIC_LIMITS.maxCallEvents): CallEvent[] {
    const ok = (input ?? []).filter(e => e && typeof e.t === 'number' && Number.isFinite(e.t)
        && typeof e.kind === 'string' && CALL_EVENT_NAME_RE.test(e.kind));
    const kept = limit > 0 ? [...ok].sort((a, b) => a.t - b.t).slice(-limit) : [];
    return kept.map(e => {
        const detail: Record<string, string | number | boolean> = {};
        let n = 0;
        if (e.detail && typeof e.detail === 'object' && !Array.isArray(e.detail)) {
            for (const [k, v] of Object.entries(e.detail)) {
                if (n >= DIAGNOSTIC_LIMITS.maxCallEventDetailKeys) break;
                if (!CALL_EVENT_DETAIL_KEY_RE.test(k)) continue;
                if (typeof v === 'boolean') detail[k] = v;
                else if (typeof v === 'number') { if (!Number.isFinite(v)) continue; detail[k] = Math.round(v * 1000) / 1000; }
                else if (typeof v === 'string') { if (v.length === 0 || v.length > DIAGNOSTIC_LIMITS.maxCallEventDetailChars) continue; detail[k] = v; }
                else continue;
                n++;
            }
        }
        return { t_s: tS(e.t, now), event: e.kind, ...(n > 0 ? { detail } : {}) };
    });
}

export const MAX_PINNED_IN_REPORT = 40;
export const MAX_SNAPSHOT_IN_REPORT = 30;

/**
 * `call_events` = the ring (newest first-class), plus the share-context events that
 * rotated out of it, plus the report-time share snapshot - never more than
 * maxCallEvents in all (the API truncates to the newest 300, which would eat the
 * old context first). Pinned events the ring still holds are not duplicated
 * (matched on t + kind); a ring entry that the cap cuts does not count as held.
 */
export function mergeCallEvents(input: Pick<BundleInput, 'callEvents' | 'pinnedCallEvents' | 'snapshotCallEvents'>, now: number): CallEvent[] {
    const max = DIAGNOSTIC_LIMITS.maxCallEvents;
    const snap = shapeCallEvents(input.snapshotCallEvents, now, MAX_SNAPSHOT_IN_REPORT);
    const pinnedAll = shapeCallEvents(input.pinnedCallEvents, now, MAX_PINNED_IN_REPORT);
    const ring = shapeCallEvents(input.callEvents, now, max - snap.length - pinnedAll.length);
    const held = new Set(ring.map(e => `${e.t_s}|${e.event}`));
    const pinned = pinnedAll.filter(e => !held.has(`${e.t_s}|${e.event}`));
    return [...pinned, ...ring, ...snap].map((e, i) => ({ e, i })).sort((a, b) => a.e.t_s - b.e.t_s || a.i - b.i).map(x => x.e);
}

/** Every string in the raw payload that our code or the OS produced (not free text). */
function structuredStrings(raw: DiagnosticPayload): string[] {
    const out = new Set<string>();
    const freeText = new Set(['message', 'stack']);
    const walk = (v: unknown, key: string | null): void => {
        if (key === 'detail' && v && typeof v === 'object') {
            // call_events[].detail is producer-supplied: only plain vocabulary counts as structured.
            for (const x of Object.values(v)) if (typeof x === 'string' && CALL_EVENT_VOCAB.test(x)) out.add(x);
            return;
        }
        if (typeof v === 'string') { if (!key || !freeText.has(key)) out.add(v); return; }
        if (Array.isArray(v)) { for (const x of v) walk(x, null); return; }
        if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
    };
    walk(raw, null);
    return [...out];
}

// ── The builder ──────────────────────────────────────────────────────────────

export function buildDiagnosticReport(input: BundleInput): BuiltReport {
    const spec = CATEGORY_SPEC[input.category];
    const now = input.now;

    const raw: DiagnosticPayload = {
        generated_at: new Date(now).toISOString(),
        trigger: input.trigger,
        system: input.system,
        settings: flattenSettings(input.settings, spec.settings),
    };

    if (spec.entitlement && input.entitlement) {
        const e: EntitlementInfo = {
            is_paid: input.entitlement.isPaid,
            can_publish_video: input.entitlement.canPublishVideo,
            max_screen_share_fps: maxScreenShareFps(input.entitlement.canPublishVideo),
            max_upload_mb: Math.round(input.entitlement.maxUploadBytes / (1024 * 1024)),
        };
        raw.entitlement = e;
    }

    const perfAll = [...(input.perfLog ?? [])].filter(r => Number.isFinite(r.at)).sort((a, b) => a.at - b.at);
    // The newest rows of any kind, plus the newest local-transfer trail (`near:*`, see electron/near-diag.ts) that those did not cover:
    // a category with 60 rows would otherwise show only the periodic metrics and window focus events a minute after a failed transfer.
    const perfNewest = perfAll.slice(-Math.min(spec.perfRows, DIAGNOSTIC_LIMITS.maxPerfRows));
    const perfHave = new Set(perfNewest);
    const perfKept = [...perfAll.filter(r => r.activity.startsWith('near:') && !perfHave.has(r)).slice(-NEAR_TRAIL_MAX_ROWS), ...perfNewest];
    raw.perf_log = {
        total_rows: perfAll.length,
        rows: perfKept.map(r => ({ t_s: tS(r.at, now), source: r.source, ms: Math.round(r.ms), activity: r.activity })),
    };

    if (input.netTiming && input.netTiming.requests_total + input.netTiming.ws_connects > 0) {
        const n = input.netTiming;
        raw.net_timing = {
            ...n,
            endpoints: n.endpoints.slice(0, NET_TIMING_MAX_ENDPOINTS),
            slowest: n.slowest.slice(0, 10),
            ws: n.ws.slice(0, 12),
            opens: n.opens.slice(0, 3),
        };
    }

    if (spec.webrtc) {
        const w = input.webrtc ?? { call_active: false, samples: [] };
        raw.webrtc = { ...w, samples: w.samples.slice(-DIAGNOSTIC_LIMITS.maxWebrtcSamples) };
    }

    if (spec.callEvents) raw.call_events = mergeCallEvents(input, now);

    if (spec.crash && input.crash) raw.crash = { ...input.crash };

    // What the DEAD session was doing. Only for an unclean exit (incl. hung-exit); scrubbed below with the rest.
    const ps = input.previousSession;
    if (spec.crash && input.crash?.kind === 'unclean_exit' && ps && ps.rows.length + Object.keys(ps.state).length > 0) {
        raw.previous_session = {
            started_at: ps.started_at, last_written_at: ps.last_written_at, app_version: ps.app_version,
            state: { ...ps.state },
            rows: ps.rows.slice(-PREVIOUS_SESSION_MAX_ROWS).map(r => ({ t_s: r.t_s, source: r.source, ms: Math.round(r.ms), activity: r.activity })),
        };
    }

    if (spec.crash && input.suppressedUnclean) {
        const counts = sanitizeSuppressedUnclean(input.suppressedUnclean);
        if (counts) raw.suppressed_unclean = counts;
    }

    if (spec.recentErrors) {
        const errs = [...(input.recentErrors ?? [])].sort((a, b) => a.at - b.at).slice(-DIAGNOSTIC_LIMITS.maxRecentErrors);
        raw.recent_errors = errs.map(e => ({
            t_s: tS(e.at, now),
            kind: e.kind,
            ...(e.name ? { name: e.name } : {}),
            message: e.message,
            ...(e.stack ? { stack: e.stack } : {}),
        }));
    }

    // 2–3. Scrub.
    const terms = filterTermsAgainstStructured(input.scrub.sensitiveTerms, structuredStrings(raw));
    const scrubber = createScrubber({ sensitiveTerms: terms, homeDir: input.scrub.homeDir });
    const payload = scrubDeep(raw, scrubber, DEFAULT_DEEP_LIMITS, DIAGNOSTIC_VERBATIM_KEYS) as DiagnosticPayload;

    // 4. Fit.
    const trimmed = fitPayload(payload, DIAGNOSTIC_LIMITS.maxPayloadBytes);

    const description = input.description?.trim()
        ? scrubber.text(input.description.trim(), DIAGNOSTIC_LIMITS.maxDescriptionChars)
        : '';
    const reply = input.replyEmail?.trim() ?? '';

    const body: DiagnosticReportBody = {
        schema: 1,
        category: input.category,
        ...(description ? { description } : {}),
        ...(reply && reply.length <= DIAGNOSTIC_LIMITS.maxReplyEmailChars && EMAIL_OK.test(reply) ? { reply_email: reply } : {}),
        app_version: payload.system.app_version,
        platform: payload.system.platform,
        os_version: payload.system.os_version,
        payload,
    };
    return { body, payloadBytes: bytes(payload), bodyBytes: bytes(body), trimmed };
}

/** Is this a plausible reply address? (the UI validates before building) */
export function isValidReplyEmail(s: string): boolean {
    const t = s.trim();
    return t.length > 0 && t.length <= DIAGNOSTIC_LIMITS.maxReplyEmailChars && EMAIL_OK.test(t);
}

/**
 * Trim an already-scrubbed payload until it fits. Oldest first, in order of
 * how much each section is worth to a support engineer. Mutates; returns the
 * names of the sections it touched.
 */
export function fitPayload(p: DiagnosticPayload, max: number): string[] {
    const trimmed = new Set<string>();
    const over = () => bytes(p) > max;
    let guard = 0;
    while (over() && guard++ < 200) {
        if (p.perf_log && p.perf_log.rows.length > 20) {
            p.perf_log.rows = p.perf_log.rows.slice(Math.ceil(p.perf_log.rows.length / 2));
            trimmed.add('perf_log');
        } else if (p.previous_session && p.previous_session.rows.length > 15) {
            p.previous_session.rows = p.previous_session.rows.slice(Math.ceil(p.previous_session.rows.length / 2));
            trimmed.add('previous_session');
        } else if (p.net_timing && p.net_timing.endpoints.length > 8) {
            p.net_timing.endpoints = p.net_timing.endpoints.slice(0, Math.ceil(p.net_timing.endpoints.length / 2));
            trimmed.add('net_timing');
        } else if (p.call_events && p.call_events.length > 60 && p.call_events.some(e => !REPORT_CONTEXT_KINDS.has(e.event))) {
            // The share context (start / codec / decoder / display / snapshot) and the voice context
            // (voice_settings / mic_capture) are what make the rest readable: drop the oldest half of
            // everything ELSE first.
            const idx = p.call_events.flatMap((e, i) => (REPORT_CONTEXT_KINDS.has(e.event) ? [] : [i]));
            const drop = new Set(idx.slice(0, Math.ceil(idx.length / 2)));
            p.call_events = p.call_events.filter((_, i) => !drop.has(i));
            trimmed.add('call_events');
        } else if (p.webrtc && p.webrtc.samples.length > 6) {
            p.webrtc.samples = p.webrtc.samples.slice(Math.ceil(p.webrtc.samples.length / 2));
            trimmed.add('webrtc');
        } else if (p.recent_errors?.some(e => e.stack)) {
            p.recent_errors = p.recent_errors.map(e => { const c = { ...e }; delete c.stack; return c; });
            trimmed.add('recent_errors');
        } else if (p.webrtc?.samples.some(s => s.inbound.length > 2)) {
            p.webrtc.samples = p.webrtc.samples.map(s => ({ ...s, inbound: s.inbound.slice(0, 2) }));
            trimmed.add('webrtc');
        } else if (p.crash?.stack && p.crash.stack.length > 2000) {
            p.crash.stack = p.crash.stack.slice(0, 1999) + '…';
            trimmed.add('crash');
        } else if (p.recent_errors && p.recent_errors.length > 5) {
            p.recent_errors = p.recent_errors.slice(-5);
            trimmed.add('recent_errors');
        } else if (p.perf_log && p.perf_log.rows.length > 0) {
            p.perf_log.rows = p.perf_log.rows.slice(Math.ceil(p.perf_log.rows.length / 2));
            trimmed.add('perf_log');
        } else if (p.previous_session) {
            delete p.previous_session;
            trimmed.add('previous_session');
        } else if (p.webrtc && p.webrtc.samples.length > 0) {
            p.webrtc.samples = p.webrtc.samples.slice(1);
            trimmed.add('webrtc');
        } else if (p.call_events && p.call_events.length > 0) {
            p.call_events = p.call_events.slice(Math.ceil(p.call_events.length / 2));
            trimmed.add('call_events');
        } else if (p.net_timing) {
            delete p.net_timing;
            trimmed.add('net_timing');
        } else {
            break;
        }
    }
    return [...trimmed];
}

/** The exact text "Save to file" writes (pretty JSON of the same body). */
export function reportFileText(body: DiagnosticReportBody): string {
    return JSON.stringify(body, null, 2) + '\n';
}
