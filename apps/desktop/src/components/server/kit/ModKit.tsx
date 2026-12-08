import React, { useRef, useState } from 'react';
import { ArrowLeft, BookOpen, ChevronDown, Plus, Settings2, X } from 'lucide-react';
import { ClToggle, ClSelect, ClMenu, ClMenuItem, ClMenuLabel, ClMenuSeparator } from '../../cl';
import type { ClSelectOption } from '../../cl';
import { filterOptions, shouldSearch, toggleValue } from '../../cl/menuNav';
import { EVERYWHERE, normaliseScope, parseSentenceNumber, scopeSummary, type ScopeMode, type ScopeValue, type SentenceUnitId } from './sentence';
import '../../../styles/mod-kit.css';
import { t } from '../../../i18n';

/**
 * Moderation kit (docs/design/moderation-ux/SPEC.md section 3): the small set of controls every moderation
 * screen is built from, so a setting looks and behaves the same everywhere. Presentational; no network.
 * (Lives outside `components/cl/`: it is app chrome, and the website imports `cl/`.)
 */

// ── SettingRow ────────────────────────────────────────────────────────────────

/**
 * Label + hint on the left, control in a FIXED-width column on the right (240 px, 210 under 1100 px), so
 * every row's control lines up. `wide` rows (chip lists, role lists) span the full width under the label.
 * A Lume dot marks a value changed from its default.
 */
export const SettingRow: React.FC<{
    label: React.ReactNode;
    hint?: React.ReactNode;
    children: React.ReactNode;
    wide?: boolean;
    changed?: boolean;
    htmlFor?: string;
    'data-testid'?: string;
}> = ({ label, hint, children, wide, changed, htmlFor, 'data-testid': testId }) => (
    <div className={`mk-row${wide ? ' is-wide' : ''}`} data-testid={testId}>
        <div className="mk-row-text">
            <label className="mk-row-label" htmlFor={htmlFor}>
                {label}
                {changed && <span className="mk-dot" role="img" aria-label={t('Changed from the default')} title={t('Changed from the default')} />}
            </label>
            {hint && <div className="mk-row-hint">{hint}</div>}
        </div>
        <div className="mk-row-ctl">{children}</div>
    </div>
);

// ── PageHeader + HelpIcon ─────────────────────────────────────────────────────

export const HelpIcon: React.FC<{ onClick: () => void; label?: string }> = ({ onClick, label = 'Open the help article' }) => (
    <button type="button" className="mk-iconbtn" aria-label={label} title={label} onClick={onClick}><BookOpen size={16} /></button>
);

/**
 * Title, subtitle, page-level actions (top-right, left of the help icon) and a back chevron for drill-ins.
 * The subtitle is hidden under 860 px tall (the audit log needs the room).
 */
export const PageHeader: React.FC<{
    title: string;
    subtitle?: React.ReactNode;
    actions?: React.ReactNode;
    onHelp?: () => void;
    onBack?: () => void;
    backLabel?: string;
}> = ({ title, subtitle, actions, onHelp, onBack, backLabel = 'Back' }) => (
    <div className="mk-ph">
        {onBack && <button type="button" className="mk-iconbtn" aria-label={backLabel} title={backLabel} onClick={onBack}><ArrowLeft size={16} /></button>}
        <div className="mk-ph-text">
            <h2 className="mk-ph-title">{title}</h2>
            {subtitle && <div className="mk-ph-sub">{subtitle}</div>}
        </div>
        <div className="mk-ph-actions">
            {actions}
            {onHelp && <HelpIcon onClick={onHelp} />}
        </div>
    </div>
);

// ── ModuleCard ────────────────────────────────────────────────────────────────

export type ModuleTone = 'on' | 'off' | 'test' | 'attention';
const TONE_LABEL: Record<ModuleTone, string> = { get on() { return t('On'); }, get off() { return t('Off'); }, get test() { return t('Test only'); }, get attention() { return t('Needs attention'); } };

/** One protection / module: icon, name, status tag, toggle, one sentence of what it does now, "Set up". */
export const ModuleCard: React.FC<{
    icon: React.ReactNode;
    title: string;
    tone: ModuleTone;
    statusLabel?: string;
    summary: React.ReactNode;
    enabled: boolean;
    onToggle: (next: boolean) => void;
    onSetUp?: () => void;
    setUpLabel?: string;
    disabled?: boolean;
    /** Nothing to switch on yet (e.g. no questions written): no toggle at all, rather than a dimmed one that looks broken. */
    hideToggle?: boolean;
    'data-testid'?: string;
}> = ({ icon, title, tone, statusLabel, summary, enabled, onToggle, onSetUp, setUpLabel = 'Set up', disabled, hideToggle, 'data-testid': testId }) => (
    <section className={`mk-card is-${tone}`} data-testid={testId} aria-label={title}>
        <header className="mk-card-head">
            <span className="mk-card-ico" aria-hidden="true">{icon}</span>
            <h3 className="mk-card-title">{title}</h3>
            {!hideToggle && <ClToggle checked={enabled} onChange={onToggle} disabled={disabled} aria-label={(enabled ? t('{title}: on', { title }) : t('{title}: off', { title }))} />}
        </header>
        <div className="mk-card-meta"><span className={`mk-tag is-${tone}`}>{statusLabel ?? TONE_LABEL[tone]}</span></div>
        <div className="mk-card-sum">{summary}</div>
        {onSetUp && <button type="button" className="mk-link" onClick={onSetUp}>{setUpLabel}</button>}
    </section>
);

// ── Sentence rule pieces ──────────────────────────────────────────────────────

/** A number that lives inside a sentence. Validates as you type and keeps the last good value on blur. */
export const SentenceNumber: React.FC<{
    value: number;
    min: number;
    max: number;
    onChange: (n: number) => void;
    label: string;
    width?: number;
}> = ({ value, min, max, onChange, label, width }) => {
    const [text, setText] = useState(String(value));
    const [focused, setFocused] = useState(false);
    const parsed = parseSentenceNumber(text, min, max);
    // Follow external changes (a preset) while not editing.
    const shown = focused ? text : String(value);
    return (
        <span className="mk-num-wrap">
            <input
                className={`mk-num${parsed.error ? ' is-bad' : ''}`}
                inputMode="numeric"
                aria-label={label}
                aria-invalid={!!parsed.error}
                value={shown}
                style={width ? { width } : undefined}
                onFocus={() => { setText(String(value)); setFocused(true); }}
                onChange={e => { setText(e.target.value); const p = parseSentenceNumber(e.target.value, min, max); if (p.value !== null) onChange(p.value); }}
                onBlur={() => setFocused(false)}
            />
            {parsed.error && <span className="mk-num-err" role="alert">{parsed.error}</span>}
        </span>
    );
};

const UNIT_OPTIONS: ClSelectOption<SentenceUnitId>[] = [
    { value: 'seconds', label: 'seconds' }, { value: 'minutes', label: 'minutes' },
    { value: 'hours', label: 'hours' }, { value: 'days', label: 'days' },
];
export const SentenceUnit: React.FC<{ value: SentenceUnitId; onChange: (u: SentenceUnitId) => void; units?: SentenceUnitId[]; label: string }> = ({ value, onChange, units, label }) => (
    <ClSelect
        className="mk-unit"
        ariaLabel={label}
        options={units ? UNIT_OPTIONS.filter(o => units.includes(o.value)) : UNIT_OPTIONS}
        value={value}
        onChange={onChange}
    />
);

/**
 * "When [a member sends 5 messages in 10 seconds] / then [chips] / where [scope]", one rule. Toggle at the
 * right of the header; the three clauses stack with their words in a fixed left column.
 */
export const SentenceRule: React.FC<{
    title?: string;
    when: React.ReactNode;
    then?: React.ReactNode;
    where?: React.ReactNode;
    enabled?: boolean;
    onToggle?: (next: boolean) => void;
    testOnly?: boolean;
    'data-testid'?: string;
}> = ({ title, when, then, where, enabled, onToggle, testOnly, 'data-testid': testId }) => (
    <section className="mk-rule" data-testid={testId} aria-label={title}>
        {(title || onToggle) && (
            <header className="mk-rule-head">
                {title && <h3 className="mk-rule-title">{title}</h3>}
                {testOnly && <span className="mk-tag is-test">{t('Test only')}</span>}
                {onToggle && <ClToggle checked={!!enabled} onChange={onToggle} aria-label={(enabled ? t('{value}: on', { value: title ?? 'Rule' }) : t('{value}: off', { value: title ?? 'Rule' }))} />}
            </header>
        )}
        <div className="mk-rule-line"><span className="mk-rule-word">{t('When')}</span><div className="mk-rule-body">{when}</div></div>
        {then && <div className="mk-rule-line"><span className="mk-rule-word">{t('Then')}</span><div className="mk-rule-body">{then}</div></div>}
        {where && <div className="mk-rule-line"><span className="mk-rule-word">{t('Where')}</span><div className="mk-rule-body">{where}</div></div>}
    </section>
);

// ── ActionChips ───────────────────────────────────────────────────────────────

export interface ActionChip { id: string; label: string; tone?: 'danger' | 'warn' | 'neutral'; detail?: string }

/**
 * What a rule does, as removable chips with an optional gear (duration / reason) and a "+ Add" menu.
 * Dangerous actions are Flash, timeouts are Glow (SPEC section 3).
 */
export const ActionChips: React.FC<{
    chips: ActionChip[];
    available: ActionChip[];
    onAdd: (id: string) => void;
    onRemove: (id: string) => void;
    onConfigure?: (id: string) => void;
    addLabel?: string;
    emptyLabel?: string;
}> = ({ chips, available, onAdd, onRemove, onConfigure, addLabel = 'Add', emptyLabel = 'Nothing yet' }) => {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const left = available.filter(a => !chips.some(c => c.id === a.id));
    return (
        <div className="mk-chips" role="list">
            {chips.length === 0 && <span className="mk-chips-empty">{emptyLabel}</span>}
            {chips.map(c => (
                <span key={c.id} className={`mk-chip is-${c.tone ?? 'neutral'}`} role="listitem">
                    <span className="mk-chip-label">{c.label}{c.detail && <span className="mk-chip-detail"> {c.detail}</span>}</span>
                    {onConfigure && <button type="button" className="mk-chip-btn" aria-label={t('Change {cLabel}', { cLabel: c.label })} onClick={() => onConfigure(c.id)}><Settings2 size={12} /></button>}
                    <button type="button" className="mk-chip-btn" aria-label={t('Remove {cLabel}', { cLabel: c.label })} onClick={() => onRemove(c.id)}><X size={12} /></button>
                </span>
            ))}
            {left.length > 0 && (
                <>
                    <button ref={trigger} type="button" className="mk-chip is-add" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
                        <Plus size={12} aria-hidden="true" /> {addLabel}
                    </button>
                    <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={trigger} label={addLabel} focusFirst>
                        {left.map(a => <ClMenuItem key={a.id} danger={a.tone === 'danger'} onSelect={() => { onAdd(a.id); setOpen(false); }}>{a.label}</ClMenuItem>)}
                    </ClMenu>
                </>
            )}
        </div>
    );
};

// ── ScopePicker ───────────────────────────────────────────────────────────────

const MODE_LABEL: Record<ScopeMode, string> = { get everywhere() { return t('Everywhere'); }, get only() { return t('Only these'); }, get except() { return t('Everywhere except'); } };

/**
 * The "where" of a rule: Everywhere / Only these / Everywhere except, with a checkbox list of the channels
 * or roles. One menu everywhere (SPEC 1.4). An empty pick under "only"/"except" normalises to Everywhere so a
 * rule can never silently apply to nothing.
 */
export const ScopePicker: React.FC<{
    value: ScopeValue;
    onChange: (v: ScopeValue) => void;
    options: { id: string; name: string }[];
    noun: { one: string; many: string };
    /** Shown as a quiet line under the list, e.g. "Owners and admins are never punished automatically." */
    note?: string;
    align?: 'start' | 'end';
}> = ({ value, onChange, options, noun, note, align = 'start' }) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const trigger = useRef<HTMLButtonElement>(null);
    // "Only these" / "Everywhere except" with nothing ticked yet normalises to Everywhere in every parent (an empty pick must never
    // apply to nothing), so the choice would snap straight back and the checkbox list could never be reached. Keep the chosen mode
    // here until the first channel is ticked; the parent still only ever sees a normalised value.
    const [pendingMode, setPendingMode] = useState<ScopeMode | null>(null);
    const v = normaliseScope(value);
    const mode: ScopeMode = v.mode === 'everywhere' && pendingMode ? pendingMode : v.mode;
    const ids = v.mode === 'everywhere' ? [] : v.ids;
    const names = new Map(options.map(o => [o.id, o.name]));
    const shown = filterOptions(options.map(o => ({ value: o.id, label: o.name })), query);
    const setMode = (m: ScopeMode) => {
        if (m === 'everywhere') { setPendingMode(null); onChange(EVERYWHERE); return; }
        if (ids.length === 0) { setPendingMode(m); return; }
        setPendingMode(null); onChange({ mode: m, ids });
    };
    const toggle = (id: string) => {
        const next = toggleValue(ids, id);
        setPendingMode(next.length === 0 ? mode : null);
        onChange({ mode, ids: next });
    };
    return (
        <>
            <button ref={trigger} type="button" className={`mk-pill${v.mode !== 'everywhere' ? ' is-active' : ''}${open ? ' is-open' : ''}`}
                aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{scopeSummary(v, id => names.get(id) ?? noun.one)}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={trigger} role="dialog" label={t('Where this applies')} align={align} contentWidth={280}>
                <div className="mk-scroll">
                    {(['everywhere', 'only', 'except'] as ScopeMode[]).map(m => (
                        <ClMenuItem key={m} role="option" checked={mode === m}
                            onSelect={() => setMode(m)}>{MODE_LABEL[m]}</ClMenuItem>
                    ))}
                    {mode !== 'everywhere' && (
                        <>
                            <ClMenuSeparator />
                            <ClMenuLabel>{(mode === 'only' ? t('Only these {many}', { many: noun.many }) : t('Skip these {many}', { many: noun.many }))}</ClMenuLabel>
                            {shouldSearch(options.length) && (
                                <div className="mk-search"><input data-mk-item="" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('Find {one}', { one: noun.one })} aria-label={t('Find {one}', { one: noun.one })} /></div>
                            )}
                            {shown.length === 0 && <div className="mk-empty" role="status">{(query ? t('No {one} matches.', { one: noun.one }) : t('No {many} yet.', { many: noun.many }))}</div>}
                            {shown.map(o => (
                                <ClMenuItem key={o.value} role="menuitemcheckbox" check="box" checked={ids.includes(o.value)}
                                    onSelect={() => toggle(o.value)}>{o.label}</ClMenuItem>
                            ))}
                        </>
                    )}
                </div>
                {note && <div className="mk-menu-note">{note}</div>}
                <div className="mk-menu-foot"><span /><button type="button" className="mk-link is-strong" data-mk-item="" onClick={() => setOpen(false)}>{t('Done')}</button></div>
            </ClMenu>
        </>
    );
};

// ── Small shared bits ─────────────────────────────────────────────────────────

/** A tinted box for a privacy fact or an honest limit (SPEC 2.4). Lume = information, Glow = caution, Flash = blocked. */
export const KitNote: React.FC<{ tone?: 'info' | 'caution' | 'blocked'; children: React.ReactNode; action?: React.ReactNode }> = ({ tone = 'info', children, action }) => (
    <div className={`mk-note is-${tone}`} role={tone === 'info' ? 'note' : 'status'}>
        <div className="mk-note-body">{children}</div>
        {action}
    </div>
);
