import React, { useEffect, useState } from 'react';
import { Check, LifeBuoy, ShieldCheck } from 'lucide-react';
import { ClConfirm } from '../cl';
import { Permissions, hasPermission } from '@cipherline/shared';
import { APPEAL_ABOUT } from '../../utils/modAppeals/appealAbout';
import { decideAppeal, type AppealRow } from '../../utils/modAppeals/appealApi';
import { REPLY_TEXT_MAX, sealReply } from '../../utils/modAppeals/dropBox';
import { openAppealRow, type OpenedAppeal } from '../../utils/modAppeals/openRow';
import { realKeyIo } from '../../utils/modAppeals/realKeyIo';
import { useDropBox, type DropBoxState } from './useDropBox';
import { useToast } from '../../contexts/ToastContext';
import { t } from '../../i18n';

/**
 * One appeal in the Mod inbox (docs/plans/mod-ux-build3c-api.md). The text is opened ON THIS DEVICE with the mod-inbox epoch key; the server only
 * ever held ciphertext. The moderator answers with an optional message (sealed under a key the appellant put inside the appeal) and either accepts
 * (the ban or timeout is lifted by the server, through the same path a moderator's own click takes) or declines. Calm tones, never red: declining
 * an appeal is a normal answer, not a danger.
 *
 * `AppealPaneView` is presentational (the layout harness renders it with fixtures); `AppealPane` opens the appeal and talks to the API.
 */
export const AppealPaneView: React.FC<{
    row: AppealRow;
    box: { state: DropBoxState; retry: () => void };
    opened: OpenedAppeal | null;
    reply: string;
    onReply: (v: string) => void;
    busy: 'accept' | 'reject' | null;
    err: string | null;
    canAccept: boolean;
    confirm: boolean;
    onConfirm: (open: boolean) => void;
    onDecide: (d: 'accept' | 'reject') => void;
}> = ({ row, box, opened, reply, onReply, busy, err, canAccept, confirm, onConfirm, onDecide }) => {
    const about = APPEAL_ABOUT[row.caseAction];
    const pending = row.status === 'pending';
    return (
        <section className="mi-card mi-appeal" aria-label={t('The appeal')} data-testid="appeal-pane">
            <p className="mi-card-k">{pending ? t('Appeal') : row.status === 'accepted' ? t('Appeal accepted') : t('Appeal answered')}</p>
            <p className="is-muted">
                {row.targetName ?? t('This member')} {' '}{(about ? t('asked the moderators to look again at a {noun} (Case #{caseNumber}).', { noun: about.noun, caseNumber: row.caseNumber }) : t('asked the moderators to look again at an action (Case #{caseNumber}).', { caseNumber: row.caseNumber }))}{row.caseReason ? <> {' '}{t('The reason they were given: “{caseReason}”.', { caseReason: row.caseReason })}</> : null}
            </p>

            {box.state === 'working' && !opened && <p className="mi-appeal-note" role="status">{t('Opening on this device…')}</p>}
            {box.state === 'mismatch' && <p className="mi-appeal-note is-wait" role="status" data-testid="appeal-mismatch">{t('The key published for this inbox isn’t the one this device derived, so nothing is opened. Ask another moderator to check.')}</p>}
            {(box.state === 'syncing' || box.state === 'offline') && !opened && (
                <p className="mi-appeal-note is-wait" role="status">
                    {(box.state === 'syncing' ? t('This device is still receiving the moderators’ key. ') : t('Couldn’t reach the server. '))}
                    <button type="button" className="mi-link" onClick={box.retry}>{t('Try again')}</button>
                </p>
            )}
            {opened && !opened.ok && (
                <p className="mi-appeal-note is-wait" role="status" data-testid="appeal-cannot-open">
                    {(opened.why === 'no_key' ? t('This device can’t open this appeal: it was sent before this device held the moderators’ key. A moderator who was here then can read it.') : t('This device can’t open this appeal. It doesn’t verify with the key it holds.'))}
                </p>
            )}
            {opened && opened.ok && (
                <>
                    <blockquote className="mi-appeal-quote" data-testid="appeal-text">{opened.text}</blockquote>
                    <p className="mi-appeal-priv"><ShieldCheck size={13} aria-hidden="true" /> {' '}{t('Only moderators can read this. It was opened on your device.')}</p>
                    {opened.answered && <blockquote className="mi-appeal-quote is-answer"><span>{t('Your answer')}</span>{opened.answered}</blockquote>}
                    {pending && (
                        <>
                            <label className="mi-appeal-l" htmlFor="mi-appeal-reply">{t('Your answer to them (optional)')}</label>
                            <textarea
                                id="mi-appeal-reply" className="mi-appeal-ta" rows={3} value={reply} maxLength={REPLY_TEXT_MAX} disabled={!!busy}
                                placeholder={t('They’ll see this with the decision. Only they can read it.')} onChange={(e) => onReply(e.target.value)} data-testid="appeal-reply"
                            />
                            {err && <p className="mi-appeal-note is-wait" role="alert">{err}</p>}
                            <div className="mi-appeal-acts" role="group" aria-label={t('Answer this appeal')}>
                                {canAccept && (
                                    <button type="button" className="mi-btn is-primary" disabled={!!busy} onClick={() => onConfirm(true)} data-testid="appeal-accept">
                                        <Check size={14} aria-hidden="true" /> {about?.lift}
                                    </button>
                                )}
                                <button type="button" className="mi-btn" disabled={!!busy} onClick={() => onDecide('reject')} data-testid="appeal-decline">
                                    <LifeBuoy size={14} aria-hidden="true" /> {(busy === 'reject' ? t('Sending…') : t('Keep it in place'))}
                                </button>
                            </div>
                            {!canAccept && about && <p className="is-muted">{t('You can answer, but lifting a {noun} needs a moderator with that permission.', { noun: about.noun })}</p>}
                        </>
                    )}
                </>
            )}
            <ClConfirm
                open={confirm} onClose={() => { if (!busy) onConfirm(false); }} onConfirm={() => onDecide('accept')} loading={busy === 'accept'}
                title={t('Lift this {value}?', { value: about?.noun ?? 'action' })}
                message={(row.caseAction === 'ban' ? t('{value} will be told. They can rejoin with a new invite.', { value: row.targetName ?? 'They' }) : t('{value} will be told. They can talk again right away.', { value: row.targetName ?? 'They' }))}
                confirmLabel={about?.lift ?? t('Accept')}
            />
        </section>
    );
};

export const AppealPane: React.FC<{
    row: AppealRow; serverId: string; token: string | null; perms: bigint; isOwner: boolean; onDecided: () => void;
}> = ({ row, serverId, token, perms, isOwner, onDecided }) => {
    const toast = useToast();
    const box = useDropBox(serverId, token, true);
    const [opened, setOpened] = useState<OpenedAppeal | null>(null);
    const [reply, setReply] = useState('');
    const [busy, setBusy] = useState<'accept' | 'reject' | null>(null);
    const [confirm, setConfirm] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const about = APPEAL_ABOUT[row.caseAction];
    const canAccept = !!about && (isOwner || hasPermission(perms, Permissions.ADMINISTRATOR) || hasPermission(perms, about.bit));

    // Open on this device. The decrypted text lives only in this pane's state and is dropped when the pane goes away.
    useEffect(() => {
        let alive = true;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- start from "opening" for each appeal, then fill from the device's key
        setOpened(null); setErr(null); setReply('');
        if (!box.channelId || !token) return () => { alive = false; };
        void openAppealRow(realKeyIo(serverId, token), box.channelId, serverId, row).then((o) => { if (alive) setOpened(o); });
        return () => { alive = false; setOpened(null); };
    }, [row, serverId, token, box.channelId]);

    const decide = async (decision: 'accept' | 'reject') => {
        if (busy || !token || !opened || !opened.ok) return;
        setBusy(decision); setErr(null);
        try {
            const text = reply.trim();
            const sealed = text ? await sealReply(opened.replyKeyB64, serverId, row.caseNumber, row.envelope.eph_pub_b64, text) : null;
            const r = await decideAppeal(token, serverId, row.caseNumber, decision, sealed);
            if (r.ok) {
                toast.push({ kind: 'success', message: decision === 'accept' ? t('The {value} was lifted.', { value: about?.noun ?? 'action' }) : t('Your answer was sent.') });
                onDecided();
            } else {
                setErr(r.code === 'NO_PENDING_APPEAL' ? t('Someone else already answered this one.') : r.code === 'FORBIDDEN' ? t('You don’t have permission to lift this.') : r.code === 'SELF_APPEAL' ? t('You can’t answer your own appeal.') : r.code === 'RATE_LIMITED' ? t('Slow down a moment.') : t('Couldn’t save that. Nothing changed. Try again.'));
                if (r.code === 'NO_PENDING_APPEAL') onDecided();
            }
        } finally { setBusy(null); setConfirm(false); }
    };

    return (
        <AppealPaneView row={row} box={box} opened={opened} reply={reply} onReply={setReply} busy={busy} err={err} canAccept={canAccept}
            confirm={confirm} onConfirm={setConfirm} onDecide={(d) => void decide(d)} />
    );
};
