import React, { useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { ClMenu, ClMenuItem } from './ClMenu';
import { filterOptions, pillText, shouldSearch, toggleValue, type MenuOption } from './menuNav';
import '../../styles/mod-kit.css';
import { t } from '../../i18n';

export interface ClFilterOption extends MenuOption {
    /** Leading visual (an avatar, a channel hash). */
    icon?: React.ReactNode;
}

interface ClFilterMenuProps {
    /** The pill's plain name when nothing is picked ("Category", "Done by"). */
    label: string;
    options: readonly ClFilterOption[];
    /** Picked values. Single-select uses at most one. */
    value: readonly string[];
    onChange: (next: string[]) => void;
    /** Several picks: the menu stays open after each one and gets Clear and Done. */
    multi?: boolean;
    /** Plural noun for "2 categories". */
    noun?: string;
    icon?: React.ReactNode;
    /** Right-half triggers end-align so the menu does not run off the edge. */
    align?: 'start' | 'end';
    searchPlaceholder?: string;
    /** Shown when the list (or the search) is empty. */
    emptyText?: string;
    /** Force or forbid the search field. Default: searchable at 8+ options. */
    searchable?: boolean;
    /** An "everything" row at the top of a single-select menu that clears the pick. */
    clearLabel?: string;
    disabled?: boolean;
    loading?: boolean;
    /** Multi only: the picks are SENT, so Done becomes this button and closing any other way is a dismiss. */
    submit?: { label: string; disabled: boolean; onSubmit: () => void };
    onDismiss?: () => void;
}

/**
 * A pill trigger showing its value that opens a portaled, searchable list (SPEC 2.1 / 4.3). Used by the audit
 * log (Category, Done by, About member, Channel, Date), and meant for Cases and Members next.
 * The trigger turns Lume while a value is set, so active filters are visible at a glance.
 */
export const ClFilterMenu: React.FC<ClFilterMenuProps> = ({
    label, options, value, onChange, multi, noun, icon, align = 'start', searchPlaceholder, emptyText = 'Nothing to pick yet.',
    searchable, clearLabel, disabled, loading, submit, onDismiss,
}) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [viaKeyboard, setViaKeyboard] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const uid = useId();
    const hasSearch = searchable ?? shouldSearch(options.length);
    const shown = useMemo(() => filterOptions(options, query), [options, query]);
    const active = value.length > 0;

    const hide = () => { setOpen(false); setQuery(''); };
    const close = () => { hide(); onDismiss?.(); };
    const pick = (v: string) => {
        if (multi) onChange(toggleValue(value, v));
        else { onChange(value[0] === v ? [] : [v]); close(); }
    };

    return (
        <>
            <button
                ref={trigger}
                type="button"
                className={`mk-pill${active ? ' is-active' : ''}${open ? ' is-open' : ''}`}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? uid : undefined}
                disabled={disabled}
                onClick={() => { setViaKeyboard(false); if (open) close(); else setOpen(true); }}
                onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setViaKeyboard(true); setOpen(true); } }}
            >
                {icon && <span className="mk-pill-ico" aria-hidden="true">{icon}</span>}
                <span className="mk-pill-text">{pillText(label, options, value, noun)}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={close} anchorRef={trigger} align={align} role="dialog" label={label} focusFirst={viaKeyboard && !hasSearch} contentWidth={260}>
                <div id={uid} className="mk-list" role="listbox" aria-multiselectable={multi || undefined} aria-label={label}>
                    {hasSearch && (
                        <div className="mk-search">
                            <Search size={14} aria-hidden="true" />
                            <input
                                autoFocus
                                data-mk-item=""
                                value={query}
                                onChange={e => setQuery(e.target.value)}
                                placeholder={searchPlaceholder ?? t('Find {label}', { label: label.toLowerCase() })}
                                aria-label={searchPlaceholder ?? t('Find {label}', { label: label.toLowerCase() })}
                            />
                            {query && <button type="button" className="mk-search-x" aria-label={t('Clear search')} onClick={() => setQuery('')}><X size={12} /></button>}
                        </div>
                    )}
                    <div className="mk-scroll">
                        {!multi && clearLabel && !query && (
                            <ClMenuItem role="option" checked={!active} onSelect={() => { onChange([]); close(); }}>{clearLabel}</ClMenuItem>
                        )}
                        {loading && !options.length && <div className="mk-empty" role="status">{t('Loading…')}</div>}
                        {!loading && shown.length === 0 && (
                            <div className="mk-empty" role="status">{query ? t('No match for “{query}”.', { query }) : emptyText}</div>
                        )}
                        {shown.map(o => (
                            <ClMenuItem
                                key={o.value}
                                role="option"
                                check={multi ? 'box' : 'tick'}
                                checked={value.includes(o.value)}
                                icon={o.icon}
                                description={o.description}
                                trailing={o.count != null ? o.count : undefined}
                                onSelect={() => pick(o.value)}
                            >
                                {o.label}
                            </ClMenuItem>
                        ))}
                    </div>
                    {multi && (
                        <div className="mk-menu-foot">
                            <button type="button" className="mk-link" disabled={!active} onClick={() => onChange([])}>{t('Clear')}</button>
                            {submit
                                ? <button type="button" className="mk-link is-strong" data-mk-item="" disabled={submit.disabled} onClick={() => { hide(); submit.onSubmit(); }}>{submit.label}</button>
                                : <button type="button" className="mk-link is-strong" data-mk-item="" onClick={close}>{t('Done')}</button>}
                        </div>
                    )}
                </div>
            </ClMenu>
        </>
    );
};
