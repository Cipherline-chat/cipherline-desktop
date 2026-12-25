import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, FolderOpen, HardDrive, Network, RotateCcw, ShieldAlert } from 'lucide-react';
import { ClButton } from '../ClButton';
import { ClModal } from '../cl/ClModal';
import { ClCheckbox } from '../cl/ClCheckbox';
import { DialogBody, DialogError, DialogFooter, DialogHeader, DialogText } from '../dialog/DialogFrame';
import RecoveryKeyCard from '../RecoveryKeyCard';
import { AttachDataFolder } from './AttachDataFolder';
import { secureLocalStore } from '../../utils/secureLocalStore';
import {
    formatBytes, kindLabel, preflightProblemText, preflightWarnings, storageLocationApi, warningText,
    type StorageLocationInfo, type StoragePreflight,
} from '../../utils/storageLocation';
import '../../styles/dialog-extras.css';
import '../../styles/storage-location.css';
import * as i18n from '../../i18n';

/**
 * Settings → Storage → "Where your data is kept". Shows the folder that holds
 * this device's encrypted history and keys, and moves it to another drive or a
 * network share (and back). The move itself runs after a restart, in the
 * storage shell (electron/storage-shell.ts); this card only chooses, checks and
 * confirms. Design: docs/plans/desktop-storage-location.md.
 *
 * Renders nothing outside the desktop app (no bridge).
 */
export const StorageLocationCard: React.FC = () => {
    const api = storageLocationApi();
    const [info, setInfo] = useState<StorageLocationInfo | null>(null);
    const [loadError, setLoadError] = useState(false);
    const [dialog, setDialog] = useState<null | 'folder' | 'default'>(null);

    const load = useCallback(() => {
        if (!api) return;
        api.get().then(i => { setInfo(i); setLoadError(false); }).catch(() => setLoadError(true));
    }, [api]);
    useEffect(load, [load]);

    if (!api) return null;
    return (
        <div className="sd-card slc" data-testid="storage-location">
            <div className="slc-head">
                <HardDrive size={20} className="slc-head-ic" aria-hidden="true" />
                <h3 className="slc-title">{i18n.t('Where your data is kept')}</h3>
                {info && <span className={`slc-badge${info.isDefault ? '' : ' slc-badge--custom'}`}>{(info.isDefault ? i18n.t('Default') : i18n.t('Custom'))}</span>}
            </div>
            <div className="slc-desc">
                {i18n.t('Your message history, settings and this device’s keys, encrypted, in one folder on this computer. You can keep it on another drive or a network share.')}</div>
            {loadError && <div className="slc-err" role="alert">{i18n.t('Couldn’t read the storage location.')}{' '}<button type="button" className="dlg-linkbtn" onClick={load}>{i18n.t('Try again')}</button></div>}
            {!info && !loadError && <div className="slc-path slc-path--loading" aria-busy="true">{i18n.t('Loading…')}</div>}
            {info && (
                <>
                    <div className="slc-path" title={info.current}>{info.current}</div>
                    <div className="slc-meta">
                        <span>{kindLabel(info.kind, info.fsType)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{info.sizeBytes === null ? i18n.t('Size unknown') : formatBytes(info.sizeBytes)}</span>
                    </div>
                    {!info.isDefault && info.kind === 'network' && (
                        <div className="dlg-note dlg-note--warn slc-note">
                            <Network size={16} aria-hidden="true" />
                            <span>{i18n.t('This is a network share. If it goes offline, Cipherline can’t save anything new and won’t open until it’s back.')}</span>
                        </div>
                    )}
                    <div className="slc-actions">
                        <ClButton size="sm" onClick={() => setDialog('folder')}><FolderOpen size={14} /> {' '}{i18n.t('Change location…')}</ClButton>
                        {!info.isDefault && (
                            <ClButton size="sm" variant="ghost" onClick={() => setDialog('default')}><RotateCcw size={14} /> {' '}{i18n.t('Move back to default')}</ClButton>
                        )}
                        <AttachDataFolder variant="button" />
                    </div>
                </>
            )}
            {dialog && info && (
                <StorageMoveDialog
                    mode={dialog}
                    info={info}
                    onClose={() => setDialog(null)}
                />
            )}
        </div>
    );
};

type Step = 'key' | 'checking' | 'review' | 'starting';

const StorageMoveDialog: React.FC<{ mode: 'folder' | 'default'; info: StorageLocationInfo; onClose: () => void }> = ({ mode, info, onClose }) => {
    const api = storageLocationApi();
    const [step, setStep] = useState<Step>('key');
    const [keySaved, setKeySaved] = useState(false);
    const [pf, setPf] = useState<StoragePreflight | null>(null);
    const [ack, setAck] = useState(false);
    const [error, setError] = useState('');

    const check = async () => {
        if (!api) return;
        setError('');
        setAck(false);
        setStep('checking');
        try {
            const r = mode === 'default' ? await api.preflightDefault() : await api.choose();
            if (!r) { setStep(pf ? 'review' : 'key'); return; } // picker cancelled
            setPf(r);
            setStep('review');
        } catch {
            setError(i18n.t('Couldn’t check that folder. Try again.'));
            setStep(pf ? 'review' : 'key');
        }
    };

    const start = async () => {
        if (!api || !pf?.token) return;
        setError('');
        setStep('starting');
        // Everything the renderer still holds goes to disk before the app closes for the copy.
        try { await secureLocalStore.flushNow(); } catch { /* the quit path flushes too */ }
        try {
            const r = await api.startMove(pf.token);
            if (!r.ok) {
                setError(i18n.t('That choice expired. Check the folder again.'));
                setPf(null);
                setStep('key');
            }
            // ok: the app is restarting into the move.
        } catch {
            setError(i18n.t('Couldn’t start the move.'));
            setStep('review');
        }
    };

    useEffect(() => {
        if (!api?.onMoveAborted) return;
        return api.onMoveAborted(() => {
            setError(i18n.t('Cipherline didn’t close (something kept it open, like a call), so nothing was moved. Try again when it’s free to restart.'));
            setPf(null);
            setStep('key');
        });
    }, [api]);

    const busy = step === 'checking' || step === 'starting';
    const warnings = pf && !pf.problem ? preflightWarnings(pf) : [];
    const needsAck = warnings.some(w => w === 'network' || w === 'slow' || w === 'weak-key');
    const title = mode === 'default' ? i18n.t('Move your data back to the default folder') : i18n.t('Move your data to another folder');

    return (
        <ClModal open onClose={busy ? () => {} : onClose} closeOnOverlay={!busy} width={600} label={title} cardClassName="dlg-card slc-dlg">
            {step === 'key' && (
                <>
                    <DialogHeader icon={<ShieldAlert size={18} />} tone="warn" title={i18n.t('First, save your recovery key')}
                        subtitle={i18n.t('It’s the only way back in if something goes wrong.')} />
                    <DialogBody className="dlg-body--scroll">
                        <div className="dlg-stack">
                            <DialogText>
                                {i18n.t('Your data stays encrypted with this device’s key while it moves. If the move is interrupted and the folder ever has to be opened again from scratch — or this computer’s secure storage is reset — your recovery key is what unlocks it. Save it in your password manager now.')}</DialogText>
                            <RecoveryKeyCard />
                            <div className="slc-check">
                                <ClCheckbox checked={keySaved} onChange={setKeySaved} label={i18n.t('I’ve saved my recovery key somewhere safe')} />
                            </div>
                        </div>
                    </DialogBody>
                    {error && <DialogError>{error}</DialogError>}
                    <DialogFooter hint={keySaved ? '' : i18n.t('Tick the box to continue.')}>
                        <ClButton variant="ghost" size="sm" onClick={onClose}>{i18n.t('Cancel')}</ClButton>
                        <ClButton size="sm" disabled={!keySaved} onClick={() => void check()}>
                            {mode === 'default' ? i18n.t('Continue') : <><FolderOpen size={14} /> {' '}{i18n.t('Choose a folder…')}</>}
                        </ClButton>
                    </DialogFooter>
                </>
            )}
            {step === 'checking' && (
                <>
                    <DialogHeader icon={<HardDrive size={18} />} title={title} />
                    <DialogBody>
                        <DialogText>{(mode === 'default' ? i18n.t('Checking the default folder…') : i18n.t('Waiting for you to pick a folder, then checking it (a test write, free space and drive type)…'))}</DialogText>
                    </DialogBody>
                    <DialogFooter hint="">
                        <ClButton variant="ghost" size="sm" disabled>{i18n.t('Cancel')}</ClButton>
                        <ClButton size="sm" disabled>{i18n.t('Checking…')}</ClButton>
                    </DialogFooter>
                </>
            )}
            {(step === 'review' || step === 'starting') && pf && (
                <>
                    <DialogHeader icon={<HardDrive size={18} />} tone={pf.problem ? 'danger' : warnings.length ? 'warn' : 'default'} title={title}
                        subtitle={pf.problem ? i18n.t('This folder can’t be used.') : i18n.t('Cipherline restarts to move your data, then opens from the new folder.')} />
                    <DialogBody className="dlg-body--scroll">
                        <div className="dlg-stack">
                            <div className="slc-fromto">
                                <span className="slc-lbl">{i18n.t('From')}</span><div className="slc-path">{info.current}</div>
                                <span className="slc-lbl">{i18n.t('To')}</span><div className="slc-path">{pf.target}</div>
                            </div>
                            {pf.problem ? (
                                <div className="dlg-note dlg-note--danger" role="alert">
                                    <AlertTriangle size={16} aria-hidden="true" />
                                    <span>{preflightProblemText(pf.problem, pf)}</span>
                                </div>
                            ) : (
                                <>
                                    {warnings.map(w => {
                                        const t = warningText(w, pf);
                                        return (
                                            <div key={w} className="dlg-note dlg-note--warn">
                                                {w === 'network' ? <Network size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
                                                <span><b>{t.title}.</b> {t.body}</span>
                                            </div>
                                        );
                                    })}
                                    <div className="slc-facts">
                                        <div><span>{i18n.t('To move')}</span><b>{formatBytes(pf.neededBytes)}</b></div>
                                        <div><span>{i18n.t('Free there')}</span><b>{pf.freeBytes === null ? i18n.t('Unknown') : formatBytes(pf.freeBytes)}</b></div>
                                        {!pf.toDefault && <div><span>{i18n.t('Drive')}</span><b>{kindLabel(pf.kind, pf.fsType)}</b></div>}
                                    </div>
                                    <DialogText>
                                        {i18n.t('Cipherline closes, copies everything, reads the copy back to check it, and only then switches over. The old copy is deleted after that. If anything fails, your data stays where it is now. Keep the drive or share connected until Cipherline opens again.')}</DialogText>
                                    {!pf.toDefault && (
                                        <DialogText>{i18n.t('Use this folder from this computer only; don’t point another computer at it.')}</DialogText>
                                    )}
                                    {needsAck && (
                                        <div className="slc-check">
                                            <ClCheckbox checked={ack} onChange={setAck} label={i18n.t('I understand, use this folder anyway')} />
                                        </div>
                                    )}
                                </>
                            )}
                        </div>
                    </DialogBody>
                    {error && <DialogError>{error}</DialogError>}
                    <DialogFooter hint={step === 'starting' ? i18n.t('Restarting…') : ''}>
                        <ClButton variant="ghost" size="sm" disabled={busy} onClick={onClose}>{i18n.t('Cancel')}</ClButton>
                        {mode === 'folder' && (
                            <ClButton variant="ghost" size="sm" disabled={busy} onClick={() => void check()}>{i18n.t('Choose another folder…')}</ClButton>
                        )}
                        <ClButton size="sm" disabled={busy || !pf.token || (needsAck && !ack)} onClick={() => void start()}>
                            {(step === 'starting' ? i18n.t('Restarting…') : i18n.t('Restart and move'))}
                        </ClButton>
                    </DialogFooter>
                </>
            )}
        </ClModal>
    );
};

export default StorageLocationCard;
