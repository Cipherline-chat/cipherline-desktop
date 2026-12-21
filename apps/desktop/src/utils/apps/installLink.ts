/** Bot platform T8: reading an app install link pasted into Server Settings → Apps. Pure, unit-tested. */
/** An install link (`…/oauth2/authorize?client_id=…`) or a bare app ID → the preview query. */
export function parseInstallLink(text: string): Record<string, string> | null {
    const s = text.trim();
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (UUID.test(s)) return { client_id: s.toLowerCase() };
    let u: URL;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'https:') return null;
    const id = u.searchParams.get('client_id') ?? '';
    if (!UUID.test(id)) return null;
    const q: Record<string, string> = { client_id: id.toLowerCase() };
    for (const k of ['scope', 'permissions', 'cl_scopes'] as const) {
        const v = u.searchParams.get(k);
        if (v) q[k] = v.slice(0, 400);
    }
    return q;
}
