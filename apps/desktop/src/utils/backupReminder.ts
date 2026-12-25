/**
 * Which app-wide "your backups need you" reminder to show, if any
 * (components/BackupReminderBanner.tsx). Pure, so it can be tested.
 */

export type BackupReminderKind =
    /** A destination is chosen (or the schedule is on) but no passphrase is saved. */
    | 'passphrase'
    /** A chosen destination cannot be used until the user reconnects / re-picks it. */
    | 'destination'
    /** Automatic backups are not set up. */
    | 'setup';

/** How long "Not now" hides the plain set-up reminder. The other two come back on the next launch. */
export const SETUP_SNOOZE_MS = 3 * 86_400_000;
const RECENT_BACKUP_MS = 7 * 86_400_000;

export interface BackupReminderInput {
    autoEnabled: boolean;
    hasDestination: boolean;
    hasPassphrase: boolean;
    destinationIssue: boolean;
    lastBackupMs: number | null;
    snoozedUntil: number;
    now: number;
}

export function computeBackupReminder(i: BackupReminderInput): BackupReminderKind | null {
    if ((i.autoEnabled || i.hasDestination) && !i.hasPassphrase) return 'passphrase';
    if (i.destinationIssue) return 'destination';
    if (i.autoEnabled && i.hasDestination) return null;
    // Someone backing up by hand this week is covered.
    if (i.lastBackupMs !== null && i.now - i.lastBackupMs < RECENT_BACKUP_MS) return null;
    return i.now < i.snoozedUntil ? null : 'setup';
}
