import React, { useEffect, useRef, useState } from 'react';
import { HardDrive, RefreshCw } from 'lucide-react';
import { ClButton } from './ClButton';
import { ClModal } from './cl/ClModal';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from './dialog/DialogFrame';
import { storageLocationApi, type StorageStatusEvent } from '../utils/storageLocation';
import '../styles/storage-location.css';
import { t } from '../i18n';

type State = 'ok' | 'unreachable' | 'back';

/**
 * The data folder the user chose (another drive, a network share) stopped
 * answering while the app is running. Main checks it every 15 s
 * (electron/storage-location-ipc.ts) and tells us when that changes.
 *
 * While it is gone nothing new can be saved, so this blocks the app with
 * "check again" / "restart" (a restart with the folder still missing lands on
 * the storage shell, which offers "find the folder" and "use the default").
 * When it comes back we ask for a restart, because the database files may
 * have hit errors while the drive was gone.
 *
 * Mounted at the App root so it also covers sign-in and the loading screen.
 */
export const StorageUnreachableHost: React.FC = () => {
    const api = storageLocationApi();
    const [state, setState] = useState<State>('ok');
    const [checking, setChecking] = useState(false);
    const [dir, setDir] = useState('');
    // ClButton takes no ref; focus "Check again" (the safe default) through its wrapper.
    const checkWrap = useRef<HTMLSpanElement>(null);
    const checkRef = useRef<{ readonly current: HTMLElement | null }>({ get current() { return checkWrap.current?.querySelector('button') ?? null; } }).current;

    useEffect(() => {
        if (!api) return;
        return api.onStatus((e: StorageStatusEvent) => {
            setState(prev => (e.reachable ? (prev === 'unreachable' ? 'back' : prev) : 'unreachable'));
            if (!e.reachable) api.get().then(i => setDir(i.current)).catch(() => {});
        });
    }, [api]);

    if (!api || state === 'ok') return null;

    const recheck = async () => {
        setChecking(true);
        try {
            const r = await api.recheck();
            setState(r.reachable ? 'back' : 'unreachable');
        } catch { /* stay as we are */ } finally {
            setChecking(false);
        }
    };
    const restart = () => { void api.restart(); };

    if (state === 'back') {
        return (
            <ClModal open onClose={() => setState('ok')} width={480} label={t('Your data folder is back')} cardClassName="dlg-card" overlayStyle={{ zIndex: 10050 }}>
                <DialogHeader icon={<HardDrive size={18} />} tone="ok" title={t('Your data folder is back')} />
                <DialogBody>
                    <DialogText>
                        {t('Restart Cipherline so it can safely reopen your data. Anything that couldn’t be saved while the folder was gone may need a restart to be saved now.')}</DialogText>
                </DialogBody>
                <DialogFooter hint="">
                    <ClButton variant="ghost" size="sm" onClick={() => setState('ok')}>{t('Later')}</ClButton>
                    <ClButton size="sm" onClick={restart}>{t('Restart now')}</ClButton>
                </DialogFooter>
            </ClModal>
        );
    }

    return (
        <ClModal open onClose={() => {}} closeOnOverlay={false} width={520} label={t('Can’t reach your data folder')} initialFocusRef={checkRef} cardClassName="dlg-card" overlayStyle={{ zIndex: 10050 }}>
            <DialogHeader icon={<HardDrive size={18} />} tone="warn" title={t('Can’t reach your data folder')}
                subtitle={t('Cipherline can’t save anything new until it’s back.')} />
            <DialogBody>
                <div className="dlg-stack">
                    <DialogText>{t('Your history and this device’s keys are kept in:')}</DialogText>
                    {dir && <div className="slc-path">{dir}</div>}
                    <DialogText>
                        {t('The drive may be unplugged, or the network share may be offline. Reconnect it and check again. Nothing has been deleted.')}</DialogText>
                </div>
            </DialogBody>
            <DialogFooter hint={checking ? t('Checking…') : ''}>
                <ClButton variant="ghost" size="sm" onClick={restart}>{t('Restart Cipherline')}</ClButton>
                <span ref={checkWrap} style={{ display: 'contents' }}><ClButton size="sm" disabled={checking} onClick={() => void recheck()}><RefreshCw size={14} /> {' '}{t('Check again')}</ClButton></span>
            </DialogFooter>
        </ClModal>
    );
};

export default StorageUnreachableHost;
