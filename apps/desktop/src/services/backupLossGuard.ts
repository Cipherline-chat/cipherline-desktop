/**
 * After this device lost history, a backup from before that may be the only
 * place it still exists. Don't write over it without asking.
 *
 * WHY the other guards are not enough: a store that was emptied, or put back
 * from an older safe copy (electron/store-safety.ts), LOADS, so
 * backupStoreGuard.ts lets it through. backupGenerationFloor.ts only warns at
 * restore time, and what it remembers was in the lost store itself.
 * backupShrinkGuard.ts asks when far fewer conversations would remain, but
 * after signing in again with a new passphrase it can't open the old file to
 * count, and a few new chats are then enough to pass.
 *
 * WHICH FILES: one written after the last moment this store is known to be
 * complete (`copyAt`; null when unknown) and before the loss was settled
 * (`at`). An older one holds nothing this store lacks; a newer one was written
 * from it. The hold ends with a restore, or a backup the member confirmed.
 */
import { t } from '../i18n';
import type { StoreBackupHold } from '../utils/storeSafety';
import type { BackupShrinkWarning, ShrinkDestination } from './backupShrinkGuard';

/** May the backup file last changed at `modifiedTime` hold what this device lost? */
export function mayHoldLostHistory(hold: StoreBackupHold | null | undefined, modifiedTime: string | undefined): boolean {
    if (!hold) return false;
    const at = modifiedTime ? Date.parse(modifiedTime) : NaN;
    // No date to go by: ask.
    if (Number.isNaN(at)) return true;
    return at < hold.at && (hold.copyAt === null || at > hold.copyAt);
}

export function describeLossHold(labels: ShrinkDestination[], nextConversations: number): BackupShrinkWarning {
    const message = labels.length > 1
        ? t('The data on this device was damaged, and your backups may still have the messages that were lost. Restore first: it adds them to what’s here.')
        : labels[0] === 'drive'
            ? t('The data on this device was damaged, and your backup in Google Drive may still have the messages that were lost. Restore it first: it adds them to what’s here.')
            : t('The data on this device was damaged, and the backup in your folder may still have the messages that were lost. Restore it first: it adds them to what’s here.');
    return {
        destinations: labels.map(label => ({ label, conversations: null, bytes: null })),
        nextConversations,
        title: t('Replace a backup that may have your lost messages?'),
        message,
        lost: true,
    };
}

/** The per-destination outcome when such a backup was kept. */
export const lossHoldMessage = (): string =>
    t('Kept your existing backup: it may have messages this device lost. Restore it first, or use Back up now to replace it.');

/** Did a run leave any backup alone for this reason? */
export const keptForLoss = (errors: Partial<Record<string, string>> | undefined): boolean =>
    Object.values(errors ?? {}).includes(lossHoldMessage());
