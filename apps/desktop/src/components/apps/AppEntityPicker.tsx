/**
 * Bot platform, contract 9.5.d: a bot's user / role / mentionable / channel menu (Discord select types 5-8).
 *
 * Lists only what this member's app already shows (server members, roles, the channels they can see), from the open
 * server's directory (utils/apps/pickerDirectory). Built on the house anchored menu (ClMenu + ClMenuItem): it stays
 * inside the window, arrows / Home / End move, Esc closes and gives focus back, Tab closes. Search over name and
 * username; long lists show the first 50 matches and say how many more a search would reveal.
 *
 * One pick (max 1) sends at once. Several picks keep the menu open with Clear and Choose; Choose is off until the
 * bot's minimum is met, and other rows turn off once its maximum is reached. Nothing is sent on close.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, FolderClosed, Hash, Search, Volume2, X } from 'lucide-react';
import { ClMenu, ClMenuItem, ClMenuLabel } from '../cl/ClMenu';
import type { RenderSelect } from '../../utils/apps/appMessageModel';
import type { PickerDirectory } from '../../utils/apps/pickerDirectory';
import { defaultPicks, filterEntries, pickEntries, picksValid, type PickEntry } from '../../utils/apps/selectModel';
import { t } from '../../i18n';

const SHOW_LIMIT = 50;

function placeholderFor(type: number): string {
    switch (type) {
        case 5: return t('Choose a member');
        case 6: return t('Choose a role');
        case 7: return t('Choose a member or role');
        case 8: return t('Choose a channel');
        default: return t('Make a selection');
    }
}

function emptyFor(type: number): string {
    switch (type) {
        case 5: return t('No members to choose from.');
        case 6: return t('No roles to choose from.');
        case 8: return t('No channels to choose from.');
        default: return t('Nothing to choose from.');
    }
}

const EntryIcon: React.FC<{ e: PickEntry }> = ({ e }) => {
    if (e.kind === 'user') return <span className="app-pick-avatar" aria-hidden="true">{(e.label.trim()[0] ?? '?').toUpperCase()}</span>;
    if (e.kind === 'role') return <span className="app-pick-dot" style={e.color ? { background: e.color } : undefined} aria-hidden="true" />;
    if (e.channelType === 2) return <Volume2 size={15} aria-hidden="true" />;
    if (e.channelType === 4) return <FolderClosed size={15} aria-hidden="true" />;
    return <Hash size={15} aria-hidden="true" />;
};

export interface AppEntityPickerProps {
    select: RenderSelect;
    dir: PickerDirectory | null;
    disabled?: boolean;
    busy?: boolean;
    /** The picks to send (already within min / max). */
    onSubmit?: (values: string[]) => void;
    /** Form mode: report every change instead of sending (the form's Submit sends). */
    onChange?: (values: string[]) => void;
    /** Form mode: the current picks. */
    value?: string[];
    ariaLabel?: string;
    id?: string;
    invalid?: boolean;
}

export const AppEntityPicker: React.FC<AppEntityPickerProps> = ({ select, dir, disabled, busy, onSubmit, onChange, value, ariaLabel, id, invalid }) => {
    const formMode = !!onChange;
    const [committed, setCommitted] = useState<string[]>(() => defaultPicks(select));
    const shownPicks = formMode ? (value ?? []) : committed;
    const [draft, setDraft] = useState<string[]>(shownPicks);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const trigger = useRef<HTMLButtonElement>(null);
    const search = useRef<HTMLInputElement>(null);
    // The menu is hidden for its first frame while it measures, so autoFocus alone would miss: focus once it shows.
    useEffect(() => {
        if (!open) return;
        const id = requestAnimationFrame(() => requestAnimationFrame(() => search.current?.focus({ preventScroll: true })));
        return () => cancelAnimationFrame(id);
    }, [open]);
    const listId = useId();
    const multi = select.max > 1;
    const loading = !dir || (dir.loading && dir.members.length === 0 && (select.selectType === 5 || select.selectType === 7));
    const entries = useMemo(
        () => pickEntries(select, dir, { members: t('Members'), roles: t('Roles'), noCategory: t('No category') }),
        [select, dir],
    );
    const { shown, more } = useMemo(() => filterEntries(entries, query, SHOW_LIMIT), [entries, query]);
    const byValue = useMemo(() => new Map(entries.map((e) => [e.value, e])), [entries]);
    const placeholder = select.placeholder ?? placeholderFor(select.selectType);
    const label = ariaLabel ?? placeholder;

    const nameOf = (v: string) => byValue.get(v)?.label ?? t('Unknown');
    const triggerText = shownPicks.length === 0
        ? null
        : shownPicks.length <= 2
            ? shownPicks.map(nameOf).join(', ')
            : t('{first} and {n} more', { first: nameOf(shownPicks[0]), n: shownPicks.length - 1 });

    const openMenu = () => {
        if (disabled || busy) return;
        setDraft(shownPicks);
        setQuery('');
        setOpen(true);
    };
    const close = () => { setOpen(false); setQuery(''); };
    const commit = (vals: string[]) => {
        if (formMode) { onChange?.(vals); return; }
        setCommitted(vals);
        onSubmit?.(vals);
    };
    const pick = (v: string) => {
        if (!multi) {
            close();
            commit([v]);
            return;
        }
        setDraft((d) => {
            const next = d.includes(v) ? d.filter((x) => x !== v) : d.length >= select.max ? d : [...d, v];
            if (formMode) onChange?.(next);
            return next;
        });
    };
    const done = () => {
        if (!picksValid(select, draft)) return;
        close();
        if (!formMode) commit(draft);
    };

    let lastGroup: string | null = null;
    return (
        <>
            <button
                ref={trigger}
                id={id}
                type="button"
                className={`app-pick-trigger${shownPicks.length ? ' has-value' : ''}${open ? ' is-open' : ''}${invalid ? ' is-invalid' : ''}`}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                aria-label={triggerText ? `${label}: ${triggerText}` : label}
                disabled={disabled || busy}
                onClick={(e) => { e.stopPropagation(); if (open) close(); else openMenu(); }}
                onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMenu(); } }}
            >
                <span className={`app-pick-text${triggerText ? '' : ' is-placeholder'}`}>{triggerText ?? placeholder}</span>
                {busy ? <span className="app-btn-spin" aria-hidden="true" /> : <ChevronDown size={15} className="app-pick-chev" aria-hidden="true" />}
            </button>
            <ClMenu open={open} onClose={close} anchorRef={trigger} role="dialog" label={label} contentWidth={300} className="app-pick-menu">
                <div id={listId} className="mk-list" role="listbox" aria-multiselectable={multi || undefined} aria-label={label}>
                    <div className="mk-search">
                        <Search size={14} aria-hidden="true" />
                        <input
                            ref={search}
                            data-mk-item=""
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) { e.preventDefault(); pick(shown[0].value); } }}
                            placeholder={t('Search')}
                            aria-label={t('Search')}
                        />
                        {query && <button type="button" className="mk-search-x" aria-label={t('Clear search')} onClick={() => setQuery('')}><X size={12} /></button>}
                    </div>
                    <div className="mk-scroll">
                        {loading && <div className="mk-empty" role="status"><span className="app-btn-spin" aria-hidden="true" /> {t('Loading…')}</div>}
                        {!loading && shown.length === 0 && (
                            <div className="mk-empty" role="status">{query ? t('No match for “{query}”.', { query }) : emptyFor(select.selectType)}</div>
                        )}
                        {!loading && shown.map((e) => {
                            const heading = e.group && e.group !== lastGroup ? e.group : null;
                            lastGroup = e.group;
                            const on = draft.includes(e.value);
                            const full = multi && !on && draft.length >= select.max;
                            return (
                                <React.Fragment key={`${e.kind}:${e.value}`}>
                                    {heading && <ClMenuLabel>{heading}</ClMenuLabel>}
                                    <ClMenuItem
                                        role="option"
                                        check={multi ? 'box' : 'tick'}
                                        checked={on}
                                        disabled={full}
                                        icon={<EntryIcon e={e} />}
                                        description={e.sub ?? undefined}
                                        onSelect={() => pick(e.value)}
                                    >
                                        {e.label}
                                    </ClMenuItem>
                                </React.Fragment>
                            );
                        })}
                        {!loading && more > 0 && <div className="mk-empty app-pick-more">{t('Keep typing to see {n} more.', { n: more })}</div>}
                    </div>
                    {multi && (
                        <div className="mk-menu-foot">
                            <span className="app-pick-count">
                                {select.min > 1
                                    ? t('{n} of {min}-{max} chosen', { n: draft.length, min: select.min, max: select.max })
                                    : t('{n} of {max} chosen', { n: draft.length, max: select.max })}
                            </span>
                            <span className="app-pick-foot-btns">
                                <button type="button" className="mk-link" disabled={!draft.length} onClick={() => { setDraft([]); if (formMode) onChange?.([]); }}>{t('Clear')}</button>
                                <button type="button" className="mk-link is-strong" data-mk-item="" disabled={!formMode && !picksValid(select, draft)} onClick={done}>{formMode ? t('Done') : t('Choose')}</button>
                            </span>
                        </div>
                    )}
                </div>
            </ClMenu>
        </>
    );
};

export default AppEntityPicker;
