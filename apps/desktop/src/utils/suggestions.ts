/**
 * "Make a suggestion" (Settings → Advanced): wire contract and sender.
 *
 * Mirrors apps/api/src/suggestions/suggestions.constants.ts;
 * `suggestions-contract.spec.ts` (API) parses THIS file as text and fails if
 * the lists or limits drift. Full contract: docs/plans/suggestions-api.md.
 *
 * Nothing is collected beyond what the user types, plus the app version and
 * platform, which the form shows before sending.
 */
import axios from 'axios';
import { API_BASE, APP_VERSION } from '../constants';
import { t } from '../i18n';

export const SUGGESTION_CATEGORIES = ['feature', 'improvement', 'design', 'other'] as const;
export type SuggestionCategory = (typeof SUGGESTION_CATEGORIES)[number];

export const SUGGESTION_PLATFORMS = ['win32', 'darwin', 'linux', 'android', 'ios', 'web'] as const;
export type SuggestionPlatform = (typeof SUGGESTION_PLATFORMS)[number];

export const SUGGESTION_LIMITS = {
    minTitleChars: 3,
    maxTitleChars: 120,
    maxDetailsChars: 4000,
} as const;

export interface SuggestionBody {
    category: SuggestionCategory;
    title: string;
    details?: string;
    contact_ok: boolean;
    app_version: string;
    platform: SuggestionPlatform;
}

export type SuggestionFailure = 'rate_limited' | 'offline' | 'unauthorized' | 'rejected' | 'unavailable' | 'server';

export type SuggestionResult =
    | { ok: true; id: string | null }
    | { ok: false; reason: SuggestionFailure; message: string };

export const SUGGESTION_FAILURE_COPY: Record<SuggestionFailure, string> = {
    get rate_limited() { return t('You’ve sent a lot of suggestions today. Thank you! Please try again tomorrow.'); },
    get offline() { return t('You’re offline, so it couldn’t be sent. Your text is still here; try again when you’re back online.'); },
    get unauthorized() { return t('Your session has expired. Sign in again, then send it.'); },
    get rejected() { return t('The server didn’t accept this suggestion. Check the title and try again.'); },
    get unavailable() { return t('Suggestions aren’t open yet on this server. Please try again later.'); },
    get server() { return t('Something went wrong on our side. Try again in a moment.'); },
};

/** The platform the form reports: the Electron host's, or `web` outside the app. */
export function currentPlatform(): SuggestionPlatform {
    // The preload bridge names them 'windows' | 'mac' | 'linux'; the wire uses Node's names.
    const p = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined;
    return p === 'windows' ? 'win32' : p === 'mac' ? 'darwin' : p === 'linux' ? 'linux' : 'web';
}

export const PLATFORM_LABEL: Record<SuggestionPlatform, string> = {
    win32: 'Windows', darwin: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS', get web() { return t('Web'); },
};

/** One line, trimmed: what the server will store as the title. */
export const normalizeTitle = (s: string) => s.replace(/\s+/g, ' ').trim();

export function buildSuggestion(input: { category: SuggestionCategory; title: string; details: string; contactOk: boolean }): SuggestionBody {
    const details = input.details.trim();
    return {
        category: input.category,
        title: normalizeTitle(input.title),
        ...(details ? { details } : {}),
        contact_ok: input.contactOk,
        app_version: APP_VERSION,
        platform: currentPlatform(),
    };
}

export function classifySuggestionError(err: unknown): { reason: SuggestionFailure; message: string } {
    const status = (err as { response?: { status?: number } })?.response?.status;
    let reason: SuggestionFailure;
    if (status === 429) reason = 'rate_limited';
    else if (status === 401 || status === 403) reason = 'unauthorized';
    else if (status === 503) reason = 'unavailable';
    else if (status !== undefined && status >= 400 && status < 500) reason = 'rejected';
    else if (status === undefined) reason = 'offline';
    else reason = 'server';
    return { reason, message: SUGGESTION_FAILURE_COPY[reason] };
}

export async function sendSuggestion(body: SuggestionBody, token: string): Promise<SuggestionResult> {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    if (!online) return { ok: false, reason: 'offline', message: SUGGESTION_FAILURE_COPY.offline };
    try {
        const res = await axios.post(`${API_BASE}/suggestions`, body, {
            headers: { Authorization: `Bearer ${token}` },
            timeout: 20_000,
        });
        const id = (res.data as { id?: unknown } | undefined)?.id;
        return { ok: true, id: typeof id === 'string' ? id : null };
    } catch (err) {
        return { ok: false, ...classifySuggestionError(err) };
    }
}
