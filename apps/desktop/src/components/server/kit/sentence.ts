/**
 * Pure logic behind the moderation kit's sentence rules, scope picker, type-to-confirm and undo toast.
 * No React, no DOM: every rule in docs/design/moderation-ux/SPEC.md 2.5 / 3 that can be a function is one.
 */

// ── Inline numbers ("5 messages in 10 seconds") ──────────────────────────────

import * as i18n from '../../../i18n';
export interface NumberParse { value: number | null; error: string | null }

/**
 * Parses what someone typed into an inline sentence number. Whole numbers only; an empty box is "not set"
 * (no error, the rule just is not valid yet); out of range is an error that says the range in plain words.
 */
export function parseSentenceNumber(text: string, min: number, max: number): NumberParse {
    const t = text.trim();
    if (!t) return { value: null, error: null };
    if (!/^\d+$/.test(t)) return { value: null, error: i18n.t('Use a whole number') };
    const n = Number(t);
    if (n < min || n > max) return { value: null, error: min === max ? i18n.t('Must be {min}', { min }) : i18n.t('Use {min} to {max}', { min, max }) };
    return { value: n, error: null };
}

export type SentenceUnitId = 'seconds' | 'minutes' | 'hours' | 'days';
export const UNIT_SECONDS: Record<SentenceUnitId, number> = { seconds: 1, minutes: 60, hours: 3600, days: 86400 };

/** `5 minutes` -> 300. Returns null for an unparseable amount. */
export function toSeconds(amount: number, unit: SentenceUnitId): number { return amount * UNIT_SECONDS[unit]; }

/** The largest unit that divides `seconds` evenly: 7200 -> { amount: 2, unit: 'hours' }. */
export function fromSeconds(seconds: number): { amount: number; unit: SentenceUnitId } {
    for (const unit of ['days', 'hours', 'minutes'] as const) {
        if (seconds >= UNIT_SECONDS[unit] && seconds % UNIT_SECONDS[unit] === 0) return { amount: seconds / UNIT_SECONDS[unit], unit };
    }
    return { amount: seconds, unit: 'seconds' };
}

/** "1 hour", "30 minutes", "28 days": singular for exactly one. */
export function unitPhrase(amount: number, unit: SentenceUnitId): string {
    return `${amount} ${amount === 1 ? unit.replace(/s$/, '') : unit}`;
}

// ── Scope ("where") ──────────────────────────────────────────────────────────

export type ScopeMode = 'everywhere' | 'only' | 'except';
export interface ScopeValue { mode: ScopeMode; ids: string[] }
export const EVERYWHERE: ScopeValue = { mode: 'everywhere', ids: [] };

/** A scope with picks in `only`/`except` mode but no picks means nothing: it normalises to "everywhere". */
export function normaliseScope(v: ScopeValue): ScopeValue {
    return v.mode === 'everywhere' || v.ids.length === 0 ? EVERYWHERE : { mode: v.mode, ids: [...new Set(v.ids)] };
}

/** "Everywhere", "Only #general", "Only #general and 2 more", "Everywhere except #rules". `name` resolves an id. */
export function scopeSummary(v: ScopeValue, name: (id: string) => string): string {
    const s = normaliseScope(v);
    if (s.mode === 'everywhere') return i18n.t('Everywhere');
    const names = s.ids.map(name);
    const list = names.length <= 2 ? names.join(' and ') : `${names[0]} and ${names.length - 1} more`;
    return (s.mode === 'only' ? i18n.t('Only {list}', { list }) : i18n.t('Everywhere except {list}', { list }));

}

// ── Type to confirm ──────────────────────────────────────────────────────────

/** Case-insensitive, whitespace-trimmed: the point is a deliberate act, not a typo test. */
export function typedMatches(input: string, expected: string): boolean {
    const a = input.normalize('NFKC').trim().toLowerCase();
    return a.length > 0 && a === expected.normalize('NFKC').trim().toLowerCase();
}

// ── Undo toast ───────────────────────────────────────────────────────────────

export const UNDO_WINDOW_MS = 10_000;

export interface UndoToastInput {
    message: string;
    /** Runs when the person clicks Undo. */
    onUndo: () => void;
    durationMs?: number;
}

/** The `useToast().push` payload for an undoable action (SPEC 2.5: "Just do it + Undo toast (10 s)"). */
export function undoToast(input: UndoToastInput) {
    return {
        kind: 'success' as const,
        message: input.message,
        durationMs: input.durationMs ?? UNDO_WINDOW_MS,
        action: { label: i18n.t('Undo'), onClick: input.onUndo },
    };
}
