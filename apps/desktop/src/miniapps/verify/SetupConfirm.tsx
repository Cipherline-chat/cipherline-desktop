import React, { useSyncExternalStore } from 'react';
import { ShieldCheck } from 'lucide-react';
import { t } from '../../i18n';
import { ClButton, ClModal } from '../../components/cl';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../components/dialog/DialogFrame';
import '../ui/miniapps.css';
import { currentConfirm, subscribeConfirm } from './confirmState';

/** Before the Verification helper changes roles and channels: everything it will do, as the server says it. */
export const SetupConfirmHost: React.FC = () => {
    const open = useSyncExternalStore(subscribeConfirm, currentConfirm, currentConfirm);
    if (!open) return null;
    const undo = open.what === 'undo';
    const title = undo ? t('Undo the set-up?') : t('Change roles and channels?');
    return (
        <ClModal open onClose={() => open.answer(false)} width={480} label={title} cardClassName="dlg-card">
            <DialogHeader icon={<ShieldCheck size={18} aria-hidden="true" />} title={title} subtitle={t('Asked by {app}', { app: open.appName })} />
            <DialogBody>
                <DialogText>{undo ? t('This takes back what the helper did:') : t('Cipherline will do this for you. You can undo it later.')}</DialogText>
                <ol className="mapp-verify-plan">{open.lines.map((l, i) => <li key={i}>{l}</li>)}</ol>
            </DialogBody>
            <DialogFooter hint={null}>
                <ClButton variant="ghost" size="sm" onClick={() => open.answer(false)}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={() => open.answer(true)}>{undo ? t('Undo the set-up') : t('Do it')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
