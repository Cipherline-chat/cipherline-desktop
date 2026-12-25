import { describe, expect, it } from 'vitest';
import { computeBackupReminder, type BackupReminderInput } from './backupReminder';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const base: BackupReminderInput = {
    autoEnabled: false, hasDestination: false, hasPassphrase: false, destinationIssue: false,
    lastBackupMs: null, snoozedUntil: 0, now: NOW,
};
const run = (o: Partial<BackupReminderInput>) => computeBackupReminder({ ...base, ...o });

describe('computeBackupReminder', () => {
    it('asks to set up when nothing is configured', () => expect(run({})).toBe('setup'));
    it('says a passphrase is required once a destination or the schedule is on', () => {
        expect(run({ hasDestination: true })).toBe('passphrase');
        expect(run({ autoEnabled: true })).toBe('passphrase');
        expect(run({ autoEnabled: true, hasDestination: true, snoozedUntil: NOW + DAY, lastBackupMs: NOW })).toBe('passphrase');
    });
    it('flags a destination that needs the user', () => {
        expect(run({ autoEnabled: true, hasDestination: true, hasPassphrase: true, destinationIssue: true })).toBe('destination');
    });
    it('is quiet when backups are healthy', () => {
        expect(run({ autoEnabled: true, hasDestination: true, hasPassphrase: true })).toBeNull();
    });
    it('respects the snooze and a recent manual backup', () => {
        expect(run({ snoozedUntil: NOW + DAY })).toBeNull();
        expect(run({ lastBackupMs: NOW - DAY })).toBeNull();
        expect(run({ lastBackupMs: NOW - 8 * DAY })).toBe('setup');
    });
});
