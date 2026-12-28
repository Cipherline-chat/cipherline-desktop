import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DatabaseBackup } from 'lucide-react';
import { ClButton } from './ClButton';
import { ClModal } from './cl/ClModal';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from './dialog/DialogFrame';
import { intlLocale, t } from '../i18n';
import { requestOpenSettings } from '../utils/openSettingsRequest';
import { formatDateTime } from '../utils/a11y/timeFormat';
import { restartApp } from '../utils/restartApp';
import { onStoreLost, storeNoticeSeen, storeSafetyInfo, type StoreNotice } from '../utils/storeSafety';

/**
 * Says what happened to this device's data (utils/storeSafety.ts):
 *  - a safe copy was put back at this start, so the newest messages may be
 *    missing. Stays until it is read, across restarts;
 *  - the store was lost while the app was running. Nothing can be saved until
 *    a restart puts the copy back, so this blocks the app.
 * Mounted at the App root, so it covers sign-in as well.
 */
export const StoreSafetyHost: React.FC<{ signedIn: boolean }> = ({ signedIn }) => {
    const [notice, setNotice] = useState<StoreNotice | null>(() => storeSafetyInfo()?.notice ?? null);
    // Lost at start is main.tsx's business: it never gets as far as this.
    const [lost, setLost] = useState(false);
    const [restarting, setRestarting] = useState(false);
    // Enter closes the notice; it must not open the settings.
    const okWrap = useRef<HTMLSpanElement>(null);
    const okButton = useMemo(() => ({ get current() { return okWrap.current?.querySelector('button') ?? null; } }), []);
    useEffect(() => onStoreLost(() => setLost(true)), []);

    if (lost) {
        return (
            <ClModal open onClose={() => {}} closeOnOverlay={false} width={480} label={t('Restart to get your data back')} cardClassName="dlg-card" overlayStyle={{ zIndex: 10050 }}>
                <DialogHeader icon={<DatabaseBackup size={18} />} tone="warn" title={t('Restart to get your data back')} />
                <DialogBody>
                    <DialogText>
                        {t('The data on this device was just damaged. Cipherline keeps a safe copy and puts it back when it restarts. Until then, nothing new can be saved here.')}</DialogText>
                </DialogBody>
                <DialogFooter hint="">
                    <ClButton size="sm" disabled={restarting} onClick={() => { setRestarting(true); void restartApp(); }}>{t('Restart now')}</ClButton>
                </DialogFooter>
            </ClModal>
        );
    }
    if (!notice) return null;

    const close = () => { setNotice(null); storeNoticeSeen(); };
    const title = notice.kind === 'restored' ? t('Your data was put back') : t('Some new messages may be missing');
    const when = notice.at === null ? null : formatDateTime(notice.at, intlLocale(), { dateStyle: 'medium', timeStyle: 'short' });
    return (
        <ClModal open onClose={close} closeOnOverlay={false} width={500} label={title} cardClassName="dlg-card" overlayStyle={{ zIndex: 10050 }} initialFocusRef={okButton}>
            <DialogHeader icon={<DatabaseBackup size={18} />} tone="warn" title={title} />
            <DialogBody>
                <div className="dlg-stack">
                    <DialogText>
                        {notice.kind === 'restored'
                            ? t('The data on this device was damaged, so Cipherline put back its safe copy.')
                            : t('The newest part of the data on this device couldn’t be read, so Cipherline opened it without that part.')}
                    </DialogText>
                    <DialogText>
                        {when
                            ? t('Everything up to {when} is here. Messages from after that may be missing on this device.', { when })
                            : t('The newest messages may be missing on this device.')}
                    </DialogText>
                    {signedIn && <DialogText>{t('If you have a newer backup, you can restore it in Settings → Storage.')}</DialogText>}
                </div>
            </DialogBody>
            <DialogFooter hint="">
                {signedIn && <ClButton variant="ghost" size="sm" onClick={() => { close(); requestOpenSettings('storage'); }}>{t('Open backups')}</ClButton>}
                <span ref={okWrap} style={{ display: 'contents' }}><ClButton size="sm" onClick={close}>{t('OK')}</ClButton></span>
            </DialogFooter>
        </ClModal>
    );
};

export default StoreSafetyHost;
