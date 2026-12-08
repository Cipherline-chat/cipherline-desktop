import React, { useEffect, useRef } from 'react';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { ClButton } from './ClButton';
import { ClModal } from './cl';
import { DialogHeader, DialogBody, DialogFooter } from './dialog/DialogFrame';
import { DialogCopy } from './dialog/DialogExtras';
import { t } from '../i18n';

/**
 * Asked before damaged records are removed from this device
 * (secureLocalStore.discardUnreadableRecords). Two reasons to ask:
 *   - 'remove':  Settings → Backup → "Remove damaged items".
 *   - 'restore': a restore is about to write over records this device cannot
 *                read. Written over a held record it would stay in memory and be
 *                gone after the next restart, so the damaged ones go first.
 *
 * The safe choice is the default everywhere, exactly like ShrinkBackupModal:
 * "Keep them" is primary and focused (Enter keeps), and closing any other way
 * keeps them. Removing needs a deliberate click.
 */
export interface DamagedItemsAsk {
    mode: 'remove' | 'restore';
    /** How many records could not be read. */
    count: number;
}

export const DamagedItemsModal: React.FC<{
    /** null = closed. */
    ask: DamagedItemsAsk | null;
    onDecide: (remove: boolean) => void;
}> = ({ ask, onDecide }) => {
    const keepWrap = useRef<HTMLSpanElement>(null);
    const open = !!ask;
    useEffect(() => {
        if (!open) return;
        let inner = 0;
        const outer = requestAnimationFrame(() => {
            inner = requestAnimationFrame(() => { keepWrap.current?.querySelector('button')?.focus(); });
        });
        return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner); };
    }, [open]);
    const n = ask?.count ?? 0;
    const things = `${n} item${n === 1 ? '' : 's'}`;
    const restore = ask?.mode === 'restore';
    const title = restore ? t('Replace damaged items with your backup?') : t('Remove damaged items?');
    return (
        <ClModal open={open} onClose={() => onDecide(false)} width={520} label={title} cardClassName="dlg-card">
            <DialogHeader
                icon={<AlertTriangle size={19} strokeWidth={2.2} />}
                title={title}
                subtitle={restore ? t('Some data on this device can’t be read.') : t('Cipherline can’t read part of what’s stored here.')}
            />
            <DialogBody>
                <DialogCopy>
                    {(restore ? t('{n, plural, one {{things} on this device couldn’t be read — usually after a crash or a power loss. Restoring needs to replace it, so it will be removed first. Whatever is in it and isn’t in your backup is gone.} other {{things} on this device couldn’t be read — usually after a crash or a power loss. Restoring needs to replace them, so they will be removed first. Whatever is in them and isn’t in your backup is gone.}}', { things, n }) : t('{n, plural, one {{things} couldn’t be read — usually after a crash or a power loss — so it is kept as it is and new messages for it wait on the server. Removing it lets Cipherline save there again.} other {{things} couldn’t be read — usually after a crash or a power loss — so they are kept as they are and new messages for them wait on the server. Removing them lets Cipherline save there again.}}', { things, n }))}
                </DialogCopy>
                <DialogCopy>
                    {(restore ? t('Nothing else is touched. Keep them to cancel the restore.') : t('Your last backup still has its copy of anything it held, and Restore can bring it back. Nothing else is removed.'))}
                </DialogCopy>
            </DialogBody>
            <DialogFooter hint={<><ShieldCheck size={13} aria-hidden /> {' '}{t('Keeping is safe')}</>}>
                <ClButton variant="ghost" size="sm" onClick={() => onDecide(true)}>{(restore ? t('Remove and restore') : t('Remove damaged items'))}</ClButton>
                <span ref={keepWrap} style={{ display: 'contents' }}>
                    <ClButton size="sm" onClick={() => onDecide(false)}>{t('Keep them')}</ClButton>
                </span>
            </DialogFooter>
        </ClModal>
    );
};

export default DamagedItemsModal;
