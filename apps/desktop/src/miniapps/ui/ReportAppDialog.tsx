/**
 * Reporting a whole app to Cipherline (`POST installs/:id/report`, the body of a file report): a reason from the same
 * list as every other report, an optional note, and a thank-you. The note stays on every failure.
 */
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Flag } from 'lucide-react';
import { ClButton, ClModal, ClSelect, ClTextarea } from '../../components/cl';
import { DialogBody, DialogError, DialogField, DialogFooter, DialogHeader, DialogText } from '../../components/dialog/DialogFrame';
import { t } from '../../i18n';
import { REPORT_CATEGORIES } from '../../utils/reportCategories';
import { miniappsApi } from '../api';
import { appReportFailure, closeAppReport, currentAppReport, subscribeAppReport } from './reportApp';

const Form: React.FC<{ token: string; installId: string; name: string }> = ({ token, installId, name }) => {
    const [reason, setReason] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [sent, setSent] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = () => {
        if (!reason) return;
        setBusy(true); setError(null);
        miniappsApi.reportApp(token, installId, reason, note.trim() || undefined)
            .then(() => setSent(true), (e) => setError(appReportFailure(e)))
            .finally(() => setBusy(false));
    };
    const title = sent ? t('Thank you') : t('Report {app}', { app: name });
    return (
        <ClModal open onClose={closeAppReport} cardClassName="dlg-card" width={440} label={title}>
            <DialogHeader icon={<Flag size={18} />} title={title} />
            <DialogBody>
                {sent ? <DialogText>{t('Cipherline looks at {app}. If it should not be here it is switched off for everyone.', { app: name })}</DialogText> : (
                    <>
                        <DialogField label={t('Reason')}>
                            <ClSelect<string>
                                value={reason}
                                onChange={(v) => { setReason(v); setError(null); }}
                                options={[{ value: '', label: t('Select a reason…') }, ...REPORT_CATEGORIES.map((c) => ({ value: c.value, label: c.label }))]}
                                ariaLabel={t('Reason')}
                                style={{ width: '100%' }}
                            />
                        </DialogField>
                        <DialogField label={t('Note (optional)')} htmlFor="app-report-note">
                            <ClTextarea id="app-report-note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} style={{ width: '100%', height: 80, resize: 'none' }} />
                        </DialogField>
                        <DialogText>{t('Cipherline gets the app\'s name, this reason and your note. Don\'t put anything private in it.')}</DialogText>
                    </>
                )}
            </DialogBody>
            {error && <DialogError>{error}</DialogError>}
            <DialogFooter>
                {sent ? <ClButton size="sm" onClick={closeAppReport}>{t('Close')}</ClButton> : (
                    <>
                        <ClButton variant="ghost" size="sm" onClick={closeAppReport}>{t('Cancel')}</ClButton>
                        <ClButton size="sm" disabled={!reason || busy} onClick={send}>{t('Send')}</ClButton>
                    </>
                )}
            </DialogFooter>
        </ClModal>
    );
};

export const ReportAppDialog: React.FC<{ token: string | null }> = ({ token }) => {
    const ask = useSyncExternalStore(subscribeAppReport, currentAppReport, currentAppReport);
    useEffect(() => () => closeAppReport(), [token]);
    return ask && token ? <Form key={ask.installId} token={token} {...ask} /> : null;
};
