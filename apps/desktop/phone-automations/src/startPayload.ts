/** `window.clStart(...)`: checked here like any other input. Anything wrong and the page says so instead of guessing. */
import { isAppTriggerRef, type AppTriggerRef } from '@cipherline/shared';
import { UUID_RE } from './allowList';

export interface StartPayload {
    serverId: string;
    userId: string;
    app: { installId: string; name: string; ref: AppTriggerRef };
    locale: string;
    theme: 'dark' | 'light';
    /** The CSS variables the phone already passes to apps. */
    tokens: Record<string, string>;
    /** Whether this person may create roles (offers "+ Create a role…"; the server checks again). */
    mayCreateRoles: boolean;
    /** Screen edges the web view draws under, in CSS px, when `env(safe-area-inset-*)` cannot say (older Android WebViews). */
    insets: { top: number; right: number; bottom: number; left: number };
}

const TOKEN_KEY = /^--[a-z0-9-]{1,48}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const uuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
const inset = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, 200) : 0);

/** The same limits the apps host puts on a theme it hands to a frame: short values, nothing that can load or break out. */
export function safeTokens(raw: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!isRecord(raw)) return out;
    for (const [k, v] of Object.entries(raw).slice(0, 100)) {
        if (TOKEN_KEY.test(k) && typeof v === 'string' && v.length <= 200 && !/url\s*\(|[;{}<>\\]/i.test(v)) out[k] = v;
    }
    return out;
}

export function parseStart(input: unknown): StartPayload | null {
    let raw = input;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return null; } }
    if (!isRecord(raw) || !uuid(raw.serverId) || !uuid(raw.userId) || !isRecord(raw.app)) return null;
    const { installId, name, ref } = raw.app;
    if (!uuid(installId) || typeof name !== 'string' || !name.trim() || !isAppTriggerRef(ref)) return null;
    const insets = isRecord(raw.insets) ? raw.insets : {};
    return {
        serverId: raw.serverId,
        userId: raw.userId,
        app: { installId, name: Array.from(name.trim()).slice(0, 80).join(''), ref },
        locale: typeof raw.locale === 'string' && raw.locale.length <= 35 ? raw.locale : 'en',
        theme: raw.theme === 'light' ? 'light' : 'dark',
        tokens: safeTokens(raw.tokens),
        mayCreateRoles: raw.mayCreateRoles === true,
        insets: { top: inset(insets.top), right: inset(insets.right), bottom: inset(insets.bottom), left: inset(insets.left) },
    };
}
