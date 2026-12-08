/**
 * Pure model behind Audit log -> "Removed messages" (moderator copy of removed messages, decision D4 option 2). The server holds the
 * switch in `automation-settings/mod_log_copy`; this file reads it defensively, builds the PUT body and words the summary. No React, no I/O.
 */
import { t } from '../../../i18n';
export type RetentionDays = 7 | 30 | 90;
export const RETENTION_OPTIONS: ReadonlyArray<{ value: RetentionDays; label: string }> = [
    { value: 7, get label() { return t('7 days'); } }, { value: 30, get label() { return t('30 days'); } }, { value: 90, get label() { return t('90 days'); } },
];

export interface ModCopySettings {
    enabled: boolean;
    retention_days: RetentionDays;
    include_public: boolean;
    channel_ids: string[];
}
export const DEFAULT_MOD_COPY: ModCopySettings = { enabled: false, retention_days: 30, include_public: true, channel_ids: [] };

/** What the server sent, with any missing or odd field replaced by the safe default (off, 30 days, public channels). */
export function readModCopy(raw: unknown): ModCopySettings {
    const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const d = o.retention_days;
    return {
        enabled: o.enabled === true,
        retention_days: d === 7 || d === 30 || d === 90 ? d : 30,
        include_public: o.include_public !== false,
        channel_ids: Array.isArray(o.channel_ids) ? o.channel_ids.filter((x): x is string => typeof x === 'string') : [],
    };
}

/** The full body for `PUT automation-settings/mod_log_copy` (the API validates exactly these four keys). */
export function buildModCopyPut(current: ModCopySettings, patch: Partial<ModCopySettings>): ModCopySettings {
    const next = { ...current, ...patch };
    return { enabled: next.enabled, retention_days: next.retention_days, include_public: next.include_public, channel_ids: [...new Set(next.channel_ids)] };
}

/**
 * The request BODY for `PUT automation-settings/mod_log_copy`. The API's SettingsSectionDto takes the section document under `value`
 * (`{ value: {...} }`, like every other automation-settings section); sending the four keys flat is a 400 "value must be an object".
 */
export function modCopyPutRequest(current: ModCopySettings, patch: Partial<ModCopySettings>): { value: ModCopySettings } {
    return { value: buildModCopyPut(current, patch) };
}

/** One plain sentence for what is covered right now, for the card under the toggle. */
export function coverageSummary(s: ModCopySettings, name: (id: string) => string): string {
    const named = s.channel_ids.map(name);
    const parts: string[] = [];
    if (s.include_public) parts.push('every public channel');
    if (named.length) parts.push(named.length <= 2 ? named.join(' and ') : `${named[0]} and ${named.length - 1} more`);
    return parts.length ? t('Covers {parts}. Never direct messages.', { parts: parts.join(' and ') }) : t('Covers no channel yet. Pick which ones above.');
}

/** The pill text for the "private channels" picker. */
export function namedSummary(ids: string[], name: (id: string) => string): string {
    if (ids.length === 0) return t('None');
    return ids.length <= 2 ? ids.map(name).join(' and ') : t('{name} and {value} more', { name: name(ids[0]), value: ids.length - 1 });
}

export const REMOVED_MESSAGES_COPY = {
    get lead() { return t('Keep a copy of the messages your moderators remove.'); },
    get how() { return t('When a moderator deletes someone else’s message in a covered channel, their own app saves an encrypted copy (who wrote it, where, what it said, when, and who removed it) into your log channel. Their app already has the text on screen, so nothing new is stored anywhere in plain form, and Cipherline’s servers only ever see scrambled data.'); },
    get members() { return t('Members of a covered channel see “Moderators keep a copy of messages they remove” at the top of it, so nobody is surprised. In those channels, deleting no longer means gone.'); },
    get never() { return t('Never copied: what members do to their own messages (their own edits and deletes), direct messages, and anything in a channel you haven’t covered.'); },
    limits: [
        'Only messages a moderator removes, from the app, while they are looking at them. It is a record for honest use, not proof of everything said.',
        'A member who deletes their own message, or leaves it, is not recorded.',
        'Copies are deleted on their own after the time you choose.',
    ],
} as const;
