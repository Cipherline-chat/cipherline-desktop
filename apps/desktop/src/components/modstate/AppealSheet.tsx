/**
 * The member's appeal sheet (docs/plans/mod-ux-build3c-api.md; SPEC 9 "Appeal"). One modal for every state of an appeal: compose, sent, decided,
 * cooling down, unavailable. The text is sealed on THIS device to the moderators' drop box (utils/modAppeals/dropBox.ts) before anything leaves it.
 *
 * `AppealSheetView` is presentational (the layout harness renders it with fixtures); `AppealSheet` loads the live state and sends.
 * Tones: info (a step you can take, good news), wait (with the moderators, try later), closed (a door that is shut, said kindly). Never red.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clock, Hourglass, Lock, LifeBuoy, ShieldCheck } from 'lucide-react';
import { ClModal, ClTextarea } from '../cl';
import { DialogBody, DialogField, DialogFooter, DialogHeader, DialogText } from '../dialog/DialogFrame';
import { useAuth } from '../../contexts/AuthContext';
import secureLocalStore from '../../utils/secureLocalStore';
import * as copy from '../../utils/modState/copy';
import { formatDayTime } from '../../utils/modState/formatUntil';
import { APPEAL_TEXT_MAX } from '../../utils/modAppeals/dropBox';
import { fetchAppealContext, submitAppeal, type AppealContext } from '../../utils/modAppeals/appealApi';
import { readReply, sendAppeal, type KeyStore, type SendResult } from '../../utils/modAppeals/appealFlow';
import { appealViewOf, toneOf, type AppealView } from '../../utils/modAppeals/appealView';
import { ModStateButton, type ModTone } from './ModState';
import * as i18n from '../../i18n';

const ICON = 18;
const toneAttr = (t: ModTone): string => (t === 'wait' ? '' : t);

export interface ReplyState { text: string | null; lost: boolean }

export function AppealSheetView({ serverName, view, now, text, onText, busy, failMsg, reply, onSend, onClose }: {
    serverName: string;
    view: AppealView;
    now: number;
    text: string;
    onText: (t: string) => void;
    busy: boolean;
    failMsg: string | null;
    reply: ReplyState;
    onSend: () => void;
    onClose: () => void;
}) {
    const tone = toneOf(view);
    const taRef = useRef<HTMLTextAreaElement>(null);
    const count = [...text].length;
    const over = count > APPEAL_TEXT_MAX;
    const canSend = !busy && text.trim().length > 0 && !over;

    let icon = <LifeBuoy size={ICON} />; let title: string = copy.appealTitle(serverName);
    let body: React.ReactNode = null;
    switch (view.kind) {
        case 'loading': icon = <Hourglass size={ICON} />; body = <div className="dlg-text" role="status">{i18n.t('Checking…')}</div>; break;
        case 'error': icon = <Clock size={ICON} />; title = copy.APPEAL_NOT_READY_TITLE; body = <div className="dlg-text" role="alert">{copy.APPEAL_LOAD_ERROR}</div>; break;
        case 'pending':
            icon = <Hourglass size={ICON} />; title = copy.APPEAL_SENT_TITLE;
            body = <DialogText>{copy.appealSentBody(serverName, formatDayTime(view.sentAt, now))}</DialogText>;
            break;
        case 'accepted':
            icon = <Check size={ICON} />; title = copy.APPEAL_ACCEPTED_TITLE;
            body = <><DialogText>{copy.APPEAL_ACCEPTED_BODY}</DialogText><ReplyBlock reply={reply} /></>;
            break;
        case 'rejected':
            icon = <Lock size={ICON} />; title = copy.APPEAL_REJECTED_TITLE;
            body = <><DialogText>{copy.appealRejectedBody(view.nextAt ? formatDayTime(view.nextAt, now) : null)}</DialogText><ReplyBlock reply={reply} /></>;
            break;
        case 'unavailable':
            icon = view.why === 'not_ready' ? <Clock size={ICON} /> : <Lock size={ICON} />;
            title = view.why === 'off' ? copy.APPEAL_OFF_TITLE : view.why === 'ended' ? copy.APPEAL_ENDED_TITLE : copy.APPEAL_NOT_READY_TITLE;
            body = <DialogText>{view.why === 'off' ? copy.appealOff(serverName) : view.why === 'ended' ? copy.APPEAL_ENDED_BODY : copy.appealNotReady(serverName)}</DialogText>;
            break;
        case 'compose':
            body = (
                <>
                    <DialogText>{view.afterRejected ? copy.APPEAL_AFTER_REJECTED : copy.APPEAL_COMPOSE_LEAD}</DialogText>
                    <div className="ms-appeal__field">
                        <DialogField label={i18n.t('Your appeal')} htmlFor="ms-appeal-text"
                            help={<span id="ms-appeal-priv" className="ms-appeal__priv"><ShieldCheck size={14} aria-hidden="true" /> {copy.appealPrivacy(serverName)}</span>}>
                            <ClTextarea
                                id="ms-appeal-text" ref={taRef} className="ms-appeal__ta" rows={6} value={text} placeholder={copy.APPEAL_PLACEHOLDER}
                                onChange={(e) => onText(e.target.value)} disabled={busy} aria-describedby="ms-appeal-priv ms-appeal-count" data-testid="appeal-text"
                            />
                        </DialogField>
                    </div>
                    {failMsg && <div className="ms-appeal__fail" role="alert" data-testid="appeal-fail">{failMsg}</div>}
                </>
            );
            break;
    }

    // The standard Cipherline pop-up (owner's UX round 2026-12-02, mark 27): the house header / body / footer inside ClModal's dlg-card.
    // The tone stays the member family's (info / wait / closed, never red): it tints the header tile and the text box's focus ring.
    return (
        <div className="ms ms-appeal" data-tone={toneAttr(tone)} data-testid="appeal-sheet" data-view={view.kind}>
            <DialogHeader icon={icon} title={title} titleId="ms-appeal-title" />
            <DialogBody>{body}</DialogBody>
            <DialogFooter hint={view.kind === 'compose'
                ? <span id="ms-appeal-count" className="ms-appeal__count" data-over={over ? '' : undefined} aria-live="off">{copy.appealCount(count, APPEAL_TEXT_MAX)}</span>
                : null}>
                {view.kind === 'compose' ? (
                    <>
                        <ModStateButton onClick={onClose} disabled={busy}>{copy.APPEAL_CANCEL}</ModStateButton>
                        <ModStateButton primary onClick={onSend} disabled={!canSend}>{busy ? copy.APPEAL_SENDING : copy.APPEAL_SEND}</ModStateButton>
                    </>
                ) : (
                    <ModStateButton primary onClick={onClose}>{(view.kind === 'error' ? i18n.t('Close') : i18n.t('Got it'))}</ModStateButton>
                )}
            </DialogFooter>
        </div>
    );
}

function ReplyBlock({ reply }: { reply: ReplyState }) {
    return (
        <blockquote className="ms-quote" data-testid="appeal-reply">
            <span className="ms-quote__l">{copy.APPEAL_REPLY_LABEL}</span>
            {reply.text ?? (reply.lost ? copy.APPEAL_REPLY_LOST : copy.APPEAL_NO_REPLY)}
        </blockquote>
    );
}

const deviceKeys: KeyStore = {
    get: (n) => { try { return secureLocalStore.getItem(n); } catch { return null; } },
    set: (n, v) => { try { secureLocalStore.setItem(n, v); } catch { /* cold store: the reply simply cannot be read later */ } },
    remove: (n) => { try { secureLocalStore.removeItem(n); } catch { /* nothing to remove */ } },
};

/** The live sheet: loads the case's appeal state, seals and sends, and opens the moderators' answer with the key kept on this device. */
export function AppealSheet({ open, onClose, serverId, serverName, caseNumber, onChanged }: {
    open: boolean; onClose: () => void; serverId: string; serverName: string; caseNumber: number; onChanged?: () => void;
}) {
    const { token, userId } = useAuth();
    const [ctx, setCtx] = useState<AppealContext | null>(null);
    const [failed, setFailed] = useState(false);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [failMsg, setFailMsg] = useState<string | null>(null);
    const [reply, setReply] = useState<ReplyState>({ text: null, lost: false });
    const [now] = useState(() => Date.now());

    const load = useCallback(async () => {
        if (!token) return;
        const r = await fetchAppealContext(token, serverId, caseNumber);
        if (!r.ok) { setFailed(true); return; }
        setFailed(false); setCtx(r.ctx);
        if (r.ctx.appeal?.reply && userId) {
            const t = await readReply({ ctx: r.ctx, serverId, userId, keys: deviceKeys });
            setReply({ text: t, lost: t === null });
        } else setReply({ text: null, lost: false });
    }, [token, userId, serverId, caseNumber]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- a fresh load every time the sheet opens
    useEffect(() => { if (open) { setCtx(null); setFailed(false); setFailMsg(null); void load(); } }, [open, load]);

    const view = useMemo(() => appealViewOf(ctx, failed), [ctx, failed]);

    const send = async () => {
        if (!ctx || !token || !userId || busy) return;
        setBusy(true); setFailMsg(null);
        const r: SendResult = await sendAppeal({
            ctx, serverId, userId, text, keys: deviceKeys,
            submit: (epoch, env) => submitAppeal(token, serverId, caseNumber, epoch, env),
        });
        setBusy(false);
        if (r.ok) { setText(''); onChanged?.(); await load(); return; }
        if (r.reason === 'stale' || r.reason === 'pending' || r.reason === 'cooldown' || r.reason === 'closed' || r.reason === 'off') await load();
        setFailMsg(copy.APPEAL_FAIL[r.reason] ?? copy.APPEAL_FAIL.failed);
    };

    return (
        <ClModal open={open} onClose={() => { if (!busy) onClose(); }} width={520} label={copy.appealTitle(serverName)} cardClassName="dlg-card">
            <AppealSheetView serverName={serverName} view={view} now={now} text={text} onText={setText} busy={busy} failMsg={failMsg} reply={reply} onSend={() => void send()} onClose={onClose} />
        </ClModal>
    );
}
