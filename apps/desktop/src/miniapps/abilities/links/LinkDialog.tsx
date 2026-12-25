/**
 * Cipherline's own question before an app's link leaves (contract §33). Drawn outside the frame: the app can neither see
 * nor press it. The whole address is always shown; a game link says which program the computer opens. Focus starts on
 * Cancel, so a key that was meant for the app can never say yes.
 */
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, ExternalLink, Gamepad2 } from 'lucide-react';
import { ClButton, ClCheckbox, ClModal } from '../../../components/cl';
import { DialogBody, DialogCallout, DialogFooter, DialogHeader, DialogText } from '../../../components/dialog/DialogFrame';
import { t } from '../../../i18n';
import { useBorrowedKeyboard } from '../../bridge/keyboardHandover';
import { closeLink, currentLink, subscribeLink, type PendingLink } from './linkState';
import { linkTitle, type LinkQuestion, type LinkWarning } from './question';
import '../../../styles/leaving-dialog.css';
import '../../ui/miniapps.css';

/** Above the frame layer, the floating window and profile popovers, like the leaving-Cipherline window. */
const OVERLAY: React.CSSProperties = { zIndex: 10080 };

const warningText = (w: LinkWarning): string => ({
    lookalike: t('This address uses letters that can imitate another site, so it is shown the way your browser will read it.'),
    ip: t('This is a bare number address, not a site name.'),
    port: t('This address uses an unusual port.'),
    local: t('This address is on your own network, not on the internet.'),
}[w]);

function Address({ q }: { q: LinkQuestion }) {
    if (q.kind === 'web') {
        const p = q.model.parts;
        return (
            <div className="lcd-url" data-lcd-url="" aria-label={t('Destination: {href}', { href: q.href })}>
                <span className="lcd-dim">{p.scheme}</span>
                <span className="lcd-host">{p.subdomain}<b>{p.site}</b>{p.port}</span>
                <span className="lcd-dim">{p.rest}</span>
            </div>
        );
    }
    const { address, number, programName } = q.link;
    if (address) return <div className="lcd-url" data-lcd-url="" aria-label={t('Server address: {address}', { address })}><span className="lcd-host"><b>{address}</b></span></div>;
    return <div className="lcd-url" data-lcd-url=""><span className="lcd-host">{t('{program} number {number}', { program: programName, number: number ?? '' })}</span></div>;
}

function Question({ req }: { req: PendingLink }) {
    useBorrowedKeyboard();
    const { question: q, app, name } = req;
    const [remember, setRemember] = useState(false);
    const [phase, setPhase] = useState<'ask' | 'opening' | 'no_program' | 'failed'>('ask');
    const cancelSlot = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        const focus = () => { cancelSlot.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus(); };
        let second = 0;
        const first = requestAnimationFrame(() => { focus(); second = requestAnimationFrame(focus); });
        const timer = window.setTimeout(focus, 80);
        return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); window.clearTimeout(timer); };
    }, [phase === 'no_program' || phase === 'failed']); // eslint-disable-line react-hooks/exhaustive-deps

    const problem = phase === 'no_program' || phase === 'failed';
    const close = () => {
        if (phase === 'opening') return;
        closeLink(req.id, problem ? { answer: 'yes', outcome: phase } : { answer: 'no' });
    };
    const go = async () => {
        setPhase('opening');
        const outcome = await req.open();
        if (outcome === 'opened') closeLink(req.id, { answer: 'yes', outcome, remember });
        else setPhase(outcome);
    };
    const warned = q.kind === 'web' ? q.warnings : q.link.local ? (['local'] as const) : [];
    const title = linkTitle(q, name);
    const join = q.kind === 'game' && q.link.kind === 'join';
    return (
        <ClModal open onClose={close} width={480} cardClassName="dlg-card dlg-card--confirm lcd-card" label={title} overlayStyle={OVERLAY}>
            <DialogHeader
                tone={warned.length ? 'danger' : 'default'}
                icon={warned.length ? <AlertTriangle size={18} strokeWidth={2.2} /> : q.kind === 'game' ? <Gamepad2 size={18} strokeWidth={2.2} /> : <ExternalLink size={18} strokeWidth={2.2} />}
                title={title}
                subtitle={t('Asked by {app}', { app })}
            />
            <DialogBody>
                <div className="mapp-link-q">
                    <DialogText>{q.kind === 'web' ? t('Your browser opens this page:') : t('Your computer opens {program}.', { program: q.link.programName })}</DialogText>
                    <Address q={q} />
                    {warned.map((w) => <DialogCallout key={w} icon={<AlertTriangle size={14} strokeWidth={2.4} />}>{warningText(w)}</DialogCallout>)}
                    {q.kind === 'game' && q.link.password && <div className="lcd-note">{t('The link includes the server’s password.')}</div>}
                    {join && <div className="lcd-note" data-lcd-ip="">{t('The game server you join can see your IP address.')}</div>}
                    {q.kind === 'web' && !q.warnings.length && !problem && (
                        <div className="lcd-trust">
                            <ClCheckbox checked={remember} onChange={setRemember} label={<span>{t('Don’t ask again for this site in this app')}</span>} />
                        </div>
                    )}
                    <div role="status">
                        {problem && q.kind === 'game' && phase === 'no_program' && (
                            <DialogCallout icon={<AlertTriangle size={14} strokeWidth={2.4} />}>
                                {t('No program on this computer opens {program} links. Install {program}, open it once, then try again.', { program: q.link.programName })}
                            </DialogCallout>
                        )}
                        {problem && !(q.kind === 'game' && phase === 'no_program') && <DialogCallout>{t('That did not work. Try again.')}</DialogCallout>}
                    </div>
                </div>
            </DialogBody>
            <DialogFooter hint={null}>
                <span ref={cancelSlot} className="dlg-focus-slot">
                    <ClButton variant="ghost" size="sm" onClick={close} disabled={phase === 'opening'}>{problem ? t('Close') : t('Cancel')}</ClButton>
                </span>
                {!problem && (
                    <ClButton variant={warned.length ? 'danger' : 'primary'} size="sm" onClick={() => void go()} disabled={phase === 'opening'}>
                        {q.kind === 'web' ? t('Open site') : join ? t('Join') : t('Open')}
                    </ClButton>
                )}
            </DialogFooter>
        </ClModal>
    );
}

export const LinkDialogHost: React.FC = () => {
    const cur = useSyncExternalStore(subscribeLink, currentLink, currentLink);
    return cur ? <Question key={cur.id} req={cur} /> : null;
};
