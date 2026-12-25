import axios from 'axios';
import { APP_VERSION, API_BASE } from '../constants';
import { initNetTiming } from './netTiming';
import { miniappsHost } from '../miniapps/host';
import { MINIAPPS_FEATURE_HEADER, MINIAPPS_FEATURE_VALUE } from '../miniapps/contract';
import { publishProofHeaders } from './publishProof';
import { callServerHeaders, ensureFreshRegionForStart, startCallServerProbe } from './callServers';
import { dispatchSuspended, dispatchUpgradeRequired, isSuspendedResponse, toNotice } from './clientControl';

/**
 * Side-effect module. Imported once from `main.tsx` before any component
 * renders so every axios call — including the ones scattered across
 * components — inherits the version header + 426 handler.
 *
 * We do NOT refactor every call site to a shared client: `axios.defaults`
 * + a global interceptor covers 100% of existing usage with zero churn.
 */

// Every request out of the renderer advertises our build version so the
// server's VersionGuard can force-upgrade old clients.
axios.defaults.headers.common['X-Cipherline-Version'] = APP_VERSION;

// In-chat apps (contract §11.3): a build whose host can run apps asks for app channels. Without the header the API leaves
// them out, so an older build, or one whose platform host lacks the apps bridge, never sees a row it cannot open.
axios.interceptors.request.use((config) => {
    try {
        const url = config.url ?? '';
        const toApi = url.startsWith(API_BASE) || url.startsWith('/');
        if (toApi && miniappsHost()) config.headers[MINIAPPS_FEATURE_HEADER] = MINIAPPS_FEATURE_VALUE;
    } catch { /* best-effort */ }
    return config;
});

// Network timing for the diagnostics report (utils/netTiming.ts): pattern-only,
// no ids, no content. Registered BEFORE the attestation interceptor below
// because axios runs request interceptors last-registered-first, so this one
// runs after the attestation IPC and the stopwatch starts when the request is
// really handed to the network stack.
const netTimer = initNetTiming(API_BASE);
type TimedConfig = { method?: string; url?: string; __clDone?: (status: number | null) => void };
axios.interceptors.request.use((config) => {
    try {
        const c = config as unknown as TimedConfig;
        c.__clDone = netTimer.begin(c.method ?? 'get', c.url ?? '');
    } catch { /* timing is best-effort and must never fail a request */ }
    return config;
});
const settleTimer = (config: unknown, status: number | null) => {
    try { (config as TimedConfig | undefined)?.__clDone?.(status); } catch { /* best-effort */ }
};

// Stamp the official-build attestation header on every request. The secret
// lives in the Electron main process; we ask it to sign over IPC. In dev / web
// (no signer or no secret) this returns null and the header is omitted — the
// server only enforces attestation when CLIENT_ATTEST_SECRETS is configured.
axios.interceptors.request.use(async (config) => {
    try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- window.electronAPI members are optional/version-dependent and not all declared on the typed bridge
        const token = await (window as any).electronAPI?.attestSign?.();
        if (token) config.headers['X-Cipherline-Attest'] = token;
    } catch { /* no signer available — proceed unattested */ }
    return config;
});

// Multi-city call servers: on call start / join, say which cities this build can reach and which is nearest.
// Adds nothing to any other request, and an API with the switch off ignores both headers.
axios.interceptors.request.use(async (config) => {
    // Publish only after proof (utils/publishProof.ts): every call-token mint asks for a token that cannot publish
    // until this client has proven its E2EE is on. Older APIs ignore the header. Stamped before anything that can wait or throw.
    try {
        for (const [k, v] of Object.entries(publishProofHeaders(config.url, config.method))) config.headers[k] = v;
    } catch { /* best-effort */ }
    try {
        // A VPN switch or a moved laptop fires no network event: re-measure before a START (at most 1.5 s).
        await ensureFreshRegionForStart(config.url);
        const extra = callServerHeaders(config.url);
        for (const [k, v] of Object.entries(extra)) config.headers[k] = v;
    } catch { /* best-effort */ }
    return config;
});
startCallServerProbe();

// Catch HTTP 426 Upgrade Required globally and broadcast a window event.
// <UpgradeRequiredOverlay /> listens and renders a blocking screen.
//
// Same for the admin kill switch: a 503 whose body says `code: APP_SUSPENDED`
// (and ONLY that — a bare 503 from a proxy or a rolling deploy is just an
// error) broadcasts the notice; <ClientControlGate /> shows the blocking
// "shut down" screen and polls for the switch to lift. Nothing here ever
// signs out or clears anything: a shutdown is temporary by definition.
axios.interceptors.response.use(
    (response) => { settleTimer(response.config, response.status); return response; },
    (error) => {
        const status = error?.response?.status as number | undefined;
        settleTimer(error?.config, status ?? null);
        if (status === 426) {
            const minVersion = error.response?.data?.min_version as string | undefined;
            dispatchUpgradeRequired(minVersion);
        } else if (isSuspendedResponse(status, error?.response?.data)) {
            dispatchSuspended(toNotice(error.response.data));
        }
        return Promise.reject(error);
    },
);

export { };
