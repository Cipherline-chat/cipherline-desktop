/**
 * Report a bot's PROFILE (contract 9.5.f): its status line, bio, name or picture. Goes to Cipherline's team through the
 * ordinary report route (`POST /v1/reports` with `profile_field`); the server copies what the field shows right now
 * into the report itself, so the reporter never has to (and cannot) supply it. Messages from a bot are reported from
 * the message, as for anyone.
 */
import React, { useState } from 'react';
import { Flag } from 'lucide-react';
import { ClButton, ClModal, ClSelect, ClTextarea, type ClSelectOption } from '../cl';
import { DialogBody, DialogError, DialogField, DialogFooter, DialogHeader, DialogOk } from '../dialog/DialogFrame';
import { appsApi, AppsApiError } from '../../utils/apps/appsApi';
import { appsSession } from '../../utils/apps/appsClient';
import { REPORT_CATEGORIES } from '../../utils/reportCategories';
import { t } from '../../i18n';

export type BotProfileField = 'bot_status' | 'bot_bio' | 'bot_name' | 'bot_picture';

const FIELDS = (): ClSelectOption<BotProfileField>[] => [
    { value: 'bot_status', label: t('Its status line') },
    { value: 'bot_bio', label: t('Its bio') },
    { value: 'bot_name', label: t('Its name') },
    { value: 'bot_picture', label: t('Its picture or banner') },
];

export const ReportBotProfileDialog: React.FC<{
    botUserId: string;
    botName: string;
    initialField?: BotProfileField;
    onClose: () => void;
}> = ({ botUserId, botName, initialField = 'bot_status', onClose }) => {
    const [field, setField] = useState<BotProfileField>(initialField);
    const [reason, setReason] = useState<string>('');
    const [details, setDetails] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [done, setDone] = useState(false);
    const reasons: ClSelectOption<string>[] = [{ value: '', label: t('Choose a reason') }, ...REPORT_CATEGORIES.map((c) => ({ value: c.value, label: c.label }))];

    const send = async () => {
        const token = appsSession()?.token;
        if (!token || !reason) return;
        setBusy(true); setErr(null);
        try {
            await appsApi.report(token, { reported_user_id: botUserId, report_type: reason, profile_field: field, ...(details.trim() ? { description: details.trim().slice(0, 2000) } : {}) });
            setDone(true);
        } catch (e) {
            setErr(e instanceof AppsApiError && e.code === 'RATE_LIMITED' ? t('Slow down a little, then try again.') : t('That did not work. Try again.'));
        } finally { setBusy(false); }
    };

    return (
        <ClModal open onClose={onClose} width={460} label={t('Report {app}', { app: botName })} cardClassName="dlg-card">
            <DialogHeader tone="danger" icon={<Flag size={18} />} title={t('Report {app}', { app: botName })} subtitle={t('For something on this bot\'s profile. Report its messages from the message itself.')} />
            <DialogBody className="dlg-body--fields">
                {done ? (
                    <DialogOk>{t('Thanks. Cipherline\'s team will look at it. What the profile shows right now is saved with your report.')}</DialogOk>
                ) : (
                    <>
                        <DialogField label={t('What is wrong')}>
                            <ClSelect<BotProfileField> value={field} onChange={setField} options={FIELDS()} ariaLabel={t('What is wrong')} style={{ width: '100%' }} />
                        </DialogField>
                        <DialogField label={t('Reason')}>
                            <ClSelect<string> value={reason} onChange={setReason} options={reasons} ariaLabel={t('Reason')} style={{ width: '100%' }} />
                        </DialogField>
                        <DialogField label={t('Details (optional)')} htmlFor="bot-report-details">
                            <ClTextarea id="bot-report-details" rows={3} maxLength={2000} value={details} onChange={(e) => setDetails(e.target.value)} />
                        </DialogField>
                    </>
                )}
            </DialogBody>
            {err && <DialogError>{err}</DialogError>}
            <DialogFooter>
                {done ? (
                    <ClButton size="sm" onClick={onClose}>{t('Close')}</ClButton>
                ) : (
                    <>
                        <ClButton variant="ghost" size="sm" onClick={onClose}>{t('Cancel')}</ClButton>
                        <ClButton variant="danger" size="sm" disabled={busy || !reason} onClick={() => void send()}>{busy ? t('Sending…') : t('Send report')}</ClButton>
                    </>
                )}
            </DialogFooter>
        </ClModal>
    );
};
