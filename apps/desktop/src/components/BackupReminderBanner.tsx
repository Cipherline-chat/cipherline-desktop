import React, { useEffect, useState } from 'react';
import { ClBanner } from './ClBanner';
import secureLocalStore from '../utils/secureLocalStore';
import { useBackupStateVersion } from '../hooks/useBackupState';
import { readBackupCfg } from '../hooks/useBackupAutoSchedule';
import { getCachedPassword, getLastBackupMs } from '../services/driveBackup';
import { readBackupIssues } from '../services/backupIssues';
import { backupStoreBlock } from '../services/backupStoreGuard';
import { computeBackupReminder, SETUP_SNOOZE_MS, type BackupReminderKind } from '../utils/backupReminder';
import { t } from '../i18n';

const snoozeKey = (userId: string) => `cipherline_backup_reminder_snooze_${userId}`;

/** App-wide reminder while backups are not set up or cannot run. Self-gating. */
export const BackupReminderBanner: React.FC<{ userId: string | null | undefined; onOpenStorage: () => void }> = ({ userId, onOpenStorage }) => {
    const version = useBackupStateVersion();
    // null until the keystore has answered, so nothing flashes at launch.
    const [hasPassphrase, setHasPassphrase] = useState<boolean | null>(null);
    const [dismissed, setDismissed] = useState<BackupReminderKind | null>(null);

    useEffect(() => {
        if (!window.electronAPI?.secureGetMany) return;
        let alive = true;
        getCachedPassword().then(pw => { if (alive) setHasPassphrase(!!pw); }).catch(() => {});
        return () => { alive = false; };
    }, [userId, version]);

    if (!userId || hasPassphrase === null || backupStoreBlock(userId)) return null;
    const cfg = readBackupCfg(userId);
    const issues = readBackupIssues(userId);
    const kind = computeBackupReminder({
        autoEnabled: cfg.enabled,
        hasDestination: (cfg.localEnabled && !!cfg.localDir) || cfg.driveEnabled,
        hasPassphrase,
        destinationIssue: (cfg.driveEnabled && !!issues.drive) || (cfg.localEnabled && !!issues.local),
        lastBackupMs: getLastBackupMs(userId),
        snoozedUntil: Number(secureLocalStore.getItem(snoozeKey(userId))) || 0,
        now: Date.now(),
    });
    if (!kind || kind === dismissed) return null;

    const copy = {
        passphrase: { title: t('Backup passphrase required'), body: t('Backups can’t run until you enter one.'), cta: t('Add passphrase') },
        destination: { title: t('Backups are paused'), body: t('Reconnect Google Drive or choose your backup folder again.'), cta: t('Fix backups') },
        setup: { title: t('Backups are off'), body: t('If you lose this device, your messages are gone.'), cta: t('Set up backups') },
    }[kind];

    return (
        <ClBanner
            id="backup-reminder"
            testId="backup-reminder-banner"
            tone={kind === 'setup' ? 'warning' : 'danger'}
            priority={60}
            title={copy.title}
            description={copy.body}
            actions={[{ key: 'open', label: copy.cta, onClick: onOpenStorage }]}
            dismissLabel={t('Not now')}
            onDismiss={() => {
                setDismissed(kind);
                if (kind === 'setup') secureLocalStore.setItem(snoozeKey(userId), String(Date.now() + SETUP_SNOOZE_MS));
            }}
        />
    );
};
