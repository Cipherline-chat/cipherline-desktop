import React, { useId, useState } from 'react';
import { AlertTriangle, FolderSearch } from 'lucide-react';
import { ClButton } from '../ClButton';
import { ClField, ClInput, ClModal } from '../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader, DialogText } from '../dialog/DialogFrame';
import { secureLocalStore } from '../../utils/secureLocalStore';
import { storageLocationApi, type StorageAttachPreflight } from '../../utils/storageLocation';
import '../../styles/dialog-extras.css';
import '../../styles/storage-location.css';
import * as i18n from '../../i18n';

function attachProblemText(p: NonNullable<StorageAttachPreflight['problem']>): string {
    switch (p) {
        case 'no-data': return i18n.t('That folder doesn’t hold Cipherline data. Pick the “Cipherline” folder your data was stored in.');
        case 'already-open': return i18n.t('Your data is already in that folder.');
        case 'inside-bootstrap': return i18n.t('That folder is inside the app’s own folder. Pick a folder somewhere else.');
        case 'newer-app': return i18n.t('That folder was made by the newer Cipherline app for Windows. Install that one to open it.');
        case 'not-empty': return i18n.t('There is already a “Cipherline-Next” folder next to it with other files in it. Move that folder away first.');
    }
}

/**
 * "Use an existing data folder": after a reinstall, open the data folder left on
 * another drive. Nothing is copied or deleted; the app restarts into that
 * folder, and asks for the recovery key when this computer can't unlock it.
 * Renders nothing where the host can't do it.
 */
export const AttachDataFolder: React.FC<{ variant: 'link' | 'button' }> = ({ variant }) => {
    const api = storageLocationApi();
    const [pf, setPf] = useState<StorageAttachPreflight | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [key, setKey] = useState('');
    const keyId = useId();

    if (!api?.attachChoose || !api.attachConfirm) return null;

    const choose = async () => {
        setError('');
        setBusy(true);
        try {
            const r = await api.attachChoose!();
            if (r) { setPf(r); setKey(''); }
        } catch {
            setError(i18n.t('Couldn’t check that folder. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    const confirm = async () => {
        if (!pf?.token || (pf.needsKey && !key.trim())) return;
        setError('');
        setBusy(true);
        try { await secureLocalStore.flushNow(); } catch { /* the quit path flushes too */ }
        try {
            const r = await api.attachConfirm!(pf.token, pf.needsKey ? key.trim() : undefined);
            if (!r.ok) {
                setError(r.reason === 'wrong-key' ? i18n.t('That recovery key is incorrect. Check for missing characters and try again.')
                    : r.reason === 'failed' ? i18n.t('Couldn’t use that folder. Try again.')
                        : i18n.t('That choice expired. Check the folder again.'));
                setBusy(false);
            }
            // ok: the app is restarting into the folder.
        } catch {
            setError(i18n.t('Couldn’t use that folder. Try again.'));
            setBusy(false);
        }
    };

    const close = () => { if (!busy) { setPf(null); setError(''); setKey(''); } };

    return (
        <>
            {variant === 'link' ? (
                <button type="button" onClick={() => void choose()} disabled={busy}
                    className="text-[13px] text-cl-faint hover:text-cl-lume-text transition-colors">
                    {i18n.t('Restore from a data folder')}
                </button>
            ) : (
                <ClButton size="sm" variant="ghost" onClick={() => void choose()} disabled={busy}>
                    <FolderSearch size={14} /> {' '}{i18n.t('Use an existing folder…')}
                </ClButton>
            )}
            {!pf && error && <div className="slc-err" role="alert">{error}</div>}
            {pf && (
                <ClModal open onClose={close} closeOnOverlay={!busy} width={480} label={i18n.t('Use this data folder?')} cardClassName="dlg-card slc-dlg">
                    <DialogHeader
                        icon={pf.problem ? <AlertTriangle size={18} /> : <FolderSearch size={18} />}
                        tone={pf.problem ? 'danger' : 'default'}
                        title={pf.problem ? i18n.t('This folder can’t be used.') : i18n.t('Use this data folder?')}
                    />
                    <DialogBody className="dlg-body--scroll">
                        <div className="dlg-stack">
                            <div className="slc-path">{pf.dir}</div>
                            <DialogText>
                                {pf.problem ? attachProblemText(pf.problem) : i18n.t('Cipherline restarts and opens the data in this folder. Nothing is deleted. If you reinstalled your computer, it asks for your recovery key.')}</DialogText>
                            {!pf.problem && pf.needsKey && (
                                <ClField label={i18n.t('Recovery key')} htmlFor={keyId}>
                                    <ClInput id={keyId} type="password" value={key} autoFocus autoComplete="off" spellCheck={false} disabled={busy}
                                        onChange={e => { setKey(e.target.value); setError(''); }} style={{ width: '100%' }} />
                                </ClField>
                            )}
                        </div>
                    </DialogBody>
                    {error && <DialogError>{error}</DialogError>}
                    <DialogFooter hint={busy ? i18n.t('Restarting…') : ''}>
                        <ClButton variant="ghost" size="sm" disabled={busy} onClick={close}>{i18n.t('Cancel')}</ClButton>
                        {pf.problem
                            ? <ClButton size="sm" disabled={busy} onClick={() => { setPf(null); void choose(); }}>{i18n.t('Choose another folder…')}</ClButton>
                            : <ClButton size="sm" loading={busy} disabled={!!pf.needsKey && !key.trim()} onClick={() => void confirm()}>{i18n.t('Restart and restore')}</ClButton>}
                    </DialogFooter>
                </ClModal>
            )}
        </>
    );
};

export default AttachDataFolder;
