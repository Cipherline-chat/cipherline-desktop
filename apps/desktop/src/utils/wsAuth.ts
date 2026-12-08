/**
 * Builds the gateway WebSocket connect arguments (audit N-02).
 *
 * 'header' (default): the access token and attestation travel in the
 * Sec-WebSocket-Protocol request header (`cipherline.v1, cl-token.<jwt>,
 * cl-attest.<base64url>`), so they never appear in a URL / proxy access log.
 * Only non-secret params stay in the query string.
 *
 * 'query': the legacy `?token=&attest=` form, used ONLY as a one-time probe
 * against an API that predates header auth (see useRealtime).
 */
export type WsAuthMode = 'header' | 'query';

export interface WsConnectArgs { url: string; protocols?: string[] }

/** base64 -> base64url without padding (valid as a subprotocol token). */
export function toBase64Url(b64: string): string {
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function buildWsConnect(opts: {
    base: string; token: string; version: string; attest?: string | null; deviceId?: string | null; mode?: WsAuthMode;
    /** Call cities this build can reach (ids), so the API only sends a call to a city everyone can follow. */
    callServers?: readonly string[];
}): WsConnectArgs {
    const mode = opts.mode ?? 'header';
    const q: string[] = [];
    if (mode === 'query') q.push(`token=${opts.token}`);
    q.push(`version=${encodeURIComponent(opts.version)}`);
    if (mode === 'query' && opts.attest) q.push(`attest=${encodeURIComponent(opts.attest)}`);
    if (opts.deviceId) q.push(`device_id=${encodeURIComponent(opts.deviceId)}`);
    if (opts.callServers?.length) q.push(`call_servers=${opts.callServers.map(encodeURIComponent).join(',')}`);
    const url = `${opts.base}?${q.join('&')}`;
    if (mode === 'query') return { url };
    const protocols = ['cipherline.v1', `cl-token.${opts.token}`];
    if (opts.attest) protocols.push(`cl-attest.${toBase64Url(opts.attest)}`);
    return { url, protocols };
}
