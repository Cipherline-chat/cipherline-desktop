/**
 * The sheets of the private inbox (contract §16.4, §16.5): drawn by Cipherline, outside any frame, before an answer
 * is sent, before anybody is let in to read, and when the reader list does not check out. Identity findings are shown
 * and never block (owner, 2026-11-30).
 */
import React, { useState, useSyncExternalStore } from 'react';
import { AlertTriangle, EyeOff, KeyRound, Lock, Users } from 'lucide-react';
import { ClButton, ClModal } from '../../components/cl';
import { ClCheckbox } from '../../components/cl/ClCheckbox';
import { DialogBody, DialogCallout, DialogFooter, DialogHeader, DialogText } from '../../components/dialog/DialogFrame';
import { t } from '../../i18n';
import { AudienceSheet } from './AudienceSheet';
import { currentSheet, finishSheet, subscribeSheet, type OpenSheet, type SheetPerson } from './sheetState';
import '../ui/miniapps.css';
import { useBorrowedKeyboard } from '../bridge/keyboardHandover';

export const InboxSheetHost: React.FC = () => {
    const open = useSyncExternalStore(subscribeSheet, currentSheet, currentSheet);
    if (!open) return null;
    return <Sheet open={open} />;
};

const People: React.FC<{ people: SheetPerson[] }> = ({ people }) => (
    <ul className="mapp-inbox-people">
        {people.map((p, i) => (
            <li key={i}>
                <span className="mapp-inbox-name">{p.name || t('Someone no longer in this list')}</span>
                <span className="mapp-inbox-meta">{t('{count, plural, one {# device} other {# devices}}', { count: p.devices })}</span>
                {p.isNew && <span className="mapp-inbox-chip">{t('New')}</span>}
                {p.warn && <span className="mapp-inbox-chip mapp-inbox-chip--warn"><AlertTriangle size={11} aria-hidden="true" />{t('Key changed')}</span>}
            </li>
        ))}
    </ul>
);

const Sheet: React.FC<{ open: OpenSheet }> = ({ open }) => {
    useBorrowedKeyboard();
    const { sheet } = open;
    const [history, setHistory] = useState(true);
    const cancel = () => finishSheet(open, { ok: false });
    const frame = (label: string, body: React.ReactNode, footer: React.ReactNode, hint?: React.ReactNode, icon: React.ReactNode = <Lock size={18} />, subtitle?: string) => (
        <ClModal open onClose={cancel} width={460} label={label} cardClassName="dlg-card">
            <DialogHeader icon={icon} title={label} subtitle={subtitle} />
            <DialogBody className="mapp-inbox-body">{body}</DialogBody>
            <DialogFooter hint={hint}>{footer}</DialogFooter>
        </ClModal>
    );
    const cancelButton = <ClButton variant="ghost" size="sm" onClick={cancel}>{t('Cancel')}</ClButton>;

    if (sheet.kind === 'audience') return <AudienceSheet open={open} sheet={sheet} />;

    if (sheet.kind === 'broken') {
        return frame(
            t('The reader list does not check out'),
            <DialogText>{t('What the server sent does not match what this device remembers, so nothing is sent. If the server was restored from a backup, you can forget what this device remembered and look again.')}</DialogText>,
            <>{cancelButton}<ClButton variant="danger" size="sm" onClick={() => finishSheet(open, { ok: true })}>{t('Forget and look again')}</ClButton></>,
            undefined, <AlertTriangle size={18} />,
        );
    }

    if (sheet.kind === 'send') {
        return frame(
            t('Send your answer?'),
            <>
                {sheet.reset && <DialogCallout icon={<AlertTriangle size={15} />}>{t('The key for this form was started over. Check who can open it.')}</DialogCallout>}
                <section>
                    <h3 className="mapp-inbox-head"><Users size={13} aria-hidden="true" />{t('Who can open it, and anyone they let in later')}</h3>
                    <People people={sheet.readers} />
                    <div className="mapp-inbox-code">
                        <KeyRound size={13} aria-hidden="true" />
                        <span>{t('Key code {code}', { code: sheet.code })}</span>
                    </div>
                </section>
                <section>
                    <h3 className="mapp-inbox-head"><Lock size={13} aria-hidden="true" />{t('What you are sending')}</h3>
                    <dl className="mapp-inbox-values">
                        {sheet.values.map((v, i) => (
                            <div key={i}>
                                {v.label && <dt>{v.label}</dt>}
                                <dd>{v.value}</dd>
                            </div>
                        ))}
                        {sheet.more > 0 && <div><dd>{t('And {count, plural, one {# more value} other {# more values}}', { count: sheet.more })}</dd></div>}
                        {sheet.files.map((f, i) => <div key={`f${i}`}><dt>{t('File')}</dt><dd>{f}</dd></div>)}
                    </dl>
                </section>
                <DialogCallout icon={<EyeOff size={15} />}>{t('{app} itself sees what you type into it.', { app: sheet.app })}</DialogCallout>
            </>,
            <>{cancelButton}<ClButton size="sm" onClick={() => finishSheet(open, { ok: true })}>{t('Send')}</ClButton></>,
            t('Encrypted on this device'),
            <Lock size={18} />,
            t('From {app}. The server can not read it.', { app: sheet.app }),
        );
    }

    if (sheet.locked) {
        return frame(
            t('This device can not open answers yet'),
            <>
                <DialogText>{t('Ask someone who can already open them to let this device in.')}</DialogText>
                {sheet.canReset && <DialogCallout tone="danger" icon={<AlertTriangle size={15} />}>{t('If nobody can any more, you can start over. Answers sent before can then never be opened.')}</DialogCallout>}
                {sheet.canReset && <section><h3 className="mapp-inbox-head"><Users size={13} aria-hidden="true" />{t('After starting over, these people can open new answers')}</h3><People people={sheet.readers} /></section>}
            </>,
            <>
                <ClButton variant="ghost" size="sm" onClick={() => finishSheet(open, { ok: true })}>{t('Close')}</ClButton>
                {sheet.canReset && <ClButton variant="danger" size="sm" onClick={() => finishSheet(open, { ok: true, reset: true })}>{t('Start over')}</ClButton>}
            </>,
        );
    }

    return frame(
        sheet.setup ? t('Set up private answers') : t('Let readers in'),
        <>
            <section>
                <h3 className="mapp-inbox-head"><Users size={13} aria-hidden="true" />{t('These people will be able to open answers')}</h3>
                <People people={sheet.readers} />
            </section>
            {sheet.removed.length > 0 && <DialogCallout>{t('No longer able to open new answers: {names}', { names: sheet.removed.map((n) => n || t('Someone no longer in this list')).join(', ') })}</DialogCallout>}
            {!sheet.setup && <ClCheckbox checked={history} onChange={setHistory} label={t('New readers can also open earlier answers')} />}
        </>,
        <>{cancelButton}<ClButton size="sm" onClick={() => finishSheet(open, { ok: true, history })}>{sheet.setup ? t('Set up') : t('Give access')}</ClButton></>,
        t('Only people and devices named here get the key'),
        <Lock size={18} />,
        t('For {app}', { app: sheet.app }),
    );
};
