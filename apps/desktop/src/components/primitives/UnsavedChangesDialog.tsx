import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { ClButton, ClModal } from '../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader, DialogText } from '../dialog/DialogFrame';
import { t } from '../../i18n';

/**
 * "You have unsaved changes": the one prompt every settings shell shows before a close, a pane switch or a navigation would throw edits
 * away (hooks/useUnsavedChangesGuard.tsx owns when). Keep editing comes FIRST so ClModal focuses it: Enter or Escape never lose work.
 * Discard throws the edits away and continues; Save (only offered when one save action covers everything) saves, then continues.
 */
export const UnsavedChangesDialog: React.FC<{
    what: string;
    labels?: string[];
    saving?: boolean;
    error?: string | null;
    onKeep: () => void;
    onDiscard: () => void;
    onSave?: () => void;
}> = ({ what, labels = [], saving = false, error, onKeep, onDiscard, onSave }) => (
    // Above every settings shell and dialog it can be opened from (the channel settings dialog sits at ~1000).
    <ClModal open onClose={onKeep} cardClassName="dlg-card dlg-card--confirm" label={t('You have unsaved changes')} overlayStyle={{ zIndex: 1010 }}>
        <DialogHeader tone="warn" icon={<AlertTriangle size={18} strokeWidth={2.2} />} title={t('You have unsaved changes')} />
        <DialogBody>
            <DialogText>
                {(labels.length ? t('{what} haven’t been saved yet ({labels}). Keep editing, or leave and lose them.', { what, labels: labels.join(', ') }) : t('{what} haven’t been saved yet. Keep editing, or leave and lose them.', { what }))}</DialogText>
            {error && <DialogError>{error}</DialogError>}
        </DialogBody>
        <DialogFooter>
            <ClButton variant="ghost" size="sm" onClick={onKeep} disabled={saving} autoFocus>{t('Keep editing')}</ClButton>
            <ClButton variant="danger" size="sm" onClick={onDiscard} disabled={saving}>{t('Discard')}</ClButton>
            {onSave && <ClButton size="sm" onClick={onSave} loading={saving}>{t('Save')}</ClButton>}
        </DialogFooter>
    </ClModal>
);

export default UnsavedChangesDialog;
