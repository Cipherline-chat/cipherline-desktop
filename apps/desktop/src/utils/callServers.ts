/**
 * Multi-city call servers, client side.
 *
 *  - `callServerHeaders(url)`: on call start / join, tells the API which cities THIS build can connect to
 *    (`x-call-servers`) and which one measured nearest (`x-call-region`). The API decides; an older build sends
 *    neither and always gets St. Louis. The server switch (CALL_SERVERS_ENABLED) is OFF until the owner turns it on,
 *    and ships AFTER this build is out, so shipping this changes nothing by itself.
 *  - `startCallServerProbe()`: while idle, measures round-trip time to each city and remembers the nearest.
 *    Only the city NAME ever leaves the device; no address, no timings.
 */

/** Cities this build may connect to. Must equal electron/call-server-hosts.ts (pinned by callServers.test.ts). */
import { t } from '../i18n';
export const CALL_SERVER_HOSTS: Record<string, string> = {
    nyc: 'rtc-nyc.cipherline.chat',
    la: 'rtc-la.cipherline.chat',
    eu: 'rtc-eu.cipherline.chat',
    chi: 'rtc-chi.cipherline.chat',
};
/** St. Louis, the default and always-allowed server. */
const DEFAULT_ID = 'stl';
const DEFAULT_HOST = 'rtc.cipherline.chat';

/**
 * Friendly names shown when you hover your ping in a call ("which call server am I on?").
 * Scheme: CL-<Region>-<NN>. Region is where in the network the server sits (Central, East, West, EU), NN numbers
 * servers within a region (a second New York box would be CL-East-02). Full table + rules:
 * docs/infra/call-server-names.md. Keyed by the same city id the API and headers use.
 */
export interface CallServerLabel {
    /** Friendly server name, e.g. "CL-East-01". */
    name: string;
    /** City the server is in, e.g. "New York". */
    city: string;
}
export const CALL_SERVER_LABELS: Record<string, CallServerLabel> = {
    // "Central US", not a city: the core moves from St. Louis to Chicago, and a shipped build must be right both before and after.
    stl: { name: 'CL-Central-01', city: 'Central US' },
    nyc: { name: 'CL-East-01', city: 'New York' },
    la: { name: 'CL-West-01', city: 'Los Angeles' },
    eu: { name: 'CL-EU-01', city: 'Strasbourg' },
    // The new core box, reachable by its own name until it takes over rtc.cipherline.chat.
    chi: { name: 'CL-Central-02', city: 'Chicago' },
};

/**
 * Which call server a LiveKit URL points at, for display only. Matches on the exact host (never a pattern), so an
 * unexpected host is shown as itself rather than wearing one of our names. Returns null for no/garbled URL.
 */
export function describeCallServer(url: string | null | undefined): CallServerLabel | null {
    if (!url) return null;
    let host: string;
    let secure: boolean;
    try { const u = new URL(url); host = u.hostname.toLowerCase(); secure = u.protocol === 'wss:' || u.protocol === 'https:'; } catch { return null; }
    if (!host) return null;
    if (host === DEFAULT_HOST) return CALL_SERVER_LABELS[DEFAULT_ID];
    for (const [id, h] of Object.entries(CALL_SERVER_HOSTS)) {
        if (host === h) return CALL_SERVER_LABELS[id] ?? null;
    }
    // Every real call server is wss://. Plain ws:// is only ever the dev box's own LiveKit (ws://<dev host>:7880).
    if (!secure) return { name: t('Local dev server'), city: host };
    return { name: host, city: '' };
}

/** St. Louis wins unless a city is clearly closer: staying on the proven server beats a few ms. */
export const DEFAULT_PREFERENCE_MS = 12;
const SAMPLES = 3;
const PROBE_TIMEOUT_MS = 2500;
const REMEASURE_MS = 10 * 60_000;
/** After the network changes (Wi-Fi, cable, many VPNs), wait for it to settle before measuring. */
const NETWORK_CHANGE_DELAY_MS = 5_000;
const FIRST_PROBE_DELAY_MS = 60_000;

let nearest: string | undefined;

export function getNearestCallRegion(): string | undefined { return nearest; }
/** Test seam. */
export function _setNearestCallRegion(id: string | undefined): void { nearest = id; }

/** Pure: pick the nearest city from measured RTTs (ms; missing/NaN = unreachable). */
export function pickNearest(rtt: Record<string, number | undefined>): string | undefined {
    const ok = Object.entries(rtt).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)) as Array<[string, number]>;
    if (ok.length === 0) return undefined;
    ok.sort((a, b) => a[1] - b[1]);
    const [bestId, bestMs] = ok[0];
    const def = rtt[DEFAULT_ID];
    if (bestId !== DEFAULT_ID && typeof def === 'number' && def - bestMs < DEFAULT_PREFERENCE_MS) return DEFAULT_ID;
    return bestId;
}

// The last form is starting a Calls-channel call (`/huddles/:hid/calls`); joining one already matches.
const START_OR_JOIN = /(\/calls\/(start|[0-9a-f-]{8,64}\/(join|fallback_sfu))|\/huddles\/[0-9a-f-]{8,64}\/calls)(\?.*)?$/i;

/** Headers to add to a request to `url` (empty for anything that is not a call start / join). */
export function callServerHeaders(url: string | undefined): Record<string, string> {
    if (!url || !START_OR_JOIN.test(url)) return {};
    const h: Record<string, string> = { 'x-call-servers': Object.keys(CALL_SERVER_HOSTS).join(',') };
    if (nearest) h['x-call-region'] = nearest;
    return h;
}

async function timeOne(host: string): Promise<number | undefined> {
    const best: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
        const t0 = performance.now();
        try {
            // no-cors: we only need "an answer came back" and how long it took; the body is never read.
            await fetch(`https://${host}/?rtt=${i}`, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
            best.push(performance.now() - t0);
        } catch { /* unreachable from here: leave it out */ }
    }
    // First sample pays DNS + TLS; the minimum of the rest is the nearest thing to a real round trip.
    return best.length > 1 ? Math.min(...best.slice(1)) : best[0];
}

export async function measureCallRegions(): Promise<string | undefined> {
    const hosts: Record<string, string> = { [DEFAULT_ID]: DEFAULT_HOST, ...CALL_SERVER_HOSTS };
    const rtt: Record<string, number | undefined> = {};
    await Promise.all(Object.entries(hosts).map(async ([id, host]) => { rtt[id] = await timeOne(host); }));
    const pick = pickNearest(rtt);
    // A failed measurement (offline) keeps the previous answer rather than forgetting it.
    if (pick) nearest = pick;
    return nearest;
}

let started = false;
/** Idempotent. Measures shortly after boot, then every 10 min (skipping while hidden) and after a network change. */
export function startCallServerProbe(): void {
    if (started || typeof window === 'undefined') return;
    started = true;
    const run = () => { if (!document.hidden) void measureCallRegions().catch(() => undefined); };
    setTimeout(() => { run(); setInterval(run, REMEASURE_MS); }, FIRST_PROBE_DELAY_MS);
    let pending: ReturnType<typeof setTimeout> | undefined;
    const networkChanged = () => {
        clearTimeout(pending);
        // Measured even while hidden: the next thing this device does may be answering or starting a call.
        pending = setTimeout(() => { void measureCallRegions().catch(() => undefined); }, NETWORK_CHANGE_DELAY_MS);
    };
    window.addEventListener('online', networkChanged);
    (navigator as Navigator & { connection?: EventTarget }).connection?.addEventListener('change', networkChanged);
}
