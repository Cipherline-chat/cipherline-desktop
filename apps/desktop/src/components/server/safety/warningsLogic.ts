/**
 * Safety -> Who moderates -> "Warnings & timeouts" (server settings audit 2026-12-19): the pure half of the editor for the `mod.ladder`
 * and `mod.mod_settings` documents. Templates switch the warning ladder on (3 warnings -> 1 hour timeout, ...), and until this card the
 * owner could neither see nor change it anywhere in the app. No React, no network; the API validates every value again
 * (mod-config.types.ts validateModConfigPatch), these helpers only refuse to send what it would refuse.
 */
import type { SafetyView } from '../../../utils/safety';
import { durationLabel } from '../moderate/moderateModel';
import * as i18n from '../../../i18n';

export type LadderAction = 'timeout' | 'kick' | 'ban';
export interface LadderStepLite { count: number; within_days: number; action: LadderAction; duration_s?: number | null }
export interface LadderLite { enabled: boolean; warn_expiry_days: number | null; steps: LadderStepLite[] }
export interface ModSettingsLite { require_reason: boolean; confirm_recent_minutes: number; default_timeout_s: number | null }

/** The API's limits (MOD_LIMITS in apps/api/src/servers/modcases/mod-config.types.ts). */
export const LADDER_LIMITS = { MAX_STEPS: 10, MAX_COUNT: 50, MAX_DAYS: 365, MAX_CONFIRM_MINUTES: 1440 } as const;

/** What a server that switches the ladder on for the first time starts with: the same steps the templates use. */
export const STARTER_STEPS: readonly LadderStepLite[] = [
    { count: 3, within_days: 30, action: 'timeout', duration_s: 3600 },
    { count: 5, within_days: 30, action: 'timeout', duration_s: 86400 },
    { count: 7, within_days: 30, action: 'ban', duration_s: null },
];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** The ladder and the moderator settings with every missing piece defaulted (an API that predates them sends none). */
export function warningsConfigOf(view: Pick<SafetyView, 'mod'> | null | undefined): { ladder: LadderLite; settings: ModSettingsLite } {
    const c = (view?.mod?.config ?? {}) as Record<string, unknown>;
    const l = isObj(c.ladder) ? c.ladder : {};
    const m = isObj(c.mod_settings) ? c.mod_settings : {};
    const steps: LadderStepLite[] = (Array.isArray(l.steps) ? l.steps : []).flatMap((s): LadderStepLite[] => {
        if (!isObj(s) || !int(s.count, 1, LADDER_LIMITS.MAX_COUNT) || !int(s.within_days, 1, LADDER_LIMITS.MAX_DAYS)) return [];
        if (s.action !== 'timeout' && s.action !== 'kick' && s.action !== 'ban') return [];
        return [{ count: s.count, within_days: s.within_days, action: s.action, duration_s: typeof s.duration_s === 'number' ? s.duration_s : null }];
    });
    return {
        ladder: { enabled: l.enabled === true, warn_expiry_days: typeof l.warn_expiry_days === 'number' ? l.warn_expiry_days : null, steps },
        settings: {
            require_reason: m.require_reason === true,
            confirm_recent_minutes: typeof m.confirm_recent_minutes === 'number' ? m.confirm_recent_minutes : 10,
            default_timeout_s: typeof m.default_timeout_s === 'number' ? m.default_timeout_s : null,
        },
    };
}

/** One choice in a step's "then" picker: a timeout length, a kick, or a ban (permanent or for a while). */
export interface StepChoice { id: string; label: string; action: LadderAction; duration_s: number | null }
const TIMEOUTS = [600, 3600, 6 * 3600, 86400, 7 * 86400, 28 * 86400];
const TEMP_BANS = [86400, 7 * 86400, 30 * 86400];
const choiceId = (action: LadderAction, d: number | null | undefined) => `${action}:${action === 'kick' ? '' : d ?? ''}`;

/** Every choice, plus the step's own value when it is not one of the presets (so a custom template value is shown, not lost). */
export function stepChoices(current?: LadderStepLite): StepChoice[] {
    const list: StepChoice[] = [
        ...TIMEOUTS.map(d => ({ id: choiceId('timeout', d), label: i18n.t('Time out for {length}', { length: durationLabel(d) }), action: 'timeout' as const, duration_s: d })),
        { id: choiceId('kick', null), label: i18n.t('Remove from the server (they can rejoin)'), action: 'kick', duration_s: null },
        ...TEMP_BANS.map(d => ({ id: choiceId('ban', d), label: i18n.t('Ban for {length}', { length: durationLabel(d) }), action: 'ban' as const, duration_s: d })),
        { id: choiceId('ban', null), label: i18n.t('Ban for good'), action: 'ban', duration_s: null },
    ];
    if (current && !list.some(c => c.id === stepChoiceId(current))) list.unshift({ id: stepChoiceId(current), label: stepThen(current), action: current.action, duration_s: current.duration_s ?? null });
    return list;
}
export const stepChoiceId = (s: LadderStepLite) => choiceId(s.action, s.action === 'kick' ? null : s.duration_s ?? null);

/** "time out for 1 hour" / "remove them" / "ban for good": what a step does, for the summary and a custom value's label. */
export function stepThen(s: LadderStepLite): string {
    if (s.action === 'timeout') return i18n.t('Time out for {length}', { length: durationLabel(s.duration_s ?? 3600) });
    if (s.action === 'kick') return i18n.t('Remove from the server (they can rejoin)');
    return s.duration_s ? i18n.t('Ban for {length}', { length: durationLabel(s.duration_s) }) : i18n.t('Ban for good');
}

/** The PUT body for the steps. Sorted like the API sorts them; a kick never carries a length; a timeout always does. */
export function buildStepsPut(steps: readonly LadderStepLite[]): { mod: { ladder: { steps: LadderStepLite[] } } } {
    const clean = steps.map(s => (s.action === 'kick' ? { count: s.count, within_days: s.within_days, action: s.action }
        : s.action === 'timeout' ? { count: s.count, within_days: s.within_days, action: s.action, duration_s: s.duration_s ?? 3600 }
            : { count: s.count, within_days: s.within_days, action: s.action, duration_s: s.duration_s ?? null }));
    return { mod: { ladder: { steps: [...clean].sort((a, b) => a.count - b.count || a.within_days - b.within_days) } } };
}

/** Two steps at the same warning count and window are refused by the API; say which, before sending. */
export function duplicateStep(steps: readonly LadderStepLite[]): LadderStepLite | null {
    const seen = new Set<string>();
    for (const s of steps) { const k = `${s.count}/${s.within_days}`; if (seen.has(k)) return s; seen.add(k); }
    return null;
}

/** A new step after the last one: two more warnings, same window, one rung harsher. */
export function nextStep(steps: readonly LadderStepLite[]): LadderStepLite {
    const last = [...steps].sort((a, b) => a.count - b.count).at(-1);
    if (!last) return { ...STARTER_STEPS[0] };
    const count = Math.min(LADDER_LIMITS.MAX_COUNT, last.count + 2);
    if (last.action === 'timeout' && (last.duration_s ?? 0) < 86400) return { count, within_days: last.within_days, action: 'timeout', duration_s: 86400 };
    return { count, within_days: last.within_days, action: 'ban', duration_s: null };
}

/** The plain sentence under the card: "3 warnings within 30 days: time out for 1 hour. 7 within 30 days: ban for good." */
export function ladderSummary(l: LadderLite): string {
    if (!l.enabled || l.steps.length === 0) return i18n.t('Warnings are only a record. Nothing happens automatically, however many someone gets.');
    return [...l.steps].sort((a, b) => a.count - b.count)
        .map(s => i18n.t('{count, plural, one {# warning} other {# warnings}} within {days, plural, one {# day} other {# days}}: {then}.', { count: s.count, days: s.within_days, then: stepThen(s).toLowerCase() }))
        .join(' ');
}

export const EXPIRY_CHOICES: ReadonlyArray<{ value: string; days: number | null }> = [
    { value: 'never', days: null }, { value: '30', days: 30 }, { value: '90', days: 90 }, { value: '180', days: 180 }, { value: '365', days: 365 },
];
export const expiryLabel = (days: number | null) => (days === null ? i18n.t('Never') : i18n.t('{days, plural, one {After # day} other {After # days}}', { days }));

export const DEFAULT_TIMEOUT_CHOICES: ReadonlyArray<number | null> = [null, 600, 3600, 86400, 7 * 86400];
export const defaultTimeoutLabel = (s: number | null) => (s === null ? i18n.t('1 hour (the app’s default)') : durationLabel(s));
