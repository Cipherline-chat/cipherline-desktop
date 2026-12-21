/**
 * Blur + tap-to-reveal surfaces for the explicit-image comfort filter.
 * Privacy rule: see utils/explicitBlur/classifier.ts — everything here is a
 * local rendering decision; nothing is reported, logged or persisted.
 *
 *  - <ExplicitGuard>   wraps chat media (an attachment, a sticker, a GIF).
 *  - <ExplicitOverlay> the calm "Possibly explicit · Show" button, positioned
 *                      over any `position: relative` box (banners use it directly).
 *  - <ExplicitBlockedCover> Block mode: an opaque "Explicit image hidden" cover, no Show.
 *  - explicitImgProps  for bare <img> avatars / icons that must keep their own
 *                      layout: a blur filter and, when revealable, tap-to-show.
 *
 * Tone: neutral and quiet. Never red, never an error, never an alarm.
 */
import React, { useEffect, useRef } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useExplicitVerdict, type UseExplicitVerdictOptions } from './useExplicitVerdict';
import '../../styles/explicit-blur.css';
import { msg, t, tDynamic } from '../../i18n';

export const SHOW_LABEL = msg('Possibly explicit');
/** Block mode: the picture is not shown and cannot be revealed. */
export const BLOCKED_LABEL = msg('Explicit image hidden');
/** Server-forced blur whose check failed (fail closed). */
export const UNCHECKED_LABEL = msg("Couldn't check this image");

interface OverlayProps {
    /** 'pending' covers silently (no text, not clickable); 'explicit' / 'unchecked' offer the Show button. */
    state: 'pending' | 'explicit' | 'unchecked';
    onReveal: () => void;
    /** Tiny surfaces (avatars, rail icons): blur only, no text. */
    compact?: boolean;
    /** Accessible name for what is hidden, e.g. "image". */
    noun?: string;
}

export const ExplicitOverlay: React.FC<OverlayProps> = ({ state, onReveal, compact = false, noun = 'image' }) => {
    if (state === 'pending') {
        // Swallows clicks so a lightbox / profile handler behind it cannot open the unchecked image.
        return <div className="cl-xb-overlay cl-xb-overlay--pending" aria-hidden="true" onClick={(e) => e.stopPropagation()} />;
    }
    const label = state === 'unchecked' ? tDynamic(UNCHECKED_LABEL) : tDynamic(SHOW_LABEL);
    return (
        <button
            type="button"
            className={`cl-xb-overlay cl-xb-overlay--explicit${compact ? ' cl-xb-overlay--compact' : ''}`}
            aria-label={state === 'unchecked' ? t('{UNCHECKED_LABEL}. Show {noun}', { UNCHECKED_LABEL, noun }) : t('{SHOW_LABEL} {noun}. Show', { SHOW_LABEL, noun })}
            title={compact ? t('{label} · Show', { label }) : undefined}
            onClick={(e) => { e.stopPropagation(); e.preventDefault(); onReveal(); }}
        >
            {!compact && (
                <span className="cl-xb-pill">
                    <Eye size={14} aria-hidden="true" />
                    <span>{label}</span>
                    <span className="cl-xb-sep" aria-hidden="true">{'·'}</span>
                    <span className="cl-xb-show">{t('Show')}</span>
                </span>
            )}
        </button>
    );
};

/** Block mode: an opaque, neutral cover with a label and no button. The picture underneath stays blurred and inert, and is never visible. */
export const ExplicitBlockedCover: React.FC<{ unchecked?: boolean; compact?: boolean }> = ({ unchecked = false, compact = false }) => {
    const label = unchecked ? tDynamic(UNCHECKED_LABEL) : tDynamic(BLOCKED_LABEL);
    return (
        <div className={`cl-xb-overlay cl-xb-overlay--block${compact ? ' cl-xb-overlay--compact' : ''}`} role="img" aria-label={label} title={compact ? label : undefined}
            onClick={(e) => e.stopPropagation()}>
            {!compact && (
                <span className="cl-xb-blocked-label"><EyeOff size={14} aria-hidden="true" /><span>{label}</span></span>
            )}
        </div>
    );
};

/** A quiet eye over a blurred, tap-to-show picture (profile card avatar). Decorative: the picture itself is the button. */
export const ExplicitEyeBadge: React.FC = () => (
    <span className="cl-xb-eye" aria-hidden="true"><Eye size={18} /></span>
);

interface GuardProps extends UseExplicitVerdictOptions {
    children?: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
    compact?: boolean;
    noun?: string;
    /** A check is still running on this device (bot pictures only, botPictureCheck.ts): keep it covered, no reveal yet. */
    pending?: boolean;
}

/**
 * Wraps chat media (an attachment, a sticker, a GIF). It acts on the SENDER's `label` only (D3a): nothing here, or anywhere on the viewer's
 * device, classifies a picture. While blurred the content is inert (no clicks, no focus, no playback controls).
 */
export const ExplicitGuard: React.FC<GuardProps> = ({ children, className = '', style, compact, noun, pending = false, ...verdictOpts }) => {
    const contentRef = useRef<HTMLDivElement>(null);
    const verdict = useExplicitVerdict(verdictOpts);
    const v = pending ? { ...verdict, state: 'explicit' as const, blurred: true, block: false } : verdict;
    useEffect(() => {
        const el = contentRef.current;
        if (!el) return;
        if (v.blurred) el.setAttribute('inert', ''); else el.removeAttribute('inert');
        if (v.blurred) el.querySelectorAll('video').forEach(vid => { try { vid.pause(); } catch { /* not playing */ } });
    }, [v.blurred]);
    if (v.state === 'off') return <>{children}</>;
    return (
        <div className={`cl-xb ${className}`} style={style} data-explicit-state={pending ? 'pending' : v.blurred ? v.state : 'shown'}>
            <div ref={contentRef} className={`cl-xb-content${v.blurred ? ' cl-xb-content--blurred' : ''}`}>{children}</div>
            {v.block && <ExplicitBlockedCover compact={compact} />}
            {v.blurred && !v.block && <ExplicitOverlay state={pending ? 'pending' : 'explicit'} onReveal={v.reveal} compact={compact} noun={noun} />}
        </div>
    );
};

/**
 * For a bare <img> whose layout belongs to its caller (avatars, server icons):
 * returns the extra style/props. A blurred avatar is blur-only; where
 * `revealable` (a profile card, a server header) a click or Enter/Space shows it.
 */
export function explicitImgProps(
    v: { blurred: boolean; reveal: () => void; block?: boolean },
    opts: { revealable?: boolean; blurPx?: number } = {},
): { style?: React.CSSProperties; props?: React.HTMLAttributes<HTMLElement> } {
    if (!v.blurred) return {};
    // Block mode: the picture is simply not shown (its box and background stay, so layout does not jump) and cannot be revealed.
    if (v.block) return { style: { filter: 'blur(26px)', opacity: 0 }, props: { 'data-explicit-blocked': '' } as React.HTMLAttributes<HTMLElement> };
    const style: React.CSSProperties = { filter: `blur(${opts.blurPx ?? 8}px)` };
    if (!opts.revealable) return { style, props: { 'data-explicit-blurred': '' } as React.HTMLAttributes<HTMLElement> };
    return {
        style: { ...style, cursor: 'pointer' },
        props: {
            role: 'button',
            tabIndex: 0,
            title: t('{SHOW_LABEL} · Show', { SHOW_LABEL }),
            'aria-label': `${tDynamic(SHOW_LABEL)} image. Show`,
            onClick: (e) => { e.stopPropagation(); e.preventDefault(); v.reveal(); },
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); v.reveal(); } },
            'data-explicit-blurred': '',
        } as React.HTMLAttributes<HTMLElement>,
    };
}
