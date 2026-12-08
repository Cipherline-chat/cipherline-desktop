import React, { useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { ClMenu } from '../../cl';
import { parseSentenceNumber } from '../kit/sentence';
import { SettingRow, KitNote } from '../kit/ModKit';
import type { ToastInput } from '../../../contexts/ToastContext';
import type { PutResult } from './useSafety';
import type { SafetyView } from '../../../utils/safety';
import '../../../styles/mod-safety.css';
import * as i18n from '../../../i18n';

/** Small pieces shared by the Safety home, its sub-pages and the wizard. Presentational; tokens only. */

// ── Page context ────────────────────────────────────────────────────────────────────────────────

export interface SafetyCtx {
    serverId: string;
    token: string | null;
    userId: string | null;
    view: SafetyView;
    isOwner: boolean;
    saving: boolean;
    /** One save; resolves with the server's answer. */
    put: (body: Record<string, unknown>) => Promise<PutResult>;
    /** Save ONE knob (a dotted path in `settings`), say what the server answered, and offer Undo. */
    setKnob: (path: string, value: unknown, label: string, fmt?: (v: unknown) => string) => Promise<boolean>;
    /** Save a `mod` document change (join checks, trap channel, mod log). Says what the server answered; offers Undo when given the reverse. */
    saveMod: (body: Record<string, unknown>, message: string | ((v: SafetyView) => string), undoBody?: Record<string, unknown>) => Promise<boolean>;
    toast: { push: (t: ToastInput) => void };
    reload: () => void;
    goTo: (g: import('./safetyLogic').GoTo) => void;
}

// ── A number that commits on blur / Enter (one PUT, not one per digit; `safetyConfig` is 10 per minute) ──

export function CommitNumber({ value, min, max, label, disabled, onCommit, width = 76 }: {
    value: number; min: number; max: number; label: string; disabled?: boolean; onCommit: (n: number) => void; width?: number;
}) {
    const [text, setText] = useState(String(value));
    const [focused, setFocused] = useState(false);
    const shown = focused ? text : String(value); // follow external changes (a preset, an undo) while not editing
    const parsed = parseSentenceNumber(text, min, max);
    const commit = () => {
        setFocused(false);
        if (parsed.value !== null && parsed.value !== value) onCommit(parsed.value);
        // empty or out of range: `shown` falls back to the last good value
    };
    return (
        <span className="mk-num-wrap">
            <input className={`mk-num${parsed.error ? ' is-bad' : ''}`} inputMode="numeric" aria-label={label} aria-invalid={!!parsed.error} disabled={disabled}
                value={shown} style={{ width }} onFocus={() => { setText(String(value)); setFocused(true); }} onChange={e => setText(e.target.value)} onBlur={commit}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }} />
            {parsed.error && <span className="mk-num-err" role="alert">{parsed.error}</span>}
        </span>
    );
}

// ── Radio cards (SPEC 2.1: options that each need a sentence) ───────────────────────────────────

export interface RadioCardOption<T extends string> { value: T; title: string; body?: string; tag?: string; disabled?: boolean }

export function RadioCards<T extends string>({ options, value, onChange, label, columns, disabled }: {
    options: RadioCardOption<T>[]; value: T | null; onChange: (v: T) => void; label: string; columns?: number; disabled?: boolean;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const move = (i: number, d: number, e: React.KeyboardEvent) => {
        e.preventDefault();
        const n = (i + d + options.length) % options.length;
        if (!options[n].disabled) onChange(options[n].value);
        // After the re-render, so the roving tab stop and the focus land on the same card.
        queueMicrotask(() => (ref.current?.children[n] as HTMLElement | undefined)?.focus());
    };
    return (
        <div ref={ref} role="radiogroup" aria-label={label} className={`ms-rcs${columns ? '' : ' is-4'}`} style={columns ? { ['--ms-cols' as string]: columns } : undefined}>
            {options.map((o, i) => {
                const on = value === o.value;
                return (
                    <button key={o.value} type="button" role="radio" aria-checked={on} disabled={disabled || o.disabled} tabIndex={on || (value === null && i === 0) ? 0 : -1}
                        className={`ms-rc${on ? ' is-on' : ''}`} onClick={() => onChange(o.value)}
                        onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(i, 1, e); else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(i, -1, e); }}>
                        <span className="ms-rc-dot" aria-hidden="true" />
                        <span className="ms-rc-text">
                            <span className="ms-rc-title">{o.title}</span>
                            {o.tag && <span className="ms-rc-tag">{o.tag}</span>}
                            {o.body && <span className="ms-rc-body">{o.body}</span>}
                        </span>
                    </button>
                );
            })}
        </div>
    );
}

// ── Help (a few plain sentences, versioned with the app) ───────────────────────────────────────

export function HelpButton({ title, lines }: { title: string; lines: string[] }) {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLButtonElement>(null);
    return (
        <>
            <button ref={ref} type="button" className="mk-iconbtn" aria-label={i18n.t('Help: {title}', { title })} title={i18n.t('Help')} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(o => !o)} data-testid="safety-help">
                <BookOpen size={16} />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={ref} align="end" role="dialog" label={title} contentWidth={340}>
                <div className="ms-help">
                    <div className="ms-help-title">{title}</div>
                    {lines.map(l => <p key={l}>{l}</p>)}
                </div>
            </ClMenu>
        </>
    );
}

// ── Module card (status in plain words + one drill-in) ──────────────────────────────────────────

export const Skeleton: React.FC<{ rows?: number; label?: string }> = ({ rows = 3, label = 'Loading' }) => (
    <div className="ms-skel" role="status" aria-label={label}>
        {Array.from({ length: rows }, (_, i) => <div key={i} className="ms-skel-row" style={{ width: `${92 - i * 14}%` }} />)}
    </div>
);

export const InlineError: React.FC<{ message: string; onRetry?: () => void }> = ({ message, onRetry }) => (
    <KitNote tone="blocked" action={onRetry ? <button type="button" className="mk-link is-strong" onClick={onRetry}>{i18n.t('Retry')}</button> : undefined}><span role="alert">{message}</span></KitNote>
);

/** A page-sized group of SettingRows in a card, with an optional heading. */
export const RowCard: React.FC<{ title?: string; hint?: React.ReactNode; children: React.ReactNode; testId?: string }> = ({ title, hint, children, testId }) => (
    <section className="ms-group" data-testid={testId} aria-label={title}>
        {title && <h3 className="ms-group-title">{title}</h3>}
        {hint && <p className="ms-group-hint">{hint}</p>}
        <div className="ms-group-rows">{children}</div>
    </section>
);

export { SettingRow };
