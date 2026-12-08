import React, { useId, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { ClModal, ClButton } from '../../cl';
import { DialogHeader, DialogBody, DialogFooter } from '../../dialog/DialogFrame';
import { typedMatches } from './sentence';
import '../../../styles/mod-kit.css';
import { t, tx } from '../../../i18n';

/**
 * Irreversible AND large (purge 50+ messages, ban 10+ people, delete a big word list): the person types
 * the number or the name to prove it is deliberate (SPEC 2.5). The confirm button names the outcome, is
 * disabled until the text matches, and focus starts on the field, never on the destructive button.
 * Enter in the field confirms only once it matches, so a stray Enter can never do the thing.
 */
export const TypeToConfirmDialog: React.FC<{
    open: boolean;
    onClose: () => void;
    onConfirm: () => void;
    title: string;
    /** What will happen, in plain words. */
    message: React.ReactNode;
    /** The exact text to type ("120", "Game night"). */
    expected: string;
    /** "Delete 120 messages" */
    confirmLabel: string;
    /** Footer line, e.g. "Deleted messages can't be brought back." */
    hint?: React.ReactNode;
    loading?: boolean;
}> = ({ open, onClose, onConfirm, title, message, expected, confirmLabel, hint, loading }) => {
    const [text, setText] = useState('');
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const ok = typedMatches(text, expected);
    const close = () => { setText(''); onClose(); };
    return (
        <ClModal open={open} onClose={close} width={460} label={title} cardClassName="dlg-card dlg-card--danger">
            <DialogHeader tone="danger" icon={<ShieldAlert size={18} />} title={title} />
            <DialogBody>
                <div className="mk-tc-msg">{message}</div>
                <label className="mk-tc-label" htmlFor={id}>{tx('Type <strong>{expected}</strong> to confirm', { expected }, { strong: (chunks) => <strong className="mk-tc-expected">{chunks}</strong> })}</label>
                <input
                    id={id}
                    ref={input}
                    className="mk-tc-input"
                    value={text}
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={text.length > 0 && !ok}
                    onChange={e => setText(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && ok && !loading) { e.preventDefault(); onConfirm(); } }}
                />
            </DialogBody>
            <DialogFooter hint={hint}>
                <ClButton variant="ghost" size="sm" disabled={loading} onClick={close}>{t('Cancel')}</ClButton>
                <ClButton variant="danger" size="sm" disabled={!ok} loading={loading} onClick={onConfirm}>{confirmLabel}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
