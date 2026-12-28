import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bug } from 'lucide-react';
import { ClButton, ClTextarea } from '../cl';
import { DIAGNOSTIC_LIMITS } from '../../utils/diagnostics/reportTypes';
import { useEscape } from '../../hooks/useEscape';
import './reportProblem.css';
import * as i18n from '../../i18n';

/**
 * "Cipherline closed unexpectedly. Send a crash report?" — a floating card,
 * not a modal: it must never stand between someone and the chat they just
 * reopened the app for. Keyboard-reachable (focus moves to it once, Escape =
 * Not now via the shared escape stack) and announced as an alert dialog.
 */
export const CrashPrompt: React.FC<{
    count: number;
    /** The previous session was killed while hung (reason `hung-exit`), not a crash. */
    hung?: boolean;
    /** The optional "What happened?" text goes into the report the user reviews next. */
    onReview: (description: string) => void;
    onNotNow: () => void;
}> = ({ count, hung, onReview, onNotNow }) => {
    const [leaving, setLeaving] = useState<null | 'review' | 'later'>(null);
    const [description, setDescription] = useState('');
    const primaryRef = useRef<HTMLDivElement>(null);
    const textRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        const t = setTimeout(() => {
            // Don't pull focus away from someone who already started typing.
            if (document.activeElement === textRef.current) return;
            primaryRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
        }, 350);
        return () => clearTimeout(t);
    }, []);

    useEffect(() => {
        if (!leaving) return;
        const t = setTimeout(() => (leaving === 'review' ? onReview(description) : onNotNow()), 170);
        return () => clearTimeout(t);
    }, [leaving, description, onReview, onNotNow]);

    // Escape = "Not now", through the shared stack: any surface opened after
    // the prompt (a dialog, a menu) still gets Escape first. Once something is
    // typed, Escape no longer throws it away.
    useEscape(() => setLeaving('later'), !leaving && !description.trim());

    return createPortal(
        <div className="cl-kit" style={{ display: 'contents' }}>
            <div
                className={`rp-prompt${leaving ? ' rp-out' : ''}`}
                role="alertdialog"
                aria-labelledby="rp-crash-title"
                aria-describedby="rp-crash-desc"
            >
                <div className="rp-prompt-head">
                    <div className="rp-tile rp-tile--flash" style={{ width: 38, height: 38, borderRadius: 12 }} aria-hidden><Bug size={18} /></div>
                    <div style={{ minWidth: 0 }}>
                        <h3 id="rp-crash-title">{(hung ? i18n.t('Cipherline stopped responding last time') : i18n.t('Cipherline closed unexpectedly'))}</h3>
                        <p id="rp-crash-desc">
                            {i18n.t('{count, plural, one {Send a crash report so we can fix it? You’ll see exactly what’s in it first — no messages, files or names.} other {Send a crash report so we can fix it? You’ll see exactly what’s in it first — no messages, files or names. This has happened # times.}}', { count })}
                        </p>
                    </div>
                </div>
                <div className="rp-field rp-prompt-field">
                    <label className="rp-label" htmlFor="rp-crash-what">
                        {i18n.t('What happened?')}<small>{i18n.t('Optional')}</small>
                    </label>
                    <ClTextarea
                        id="rp-crash-what"
                        ref={textRef}
                        className="rp-textarea"
                        rows={3}
                        value={description}
                        maxLength={DIAGNOSTIC_LIMITS.maxDescriptionChars}
                        placeholder={i18n.t('What were you doing right before it closed? Anything you can remember helps.')}
                        disabled={!!leaving}
                        onChange={e => setDescription(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setLeaving('review'); } }}
                    />
                </div>
                <div className="rp-prompt-actions">
                    <ClButton variant="ghost" onClick={() => setLeaving('later')} disabled={!!leaving}>{i18n.t('Not now')}</ClButton>
                    <div ref={primaryRef} style={{ display: 'contents' }}>
                        <ClButton onClick={() => setLeaving('review')} disabled={!!leaving}>{i18n.t('Review & send')}</ClButton>
                    </div>
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default CrashPrompt;
