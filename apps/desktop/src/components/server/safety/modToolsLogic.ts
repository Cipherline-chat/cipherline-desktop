/**
 * The pure half of Safety -> Who moderates -> "Reasons to pick from" and "Protected roles" (server settings audit 2026-12-19).
 * Reads `mod.mod_settings.reasons` and `mod.protected_roles` out of the Safety view with every missing piece defaulted, and cleans
 * what is sent so the API (mod-config.types.ts validateModConfigPatch) never refuses it.
 */
import type { SafetyView } from '../../../utils/safety';

export interface ReasonLite { name: string; text: string }
export const PROTECT_KEYS = ['all', 'warn', 'timeout', 'kick', 'ban'] as const;
export type ProtectKey = (typeof PROTECT_KEYS)[number];

/** The API's limits (MOD_LIMITS). */
export const REASON_LIMITS = { count: 20, name: 32, text: 300, protectedRoles: 25 } as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const config = (view: Pick<SafetyView, 'mod'> | null | undefined) => (isObj(view?.mod?.config) ? view!.mod!.config as Record<string, unknown> : {});

export function reasonsOf(view: Pick<SafetyView, 'mod'> | null | undefined): ReasonLite[] {
    const m = config(view).mod_settings;
    const list = isObj(m) && Array.isArray(m.reasons) ? m.reasons : [];
    return list.flatMap((r): ReasonLite[] => (isObj(r) && typeof r.name === 'string' && typeof r.text === 'string' ? [{ name: r.name, text: r.text }] : []));
}

/** Trimmed, cut to the limits, and without half-filled rows (a reason needs both a name and a text). */
export function cleanReasons(list: readonly ReasonLite[]): ReasonLite[] {
    return list.map(r => ({ name: r.name.trim().slice(0, REASON_LIMITS.name), text: r.text.trim().slice(0, REASON_LIMITS.text) }))
        .filter(r => r.name && r.text).slice(0, REASON_LIMITS.count);
}

export const sameReasons = (a: readonly ReasonLite[], b: readonly ReasonLite[]): boolean =>
    a.length === b.length && a.every((r, i) => r.name === b[i].name && r.text === b[i].text);

export function protectedRolesOf(view: Pick<SafetyView, 'mod'> | null | undefined): Record<ProtectKey, string[]> {
    const p = config(view).protected_roles;
    const out = {} as Record<ProtectKey, string[]>;
    for (const k of PROTECT_KEYS) out[k] = isObj(p) && Array.isArray(p[k]) ? (p[k] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    return out;
}
