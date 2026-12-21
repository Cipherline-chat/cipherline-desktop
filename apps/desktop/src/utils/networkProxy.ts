/**
 * Renderer side of the optional SOCKS5 proxy (Settings -> Advanced -> Network proxy). The single source of truth is
 * the host (Electron main: electron/proxy-settings.ts; Cipherline Next: src/proxy.rs). Both answer `getProxySettings`
 * with the same shape, narrowed here field by field so an older/newer host can never feed the card something odd.
 * Nothing is stored in the renderer; the password never comes back from the host (only `hasPassword`).
 */
export interface ProxyValues { enabled: boolean; host: string; port: number; username: string }
export interface ProxyState {
    saved: ProxyValues;
    /** What this launch is using. */
    active: ProxyValues;
    hasPassword: boolean;
    restartNeeded: boolean;
}

export const DEFAULT_PROXY_VALUES: ProxyValues = { enabled: false, host: '', port: 1080, username: '' };

const values = (v: unknown): ProxyValues => {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const port = typeof o.port === 'number' && Number.isInteger(o.port) && o.port >= 1 && o.port <= 65535 ? o.port : 1080;
    return { enabled: o.enabled === true, host: typeof o.host === 'string' ? o.host : '', port, username: typeof o.username === 'string' ? o.username : '' };
};

export function parseProxyState(raw: unknown): ProxyState | null {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    if (!o.saved || typeof o.saved !== 'object') return null;
    return { saved: values(o.saved), active: values(o.active), hasPassword: o.hasPassword === true, restartNeeded: o.restartNeeded === true };
}

/** Same rules as the hosts (a name, an IPv4 or an IPv6 address; no scheme, path, userinfo or spaces). */
export function isValidProxyHostText(h: string): boolean {
    const v = h.trim().replace(/^\[|\]$/g, '');
    if (!v || v.length > 253) return false;
    if (v.includes(':')) return /^[0-9A-Fa-f:]{2,45}$/.test(v) && v.split(':').length >= 3;
    return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(v);
}
export function parseProxyPort(text: string): number | null {
    if (!/^\d{1,5}$/.test(text.trim())) return null;
    const n = Number(text);
    return n >= 1 && n <= 65535 ? n : null;
}

/** What the card says about calls. Wording is shared with the hosts' tests (PROXY_CALLS_NOTE in electron/proxy-settings.ts). */
export const PROXY_CALLS_TEXT =
    'Calls and screen share go over TCP through the proxy only. They are never sent over UDP outside it, so your real IP is not exposed. If the call server cannot be reached over TCP through your proxy, calls will not connect; they never fall back to a direct connection.';
