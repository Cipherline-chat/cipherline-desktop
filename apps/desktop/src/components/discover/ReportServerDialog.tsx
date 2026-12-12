import React, { useId, useRef, useState } from 'react';
import { Flag, ShieldAlert } from 'lucide-react';
import { ClButton, ClModal, ClSelect, ClTextarea } from '../cl';
import { DialogBody, DialogFooter, DialogHeader, DialogError, useInitialFocus } from '../dialog/DialogFrame';
import { DialogField, DialogForm, DialogNote, DialogStack } from '../dialog/DialogExtras';
import { BusyLabel } from '../dialog/BusyLabel';
import { useModalExit } from '../../hooks/useModalExit';
import { REPORT_REASON_LABEL, errorText, reportServer, type PublicListing } from './discoveryApi';
import { t } from '../../i18n';

const REASONS = ['spam', 'harassment', 'hate', 'violence', 'impersonation', 'terrorism', 'ncii', 'csam', 'grooming', 'trafficking', 'other'] as const;
const CHILD_SAFETY = new Set(['csam', 'grooming', 'trafficking']);
const DETAIL_MAX = 1000;

/**
 * "Report server" from Discover. It files an ordinary Cipherline report (Trust & Safety sees it in the reports queue,
 * child-safety reasons raise the same urgent alerts as any other report) and counts against the server in the admin
 * Discover queue. It carries only what the reporter types: Cipherline cannot read the server's messages, so the
 * reporter's words are the evidence. Anyone can report a listed server; nobody can see who reported.
 */
export const ReportServerDialog: React.FC<{
    listing: PublicListing;
    token: string | null;
    onDone: () => void;
    onClose: () => void;
}> = ({ listing, token, onDone, onClose }) => {
    const { closing, handleClose } = useModalExit(onClose, 220);
    const [reason, setReason] = useState<string>('');
    const [detail, setDetail] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [tried, setTried] = useState(false);
    const headRef = useRef<HTMLDivElement>(null);
    useInitialFocus(headRef, !closing);
    const detailId = useId();

    const submit = async () => {
        setTried(true);
        if (!reason || busy) return;
        setBusy(true); setError(null);
        try {
            await reportServer(token, { server_id: listing.server_id, report_type: reason, description: detail.trim() || undefined });
            onDone();
            onClose();
        } catch (e) {
            setError(errorText(e, t('Couldn’t send the report. Try again.')));
        } finally {
            setBusy(false);
        }
    };

    return (
        <ClModal open={!closing} onClose={() => { if (!busy) handleClose(); }} width={480} label={t('Report {name}', { name: listing.name })}
            cardClassName="dlg-card" overlayStyle={{ zIndex: 10002 }}>
            <DialogForm onSubmit={() => void submit()} data-testid="dsc-report">
                <div ref={headRef} tabIndex={-1} style={{ outline: 'none' }}>
                    <DialogHeader icon={<Flag size={18} strokeWidth={2.2} />} tone="danger" title={t('Report {name}', { name: listing.name })}
                        subtitle={t('Cipherline’s safety team reviews every report.')} />
                </div>
                <DialogBody>
                    <DialogStack>
                        <DialogField label={t('What’s wrong?')} error={tried && !reason ? t('Pick a reason.') : undefined}>
                            <ClSelect<string> value={reason} ariaLabel={t('What’s wrong?')} placeholder={t('Pick a reason')} style={{ width: '100%' }}
                                options={REASONS.map(r => ({ value: r, label: REPORT_REASON_LABEL[r] }))} onChange={v => setReason(v)} />
                        </DialogField>
                        {CHILD_SAFETY.has(reason) && (
                            <DialogNote tone="danger" icon={<ShieldAlert size={15} />} role="note">
                                {t('This goes to the safety team first, at once. If a child is in danger right now, also call your local emergency number.')}
                            </DialogNote>
                        )}
                        <DialogField label={t('Tell us more')} htmlFor={detailId} aside={`${detail.length}/${DETAIL_MAX}`}
                            help={t('Cipherline can’t read this server’s messages, so what you write here is what the team goes on. Say what you saw and where.')}>
                            <ClTextarea id={detailId} rows={4} maxLength={DETAIL_MAX} value={detail} onChange={e => setDetail(e.target.value)} />
                        </DialogField>
                    </DialogStack>
                </DialogBody>
                {error && <DialogError>{error}</DialogError>}
                <DialogFooter hint={t('The server won’t know who reported it.')}>
                    <ClButton variant="ghost" size="sm" disabled={busy} onClick={handleClose}>{t('Cancel')}</ClButton>
                    <ClButton type="submit" size="sm" variant="danger" className="dlg-busy" disabled={busy}>
                        <BusyLabel busy={busy}>{t('Send report')}</BusyLabel>
                    </ClButton>
                </DialogFooter>
            </DialogForm>
        </ClModal>
    );
};
