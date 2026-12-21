import React, { useEffect, useId, useRef, useState } from 'react';
import { Shield } from 'lucide-react';
import { ROLE_NAME_MAX_GRAPHEMES } from '@cipherline/shared';
import { ClButton, ClInput, ClModal } from '../../../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader } from '../../../dialog/DialogFrame';
import { DialogField, DialogForm, DialogLinkButton, DialogNote } from '../../../dialog/DialogExtras';
import { ROLE_NAME_INPUT_MAX_UNITS, nameCounter, roleNameDraftError } from '../../../../utils/serverRoleNames';
import { t } from '../../../../i18n';

/**
 * "Create a role" from an automation's role picker: one name field, in the house dialog pattern.
 * The caller does the request (the same one Server Settings > Roles uses) and reloads the roles;
 * `onCreate` resolves with null on success (the dialog closes) or the reason it failed (shown, dialog stays).
 */
export const CreateRoleDialog: React.FC<{
    open: boolean;
    onCreate: (name: string) => Promise<string | null>;
    onClose: () => void;
    /** Roles the picker already offers: a name that matches one says so and offers to pick it instead of making a look-alike. */
    existing?: ReadonlyArray<{ role_id: string; name: string }>;
    onUseExisting?: (roleId: string) => void;
}> = ({ open, onCreate, onClose, existing = [], onUseExisting }) => {
    const id = useId();
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    // The cursor goes straight to the name (after ClModal's own first-focus move), so typing needs no extra click.
    useEffect(() => {
        if (!open) return;
        const timer = window.setTimeout(() => inputRef.current?.focus(), 80);
        return () => window.clearTimeout(timer);
    }, [open]);
    const nameError = roleNameDraftError(name);
    const key = name.trim().toLocaleLowerCase();
    const twin = key ? existing.find(r => r.name.trim().toLocaleLowerCase() === key) : undefined;
    const canSubmit = name.trim().length > 0 && nameError === null && !busy;
    const close = () => { if (busy) return; setName(''); setError(null); onClose(); };
    const submit = async () => {
        if (!canSubmit) return;
        setBusy(true); setError(null);
        try {
            const problem = await onCreate(name.trim());
            if (problem) { setError(problem); return; }
            setName('');
        } finally { setBusy(false); }
    };
    return (
        <ClModal open={open} onClose={close} width={400} label={t('Create a role')} cardClassName="dlg-card">
            <DialogHeader
                icon={<Shield size={18} strokeWidth={2.2} />}
                title={t('Create a role')}
                subtitle={t('It starts with no permissions, so automations can give it. Change its colour and permissions later in Roles.')}
            />
            <DialogForm onSubmit={() => void submit()} data-testid="mab-create-role">
                <DialogBody>
                    <DialogField label={t('Role name')} htmlFor={id} aside={nameCounter(name, ROLE_NAME_MAX_GRAPHEMES)} error={nameError ?? undefined}>
                        <ClInput
                            ref={inputRef}
                            id={id}
                            value={name}
                            onChange={e => { setName(e.target.value); setError(null); }}
                            maxLength={ROLE_NAME_INPUT_MAX_UNITS}
                            aria-invalid={nameError !== null}
                            placeholder={t('For example: Member')}
                            autoComplete="off"
                            autoFocus
                            disabled={busy}
                        />
                    </DialogField>
                    {twin && !nameError && (
                        <DialogNote tone="warn">
                            <span data-testid="mab-create-role-twin">{t('There is already a role called {name}. Two roles with one name are hard to tell apart.', { name: twin.name })}</span>
                            {onUseExisting && <>{' '}<DialogLinkButton onClick={() => { setName(''); setError(null); onUseExisting(twin.role_id); }}>{t('Use the existing one')}</DialogLinkButton></>}
                        </DialogNote>
                    )}
                </DialogBody>
                {error && <DialogError>{error}</DialogError>}
                <DialogFooter>
                    <ClButton type="button" variant="ghost" size="sm" onClick={close} disabled={busy}>{t('Cancel')}</ClButton>
                    <ClButton type="submit" size="sm" loading={busy} disabled={!canSubmit}>{t('Create role')}</ClButton>
                </DialogFooter>
            </DialogForm>
        </ClModal>
    );
};
