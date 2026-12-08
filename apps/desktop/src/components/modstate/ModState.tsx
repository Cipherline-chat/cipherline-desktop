/**
 * The ModState component family (SPEC section 9.2): ONE set of primitives for everything a member sees when moderation touches them.
 * Presentation only: what to show, and when, is decided by utils/modState/* (pure, unit-tested) and the hosts; nothing here talks to
 * the network. Deliberately NOT in `cl/`: the website imports `@app-cl` directly and this must not couple that build.
 *
 * Tones (never red): `wait` = paused, comes back by itself (Glow). `info` = a step you can take, or good news (Lume). `closed` = a door
 * that's shut, said kindly (neutral). Flash is never used where a member is the subject.
 *
 * Accessibility (SPEC 9.1): every container is `role="status"` (polite, announced once when it appears); countdown text is
 * `role="timer"` with `aria-live="off"` so the ticking never re-announces; rings and pulses are `aria-hidden` and stop under
 * `prefers-reduced-motion`; the time is always ALSO in text.
 */
import type { ReactNode } from 'react';
import { Eye, X } from 'lucide-react';
import { ClButton } from '../ClButton';
import { formatLeft, ringElapsed, leftPhrase } from '../../utils/modState/formatUntil';
import { ONLY_YOU, REASON_LABEL } from '../../utils/modState/copy';
import { serverAbbreviation } from '../../utils/serverAbbreviation';
import * as i18n from '../../i18n';

export type ModTone = 'wait' | 'info' | 'closed' | 'lockdown';
const toneAttr = (t: ModTone): string => (t === 'wait' ? '' : t);

/** The tone's icon tile; with `ring` it also drains with the remaining time, with `spin` it turns while something is being worked out. */
export function ModStateSeal({ icon, size, ring, spin }: {
    icon: ReactNode; size?: 'sm' | 'lg'; ring?: { leftMs: number; totalMs: number }; spin?: boolean;
}) {
    const off = ring ? 100 * ringElapsed(ring.leftMs, ring.totalMs) : 0;
    return (
        <span className="ms-seal" data-size={size} data-spin={spin ? '' : undefined} aria-hidden="true">
            {icon}
            {(ring || spin) && (
                <svg className="ms-ring" viewBox="0 0 46 46" aria-hidden="true" focusable="false">
                    <rect className="trk" x="1.25" y="1.25" width="43.5" height="43.5" rx="14" pathLength={100} />
                    <rect className="val" x="1.25" y="1.25" width="43.5" height="43.5" rx="14" pathLength={100} strokeDasharray="100" strokeDashoffset={spin ? 0 : off} />
                </svg>
            )}
        </span>
    );
}

/** A live figure: "39 min" / "1:42" / "7 days". `role="timer"` + `aria-live="off"`: it ticks silently. */
export function ModStateLeft({ leftMs, className = 'ms-when' }: { leftMs: number; className?: string }) {
    return <span className={className} role="timer" aria-live="off" data-testid="ms-left">{formatLeft(leftMs)}</span>;
}

/** "39 min left" / "in 7 days", as one silent timer. */
export function ModStateLeftPhrase({ leftMs }: { leftMs: number }) {
    return <span role="timer" aria-live="off">{leftPhrase(leftMs)}</span>;
}

/** Takes the composer's place: same footprint, a headline, one line with the live time, one or two actions on the right. */
export function ModStateBar({ tone = 'wait', icon, title, children, actions, ring, testId, barRef }: {
    tone?: ModTone; icon: ReactNode; title: ReactNode; children?: ReactNode; actions?: ReactNode;
    ring?: { leftMs: number; totalMs: number }; testId?: string; barRef?: React.Ref<HTMLDivElement>;
}) {
    return (
        <div className="ms-barwrap" data-testid={testId}>
            <div ref={barRef} className="ms ms-bar" data-tone={toneAttr(tone)} role="status">
                <ModStateSeal icon={icon} ring={ring} />
                <div className="ms-bar__tx"><h3>{title}</h3>{children ? <p>{children}</p> : null}</div>
                {actions ? <div className="ms-bar__acts">{actions}</div> : null}
            </div>
        </div>
    );
}

/** A row attached to the top of a LIVE composer (blocked draft, slowmode). The draft stays in the box. */
export function ModStateHint({ tone = 'wait', icon, children, aside, testId }: {
    tone?: ModTone; icon: ReactNode; children: ReactNode; aside?: ReactNode; testId?: string;
}) {
    return (
        <div className="ms ms-hint" data-tone={toneAttr(tone)} role="status" aria-live="polite" data-testid={testId}>
            {icon}
            <div>{children}</div>
            {aside ? <span className="ms-hint__why">{aside}</span> : null}
        </div>
    );
}

/** A private card in the timeline: seal, title, "Only you can see this", an optional dismiss, a body, actions. */
export function ModStateNotice({ tone = 'wait', icon, title, onDismiss, children, actions, testId }: {
    tone?: ModTone; icon: ReactNode; title: ReactNode; onDismiss?: () => void; children?: ReactNode; actions?: ReactNode; testId?: string;
}) {
    return (
        <div className="ms ms-note" data-tone={toneAttr(tone)} role="status" data-testid={testId}>
            <div className="ms-note__h">
                <ModStateSeal icon={icon} size="sm" />
                <b>{title}</b>
                <span className="ms-note__only"><Eye size={12} aria-hidden="true" /> {i18n.tDynamic(ONLY_YOU)}</span>
                {onDismiss && (
                    <button type="button" className="cl-iconbtn" onClick={onDismiss} aria-label={i18n.t('Dismiss')} title={i18n.t('Dismiss. It stays in Home → From your servers.')}
                        style={{ background: 'transparent', border: 0, color: 'var(--cl-faint)', cursor: 'pointer', display: 'grid', placeItems: 'center', padding: 4 }}>
                        <X size={14} aria-hidden="true" />
                    </button>
                )}
            </div>
            {children ? <div className="ms-note__b">{children}</div> : null}
            {actions ? <div className="ms-note__a">{actions}</div> : null}
        </div>
    );
}

/** The moderators' reason, quoted, under its label. Rendered only when there IS a reason (callers pass null otherwise). */
export function ModStateQuote({ text, label = REASON_LABEL }: { text: string | null; label?: string }) {
    if (!text) return null;
    return <blockquote className="ms-quote"><span className="ms-quote__l">{label}</span>{text}</blockquote>;
}

/** Warning ladder dots: filled = my open warnings, outlined = the next step. Decorative; the sentence beside it says the same. */
export function ModStateSteps({ open, total }: { open: number; total: number }) {
    return (
        <span className="ms-steps" aria-hidden="true">
            {Array.from({ length: Math.max(total, open) }, (_, i) => (
                <i key={i} data-on={i < open ? '' : undefined} data-next={i === open ? '' : undefined} />
            ))}
        </span>
    );
}

/** Full-width strip at the top of the chat (lockdown). One line, wraps; the end time on the right. */
export function ModStateBanner({ tone = 'wait', icon, children, right, testId }: {
    tone?: ModTone; icon: ReactNode; children: ReactNode; right?: ReactNode; testId?: string;
}) {
    return (
        <div className="ms ms-banner" data-tone={toneAttr(tone)} role="status" data-testid={testId}>
            {icon}
            <span className="ms-banner__grow">{children}</span>
            {right ? <span className="ms-banner__right">{right}</span> : null}
        </div>
    );
}

export function ModStateFacts({ rows }: { rows: Array<[string, ReactNode]> }) {
    return <dl className="ms-facts">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

/** Replaces the whole server pane: server identity, seal, headline, lead, facts, actions, a private footnote. Max 480 px, centred. */
export function ModStatePage({ tone = 'closed', icon, serverName, serverInitial, serverTile, dim, status, title, lead, facts, extra, actions, foot, testId }: {
    tone?: ModTone; icon: ReactNode; serverName: string; serverInitial?: string; serverTile?: ReactNode; dim?: boolean;
    status?: ReactNode; title: string; lead: ReactNode; facts?: ReactNode; extra?: ReactNode; actions?: ReactNode; foot?: ReactNode; testId?: string;
}) {
    return (
        <section className="ms ms-page" data-tone={toneAttr(tone)} aria-labelledby="ms-page-title" data-testid={testId}>
            <div className="ms-page__in">
                <div className="ms-page__srv">
                    <span className="ms-page__tile" data-dim={dim ? '' : undefined}>{serverTile ?? serverInitial?.toUpperCase() ?? serverAbbreviation(serverName)}</span>
                    <div className="ms-page__meta"><b>{serverName}</b></div>
                    <span style={{ flex: 1 }} />
                    <ModStateSeal icon={icon} size="lg" />
                </div>
                {status}
                <h1 id="ms-page-title">{title}</h1>
                <p className="ms-page__lead">{lead}</p>
                {facts}
                {extra}
                {actions ? <div className="ms-page__acts">{actions}</div> : null}
                {foot ? <p className="ms-page__foot">{foot}</p> : null}
            </div>
        </section>
    );
}

export function ModStateStatusPill({ tone = 'info', children }: { tone?: ModTone; children: ReactNode }) {
    return <span className="ms ms-status" data-tone={toneAttr(tone)} role="status"><span className="ms-pulse" aria-hidden="true" />{children}</span>;
}

/** Numbered rules, optionally tagging the ones that changed. */
export function ModStateRules({ rules }: { rules: Array<{ title: string; detail?: string; tag?: 'New' | 'Changed' }> }) {
    return (
        <div className="ms-rules"><ol>
            {rules.map((r, i) => (
                <li key={i}>
                    <div><b>{r.title}</b>{r.detail ? <span>{r.detail}</span> : null}</div>
                    {r.tag ? <span style={{ color: 'var(--cl-lume-text)', fontWeight: 800, fontSize: 11 }}>{r.tag}</span> : <span />}
                </li>
            ))}
        </ol></div>
    );
}

/** Shorthand for the buttons every state uses (small ghost / primary), so no state hand-rolls one. */
export function ModStateButton({ children, onClick, primary, disabled, tooltip, ariaLabel }: {
    children: ReactNode; onClick?: () => void; primary?: boolean; disabled?: boolean; tooltip?: string; ariaLabel?: string;
}) {
    return <ClButton size="sm" variant={primary ? 'primary' : 'ghost'} onClick={onClick} disabled={disabled} tooltip={tooltip} ariaLabel={ariaLabel}>{children}</ClButton>;
}
