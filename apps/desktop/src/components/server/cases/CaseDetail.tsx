import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { X } from 'lucide-react';
import { ClModal, ClButton, ClConfirm } from '../../cl';
import { DialogBody, DialogFooter } from '../../dialog/DialogFrame';
import { useModalExit } from '../../../hooks/useModalExit';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { categoryLabel } from '../../../utils/modReports';
import { formatFullDateTime } from '../../../utils/a11y/timeFormat';
import { durationLabel } from '../moderate/moderateModel';
import {
    STATUS_WORD, actionLabel, actionTone, canClose, canPardon, caseActor, causeLine, mapCaseError, memberName, reasonLine, shownStatus,
    type CaseDetailData, type ModCase,
} from './casesModel';
import '../../../styles/mod-cases.css';
import * as i18n from '../../../i18n';

export interface CaseDetailProps {
    serverId: string;
    token: string | null;
    caseNumber: number;
    myPermissions: bigint;
    isOwner: boolean;
    /** Bumped by the parent on a `server:case` poke: the open case is fetched again. */
    liveTick?: number;
    onClose: () => void;
    /** Another case was picked from the "caused by" / "led to" links. */
    onOpenCase: (n: number) => void;
    /** A pardon or close went through: the list refreshes. */
    onChanged: () => void;
}

const when = (iso: string | null) => (iso && Number.isFinite(Date.parse(iso)) ? formatFullDateTime(new Date(iso)) : null);

const CaseLink: React.FC<{ c: Pick<ModCase, 'case_number' | 'action' | 'duration_s' | 'status' | 'expires_at'>; onOpen: (n: number) => void }> = ({ c, onOpen }) => (
    <button type="button" className="mk-link mc-link" onClick={() => onOpen(c.case_number)}>
        #{c.case_number} · {actionLabel(c)} <span className="mc-link-st">{STATUS_WORD[shownStatus(c)]}</span>
    </button>
);

/**
 * One case in full (`GET servers/:sid/cases/:n`): what happened, to whom, by whom, the PUBLIC reason, when it ends, the report
 * it answers, and the cases it caused or came from. Actions: Pardon (an open warn, MUTE_MEMBERS) and Close (an open non-warn
 * case, any case viewer). Metadata only: there are no notes and no evidence on a case.
 */
export const CaseDetail: React.FC<CaseDetailProps> = ({ serverId, token, caseNumber, myPermissions, isOwner, liveTick = 0, onClose, onOpenCase, onChanged }) => {
    const { closing, handleClose } = useModalExit(onClose, 200);
    const toast = useToast();
    const [data, setData] = useState<CaseDetailData | null>(null);
    const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'missing'>('loading');
    const [busy, setBusy] = useState(false);
    const [confirmPardon, setConfirmPardon] = useState(false);
    const [nonce, setNonce] = useState(0);
    const headers = { Authorization: `Bearer ${token}` };

    useEffect(() => {
        if (!token) return;
        const ctl = new AbortController();
        setPhase(p => (p === 'ready' ? p : 'loading'));
        axios.get(apiUrl`/servers/${serverId}/cases/${caseNumber}`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal })
            .then(r => { setData(r.data as CaseDetailData); setPhase('ready'); })
            .catch(e => { if (axios.isCancel(e)) return; setPhase(mapCaseError(e).kind === 'not_found' ? 'missing' : 'error'); });
        return () => ctl.abort();
    }, [serverId, token, caseNumber, nonce, liveTick]);

    const patch = useCallback(async (status: 'revoked' | 'closed') => {
        if (!token || busy) return;
        setBusy(true);
        try {
            await axios.patch(apiUrl`/servers/${serverId}/cases/${caseNumber}`, { status }, { headers });
            toast.push({ kind: 'success', message: status === 'revoked' ? i18n.t('Case #{caseNumber} pardoned. It no longer counts.', { caseNumber }) : i18n.t('Case #{caseNumber} closed.', { caseNumber }) });
            onChanged();
            setNonce(n => n + 1);
        } catch (e) {
            const err = mapCaseError(e);
            toast.push({ kind: 'error', message: err.message });
            if (err.kind === 'not_open' || err.kind === 'not_found') { onChanged(); setNonce(n => n + 1); }
        } finally { setBusy(false); setConfirmPardon(false); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, busy, serverId, caseNumber, toast, onChanged]);

    const c = data;
    const status = c ? shownStatus(c) : 'active';
    const pardon = c ? canPardon(c, myPermissions, isOwner) : false;
    const close = c ? canClose(c) : false;
    const cause = c ? causeLine(c) : null;

    return (
        <ClModal open={!closing} onClose={handleClose} width={540} label={i18n.t('Case #{caseNumber}', { caseNumber })} cardClassName="dlg-card mc-detail-card">
            <div className="mc-detail-head">
                <h2 className="mc-detail-title">{i18n.t('Case #{caseNumber}', { caseNumber })}</h2>
                {c && <span className={`mc-tag is-${actionTone(c.action)}`}>{actionLabel(c)}</span>}
                {c && <span className={`mc-st is-${status}`} data-testid="mc-detail-status">{STATUS_WORD[status]}</span>}
            </div>
            <DialogBody className="mc-detail-body">
                {phase === 'loading' && <div className="mc-detail-note" role="status">{i18n.t('Loading…')}</div>}
                {phase === 'missing' && <div className="mc-detail-note" role="alert">{i18n.t('That case no longer exists. Cases are removed a year after they end.')}</div>}
                {phase === 'error' && <div className="mc-detail-note" role="alert">{i18n.t('The case did not load.')}{' '}<button type="button" className="mk-link" onClick={() => setNonce(n => n + 1)}>{i18n.t('Try again')}</button></div>}
                {phase === 'ready' && c && (
                    <>
                        <dl className="mc-dl">
                            <div><dt>{i18n.t('Member')}</dt><dd>{memberName(c)}{c.target_discriminator != null && c.target_username ? <span className="mc-disc">#{c.target_discriminator}</span> : null}</dd></div>
                            <div><dt>{i18n.t('Done by')}</dt><dd>{caseActor(c)}</dd></div>
                            <div className="is-wide"><dt>{i18n.t('Reason')}</dt><dd className={c.reason ? undefined : 'is-none'} data-testid="mc-detail-reason">{reasonLine(c)}</dd></div>
                            {c.duration_s ? <div><dt>{i18n.t('Length')}</dt><dd>{durationLabel(c.duration_s)}</dd></div> : null}
                            {c.expires_at ? <div><dt>{(status === 'expired' ? i18n.t('Expired') : i18n.t('Ends'))}</dt><dd>{when(c.expires_at)}</dd></div> : null}
                            <div><dt>{i18n.t('Opened')}</dt><dd>{when(c.created_at)}</dd></div>
                            {c.ended_at ? <div><dt>{i18n.t('Ended')}</dt><dd>{when(c.ended_at)}</dd></div> : null}
                            {cause && <div className="is-wide"><dt>{i18n.t('How it happened')}</dt><dd>{cause}{c.parent_case_number ? <> <button type="button" className="mk-link mc-link" onClick={() => onOpenCase(c.parent_case_number!)}>{i18n.t('Open case #{parent_case_number}', { parent_case_number: c.parent_case_number })}</button></> : null}</dd></div>}
                            {c.report && (
                                <div className="is-wide"><dt>{i18n.t('Report')}</dt><dd data-testid="mc-detail-report">{categoryLabel(c.report.category)} · {c.report.status}{when(c.report.created_at) ? ` · ${when(c.report.created_at)}` : ''}</dd></div>
                            )}
                        </dl>
                        {c.triggered_cases.length > 0 && (
                            <section className="mc-sec" aria-label={i18n.t('Caused by this case')}>
                                <h3 className="mc-sec-h">{i18n.t('Led to')}</h3>
                                <ul className="mc-links" data-testid="mc-triggered">{c.triggered_cases.map(t => <li key={t.case_number}><CaseLink c={t} onOpen={onOpenCase} /></li>)}</ul>
                            </section>
                        )}
                        <p className="mc-public">{i18n.t('The reason is public: {memberName} can see it. Cases keep no private notes and no evidence.', { memberName: memberName(c) })}</p>
                        {c.action === 'warn' && c.status === 'open' && !pardon && <p className="mc-public">{i18n.t('Pardoning a warning needs the Time out members permission.')}</p>}
                    </>
                )}
            </DialogBody>
            <DialogFooter hint={close ? i18n.t('Closing doesn\'t lift a timeout or ban.') : pardon ? i18n.t('A pardoned warning stops counting.') : undefined}>
                <ClButton variant="ghost" size="sm" onClick={handleClose}>{i18n.t('Close window')}</ClButton>
                {pardon && <ClButton variant="primary" size="sm" loading={busy} onClick={() => setConfirmPardon(true)}>{i18n.t('Pardon warning')}</ClButton>}
                {close && <ClButton variant="primary" size="sm" loading={busy} onClick={() => void patch('closed')}>{i18n.t('Close case')}</ClButton>}
            </DialogFooter>
            <button type="button" className="mk-iconbtn mc-x" aria-label={i18n.t('Close')} onClick={handleClose}><X size={16} /></button>
            <ClConfirm
                open={confirmPardon}
                onClose={() => setConfirmPardon(false)}
                onConfirm={() => void patch('revoked')}
                loading={busy}
                title={i18n.t('Pardon case #{caseNumber}?', { caseNumber })}
                message={i18n.t('It stops counting toward the warn ladder right away. An automatic timeout or ban it already caused stays until you lift it.')}
                confirmLabel={i18n.t('Pardon')}
            />
        </ClModal>
    );
};
