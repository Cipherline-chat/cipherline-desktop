import React, { useId, useState } from 'react';
import { PhoneCall, UserPen } from 'lucide-react';
import { ClModal, ClButton, ClInput } from '../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from '../dialog/DialogFrame';
import { DialogForm, DialogField } from '../dialog/DialogExtras';
import { CALL_NAME_MAX_LENGTH, DISPLAY_NAME_MAX_UNITS_PER_GRAPHEME, graphemeLength } from '@cipherline/shared';
import { callNameDraftError, cleanCallName } from '../../utils/callName';
import { t } from '../../i18n';

/**
 * Two small one-field prompts from the server panel, in the house dialog
 * pattern (components/dialog/DialogFrame): rename a call, set a nickname.
 * Presentation only; the caller owns the draft and the request.
 */

export const RenameCallDialog: React.FC<{
    open: boolean;
    draft: string;
    onDraftChange: (v: string) => void;
    onSubmit: () => void;
    onClose: () => void;
    /** The server's reason when it refused the rename. */
    error?: string | null;
}> = ({ open, draft, onDraftChange, onSubmit, onClose, error = null }) => {
    const id = useId();
    const nameError = callNameDraftError(draft);
    const canSubmit = cleanCallName(draft).length > 0 && nameError === null;
    return (
        <ClModal open={open} onClose={onClose} width={400} label={t('Rename call')} cardClassName="dlg-card">
            <DialogHeader
                icon={<PhoneCall size={18} strokeWidth={2.2} />}
                title={t('Rename call')}
                subtitle={t('Everyone in the call sees the new name.')}
            />
            <DialogForm onSubmit={() => { if (canSubmit) onSubmit(); }}>
                <DialogBody>
                    <DialogField label={t('Call name')} htmlFor={id} aside={`${graphemeLength(draft.trim())}/${CALL_NAME_MAX_LENGTH}`}>
                        <ClInput
                            id={id}
                            value={draft}
                            onChange={e => onDraftChange(e.target.value)}
                            maxLength={CALL_NAME_MAX_LENGTH * DISPLAY_NAME_MAX_UNITS_PER_GRAPHEME}
                            aria-invalid={nameError !== null}
                            placeholder={t('Call name')}
                            autoComplete="off"
                            autoFocus
                        />
                    </DialogField>
                </DialogBody>
                {(nameError ?? error) && <DialogError>{nameError ?? error}</DialogError>}
                <DialogFooter hint={t('Any letters, emoji and punctuation')}>
                    <ClButton type="button" variant="ghost" size="sm" onClick={onClose}>{t('Cancel')}</ClButton>
                    <ClButton type="submit" size="sm" disabled={!canSubmit}>{t('Rename')}</ClButton>
                </DialogFooter>
            </DialogForm>
        </ClModal>
    );
};

export const NicknameDialog: React.FC<{
    open: boolean;
    /** True when editing your own nickname. */
    isSelf: boolean;
    displayName: string;
    value: string;
    onChange: (v: string) => void;
    error?: string | null;
    saving?: boolean;
    onSubmit: () => void;
    onClose: () => void;
    overlayStyle?: React.CSSProperties;
}> = ({ open, isSelf, displayName, value, onChange, error, saving = false, onSubmit, onClose, overlayStyle }) => {
    const id = useId();
    // The subtitle keeps naming the person through the exit animation (the caller
    // clears its target the moment the dialog closes).
    const [shown, setShown] = useState({ isSelf, displayName });
    if (open && (shown.isSelf !== isSelf || shown.displayName !== displayName)) setShown({ isSelf, displayName });
    return (
        <ClModal open={open} onClose={onClose} width={400} overlayStyle={overlayStyle} label={t('Change nickname')} cardClassName="dlg-card">
            <DialogHeader
                icon={<UserPen size={18} strokeWidth={2.2} />}
                title={t('Change nickname')}
                subtitle={shown.isSelf ? t('Your nickname in this server') : t('Nickname for {displayName}', { displayName: shown.displayName })}
            />
            <DialogForm onSubmit={() => { if (!saving) onSubmit(); }}>
                <DialogBody>
                    <DialogField
                        label={t('Nickname')}
                        htmlFor={id}
                        aside={`${value.length}/32`}
                        help={t('Leave blank to reset to the account username')}
                    >
                        <ClInput
                            id={id}
                            autoFocus
                            autoComplete="off"
                            value={value}
                            onChange={e => onChange(e.target.value)}
                            maxLength={32}
                            placeholder={t('Leave blank to reset to username')}
                            disabled={saving}
                        />
                    </DialogField>
                </DialogBody>
                {error && <DialogError>{error}</DialogError>}
                <DialogFooter>
                    <ClButton type="button" variant="ghost" size="sm" onClick={onClose} disabled={saving}>{t('Cancel')}</ClButton>
                    <ClButton type="submit" size="sm" loading={saving} disabled={saving}>{t('Save')}</ClButton>
                </DialogFooter>
            </DialogForm>
        </ClModal>
    );
};
