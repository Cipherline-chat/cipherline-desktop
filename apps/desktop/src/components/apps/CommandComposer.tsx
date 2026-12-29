/* eslint-disable react-refresh/only-export-components -- the hook and its two private views (palette, form) belong together */
/**
 * Bot platform T8: the `/` command palette and the command form (plan section 9 "Composer").
 *
 * Typing `/` at the start of an empty composer in a server channel opens the palette: the commands of the apps
 * installed here, grouped by app, filtered as you type, keyboard-first (↑ ↓ Tab Enter Esc). Choosing a command with
 * no options runs it; one with options opens the form docked above the composer: one field per option, required
 * first, live validation, choices / true-false / member / role / channel pickers, and autocomplete rows from the bot
 * with the "<App> sees what you type here" hint. Enter runs, Esc closes.
 *
 * What a member types into the form goes ONLY to the bot (sealed in main). Nothing typed here is sent to Cipherline in
 * clear, and nothing here is stored.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bots } from '@cipherline/shared';
import { Eye, Loader2, Play, X } from 'lucide-react';
import { ClButton, ClInput, ClSelect } from '../cl';
import { computeMenuPlacement } from '../cl/anchoredPlacement';
import { appsUsable, autocomplete, cachedPalette, invoke, loadPalette, recordFailure } from '../../utils/apps/appsClient';
import {
    buildAutocompleteData, buildCommandData, checkAll, commandQuery, filterEntries, flattenCommands,
    channelChoices, channelChoiceLabel, type ChannelChoice, type CommandEntry, type OptionInput, type ResolvedNames,
} from '../../utils/apps/commandModel';
import { AppAvatar, AppTag } from './AppIdentity';
import { appIconSource } from './useAppImage';
import { useCommandFormSize } from './useCommandFormSize';
import { useAppsVersion } from './useApps';
import { t } from '../../i18n';
import './apps.css';

const T = Bots.ApplicationCommandOptionType;

export interface PickerLists {
    members: { id: string; name: string }[];
    roles: { id: string; name: string }[];
    channels: ChannelChoice[];
}

export interface CommandComposerArgs {
    serverId: string | null;
    /** The channel, or with `dm` the bot DM. */
    channelId: string | null;
    /** A DM with a bot (no server): the palette is that bot's own commands. */
    dm?: boolean;
    /** The composer's current text. */
    text: string;
    /** Clear the composer (after a command is chosen). */
    clearText: () => void;
    /** Put text in the composer (↑ brings the last command back). */
    setText: (text: string) => void;
    /** The id of my newest message here: a command is only recalled by ↑ while I have sent nothing since it. */
    lastOwnMessageId: () => string | null;
    /** The composer element the palette sits above. */
    anchorEl: HTMLElement | null;
    /** Put the cursor back in the message box (after a command is run, or its form closed). */
    focusInput: () => void;
    lists: PickerLists;
}

export interface CommandComposer {
    /** Call first in the composer's onKeyDown; true = the key was used here. */
    handleKey: (e: React.KeyboardEvent) => boolean;
    /** True while the form is open (the composer's own send is paused). */
    formOpen: boolean;
    element: React.ReactNode;
}

function optionTypeLabel(type: number): string {
    switch (type) {
        case T.String: return t('Text');
        case T.Integer: return t('Whole number');
        case T.Number: return t('Number');
        case T.Boolean: return t('True or false');
        case T.User: return t('Member');
        case T.Role: return t('Role');
        case T.Channel: return t('Channel');
        case T.Mentionable: return t('Member or role');
        case T.Attachment: return t('File');
        default: return '';
    }
}

export function useCommandComposer(a: CommandComposerArgs): CommandComposer {
    useAppsVersion();
    const usable = appsUsable() && (!!a.serverId || !!a.dm) && !!a.channelId;
    const query = usable ? commandQuery(a.text) : null;
    const [dismissedFor, setDismissedFor] = useState<string | null>(null);
    const [sel, setSel] = useState(0);
    const [loading, setLoading] = useState(false);
    const [form, setForm] = useState<{ entry: CommandEntry; initial: CommandInputs } | null>(null);
    // The last command run in each channel, so ↑ can bring it back to be changed and run again. Memory only, never stored.
    const history = useRef(new Map<string, { key: string; fullName: string; inputs: CommandInputs; after: string | null }>());
    const recalled = useRef<string | null>(null);

    useEffect(() => {
        if (query === null) return;
        // Item 11: per channel, so commands turned off in this channel are simply not offered.
        if (cachedPalette(a.serverId, a.channelId)) return;
        setLoading(true);
        loadPalette(a.serverId, false, a.channelId).catch(() => undefined).finally(() => setLoading(false));
    }, [query === null, a.serverId, a.channelId]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => { setForm(null); setDismissedFor(null); recalled.current = null; }, [a.channelId]);

    const palette = usable ? cachedPalette(a.serverId, a.channelId) : null;
    const entries = useMemo(() => flattenCommands(palette ?? []), [palette]);
    const shown = useMemo(() => (query === null ? [] : filterEntries(entries, query, 25)), [entries, query]);
    const paletteOpen = query !== null && dismissedFor !== a.text && !form && (shown.length > 0 || loading || entries.length === 0);
    useEffect(() => { setSel(Math.max(0, shown.findIndex((e) => entryKey(e) === recalled.current))); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

    const run = useCallback(async (entry: CommandEntry, data: Record<string, unknown>) => {
        if (!a.channelId) return;
        const args = {
            serverId: a.serverId, channelId: a.channelId, appId: entry.app.id, appName: entry.app.name,
            type: Bots.InteractionType.ApplicationCommand, data, commandId: entry.command.id, commandName: entry.command.name,
            label: `/${entry.fullName}`,
        };
        const r = await invoke(args);
        if (!r.ok) recordFailure(args, r.code);
    }, [a.serverId, a.channelId]);

    // After the form is gone (and after the Enter that ran it has finished), typing goes to the message box again.
    const refocus = () => { setTimeout(() => a.focusInput(), 0); };

    const remember = (entry: CommandEntry, inputs: CommandInputs) => {
        if (a.channelId) history.current.set(a.channelId, { key: entryKey(entry), fullName: entry.fullName, inputs, after: a.lastOwnMessageId() });
    };

    const choose = useCallback((entry: CommandEntry) => {
        const last = a.channelId ? history.current.get(a.channelId) : undefined;
        const initial = recalled.current === entryKey(entry) && last?.key === recalled.current ? last.inputs : {};
        recalled.current = null;
        a.clearText();
        if (entry.options.length === 0) { remember(entry, {}); refocus(); void run(entry, buildCommandData(entry, [])); }
        else setForm({ entry, initial });
    }, [a, run]);

    const handleKey = useCallback((e: React.KeyboardEvent): boolean => {
        if (usable && !form && a.text === '' && e.key === 'ArrowUp' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
            const last = history.current.get(a.channelId!);
            if (last && last.after === a.lastOwnMessageId()) {
                e.preventDefault();
                recalled.current = last.key;
                setDismissedFor(null);
                a.setText(`/${last.fullName}`);
                refocus();
                return true;
            }
        }
        if (!paletteOpen || !shown.length) {
            if (paletteOpen && e.key === 'Escape') { setDismissedFor(a.text); e.preventDefault(); return true; }
            return false;
        }
        if (e.key === 'ArrowDown') { setSel((i) => (i + 1) % shown.length); e.preventDefault(); return true; }
        if (e.key === 'ArrowUp') { setSel((i) => (i - 1 + shown.length) % shown.length); e.preventDefault(); return true; }
        if (e.key === 'Enter' || e.key === 'Tab') { choose(shown[Math.min(sel, shown.length - 1)]); e.preventDefault(); return true; }
        if (e.key === 'Escape') { setDismissedFor(a.text); e.preventDefault(); return true; }
        return false;
    }, [paletteOpen, shown, sel, choose, a, usable, form]);

    const element = (
        <>
            {paletteOpen && a.anchorEl && createPortal(
                <CommandPalette anchorEl={a.anchorEl} entries={shown} selected={sel} loading={loading} empty={!loading && entries.length === 0} dm={!!a.dm} onHover={setSel} onChoose={choose} />,
                document.body,
            )}
            {form && a.channelId && (
                <CommandForm
                    key={entryKey(form.entry)}
                    entry={form.entry}
                    initial={form.initial}
                    serverId={a.serverId}
                    channelId={a.channelId}
                    lists={a.lists}
                    onClose={() => { setForm(null); refocus(); }}
                    onRun={(data, inputs) => { remember(form.entry, inputs); setForm(null); refocus(); void run(form.entry, data); }}
                />
            )}
        </>
    );
    return { handleKey, formOpen: !!form, element };
}

type CommandInputs = Record<string, OptionInput | undefined>;
const entryKey = (e: CommandEntry) => `${e.app.id}:${e.command.id}:${e.fullName}`;

// ── palette ────────────────────────────────────────────────────────────────

const CommandPalette: React.FC<{
    anchorEl: HTMLElement; entries: CommandEntry[]; selected: number; loading: boolean; empty: boolean; dm: boolean;
    onHover: (i: number) => void; onChoose: (e: CommandEntry) => void;
}> = ({ anchorEl, entries, selected, loading, empty, dm, onHover, onChoose }) => {
    const selRef = useRef<HTMLButtonElement | null>(null);
    useEffect(() => { selRef.current?.scrollIntoView({ block: 'nearest' }); }, [selected]);
    const r = anchorEl.getBoundingClientRect();
    const width = Math.min(Math.max(r.width, 320), 560, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    let lastApp: string | null = null;
    return (
        <div
            className="app-palette"
            role="listbox"
            aria-label={t('Bot commands')}
            style={{ position: 'fixed', left, width, bottom: window.innerHeight - r.top + 6, maxHeight: Math.min(520, Math.max(160, r.top - 24)) }}
            onMouseDown={(e) => e.preventDefault()}
        >
            {loading && !entries.length && <div className="app-palette-empty"><Loader2 size={14} className="app-spin" aria-hidden="true" />{t('Loading commands…')}</div>}
            {empty && <div className="app-palette-empty">{dm ? t('This bot has no commands for messages.') : t('No bots with commands in this server yet.')}</div>}
            {!loading && !empty && !entries.length && <div className="app-palette-empty">{t('No matching commands.')}</div>}
            {entries.map((e, i) => {
                const head = e.app.id !== lastApp;
                lastApp = e.app.id;
                const required = e.options.filter((o) => o.required);
                return (
                    <React.Fragment key={`${e.app.id}:${e.command.id}:${e.fullName}`}>
                        {head && (
                            <div className="app-palette-group">
                                <AppAvatar id={e.app.id} name={e.app.name} size={16} image={e.app.icon} source={appIconSource(e.app.id)} />
                                <span className="app-palette-group-name">{e.app.name}</span>
                                <AppTag kind="app" verified={e.app.verified} />
                            </div>
                        )}
                        <button
                            type="button"
                            role="option"
                            aria-selected={i === selected}
                            ref={i === selected ? selRef : undefined}
                            className={`app-palette-item${i === selected ? ' is-sel' : ''}`}
                            onMouseEnter={() => onHover(i)}
                            onClick={() => onChoose(e)}
                        >
                            <span className="app-palette-line">
                                <span className="app-palette-name">/{e.fullName}</span>
                                {required.map((o) => <span key={o.name} className="app-chip">{o.name}</span>)}
                                {e.options.length > required.length && <span className="app-chip app-chip--opt">{t('+{n} optional', { n: e.options.length - required.length })}</span>}
                            </span>
                            {e.description && <span className="app-palette-desc">{e.description}</span>}
                        </button>
                    </React.Fragment>
                );
            })}
        </div>
    );
};

// ── autocomplete list ──────────────────────────────────────────────────────

const AC_MAX_HEIGHT = 360;

/**
 * The bot's suggestions under (or over) one field. Drawn on <body> with fixed coordinates: inside the form it was cut off by the
 * fields' own scroll box. Opens below when it fits, otherwise above, and never leaves the window.
 */
const AcList: React.FC<{ anchor: HTMLElement; children: React.ReactNode }> = ({ anchor, children }) => {
    const ref = useRef<HTMLDivElement | null>(null);
    const place = useCallback(() => {
        const el = ref.current;
        if (!el) return;
        const r = anchor.getBoundingClientRect();
        // A field scrolled out of the form takes its list with it.
        const box = anchor.closest('.app-cmdform-fields')?.getBoundingClientRect();
        el.style.visibility = box && (r.bottom <= box.top || r.top >= box.bottom) ? 'hidden' : 'visible';
        const p = computeMenuPlacement(r, el.scrollHeight + 2, { width: window.innerWidth, height: window.innerHeight },
            { gap: 4, maxMenuHeight: AC_MAX_HEIGHT, maxWidth: r.width, contentWidth: r.width });
        el.style.left = `${p.left}px`;
        el.style.width = `${p.width}px`;
        el.style.top = p.openUp ? 'auto' : `${p.top}px`;
        el.style.bottom = p.openUp ? `${p.bottom}px` : 'auto';
        el.style.maxHeight = `${p.maxHeight}px`;
    }, [anchor]);
    // Every render: the list's height changes with the bot's answer, and an error line above can move the field.
    useLayoutEffect(place);
    useEffect(() => {
        window.addEventListener('scroll', place, true);
        window.addEventListener('resize', place);
        return () => {
            window.removeEventListener('scroll', place, true);
            window.removeEventListener('resize', place);
        };
    }, [place]);
    // preventDefault keeps the field focused while a suggestion (or the scrollbar) is clicked.
    return createPortal(<div ref={ref} className="app-ac" role="listbox" onMouseDown={(e) => e.preventDefault()}>{children}</div>, document.body);
};

// ── form ───────────────────────────────────────────────────────────────────

export const CommandForm: React.FC<{
    entry: CommandEntry; serverId: string | null; channelId: string; lists: PickerLists;
    initial: CommandInputs; onClose: () => void; onRun: (data: Record<string, unknown>, inputs: CommandInputs) => void;
}> = ({ entry, serverId, channelId, lists, initial, onClose, onRun }) => {
    const options = useMemo(() => [...entry.options].sort((x, y) => Number(!!y.required) - Number(!!x.required)), [entry.options]);
    const [inputs, setInputs] = useState<CommandInputs>(initial);
    const [touched, setTouched] = useState(false);
    const [focus, setFocus] = useState<string | null>(null);
    const [acAnchor, setAcAnchor] = useState<HTMLElement | null>(null);
    const [ac, setAc] = useState<{ name: string; choices: { name: string; value: string | number }[]; loading: boolean } | null>(null);
    const acTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const acSeq = useRef(0);
    const rootRef = useRef<HTMLDivElement | null>(null);
    const resize = useCommandFormSize(rootRef);
    // Focus goes into the box, whatever its first field is (a drop-down too), so Enter works as the hint says.
    useEffect(() => {
        const box = rootRef.current;
        (box?.querySelector<HTMLElement>('.app-cmdform-fields :is(input, textarea, button[aria-haspopup])')
            ?? box?.querySelector<HTMLElement>('.app-cmdform-run'))?.focus();
    }, []);
    useEffect(() => () => { if (acTimer.current) clearTimeout(acTimer.current); }, []);

    const { filled, errors, missing } = checkAll(entry, inputs);
    const canRun = missing.length === 0 && Object.keys(errors).length === 0;

    const set = (name: string, v: OptionInput | undefined) => setInputs((p) => ({ ...p, [name]: v }));

    const requestAc = (name: string, next: Record<string, OptionInput | undefined>) => {
        if (acTimer.current) clearTimeout(acTimer.current);
        const seq = ++acSeq.current;
        setAc({ name, choices: ac?.name === name ? ac.choices : [], loading: true });
        acTimer.current = setTimeout(async () => {
            const choices = await autocomplete({
                serverId, channelId, appId: entry.app.id, appName: entry.app.name, type: Bots.InteractionType.ApplicationCommandAutocomplete,
                data: buildAutocompleteData(entry, next, name), commandId: entry.command.id, commandName: entry.command.name,
            });
            if (seq === acSeq.current) setAc({ name, choices, loading: false });
        }, 300);
    };

    const submit = () => {
        setTouched(true);
        if (!canRun) return;
        const resolved: ResolvedNames = {};
        for (const f of filled) {
            const id = String(f.value);
            if (f.option.type === T.User || (f.option.type === T.Mentionable && lists.members.some((m) => m.id === id))) {
                const m = lists.members.find((x) => x.id === id);
                if (m) (resolved.users ??= {})[id] = { id, username: m.name };
            } else if (f.option.type === T.Role || f.option.type === T.Mentionable) {
                const r = lists.roles.find((x) => x.id === id);
                if (r) (resolved.roles ??= {})[id] = { id, name: r.name };
            } else if (f.option.type === T.Channel) {
                const c = lists.channels.find((x) => x.id === id);
                if (c) (resolved.channels ??= {})[id] = { id, name: c.name, type: c.type };
            }
        }
        onRun(buildCommandData(entry, filled, resolved), inputs);
    };

    // A drop-down's menu is drawn on <body>, and React still bubbles its keys here: they belong to the menu.
    const fromBox = (e: React.KeyboardEvent) => !!rootRef.current?.contains(e.target as Node);

    // Capture phase: a closed drop-down would otherwise take Enter to open itself. It still opens with Space or the
    // arrows, and with Enter while the command cannot run yet.
    const onKeyDownCapture = (e: React.KeyboardEvent) => {
        if (e.key !== 'Enter' || e.shiftKey || e.repeat || !canRun || !fromBox(e)) return;
        if (!(e.target as HTMLElement).matches('button[aria-haspopup="listbox"][aria-expanded="false"]')) return;
        e.preventDefault(); e.stopPropagation();
        submit();
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (!fromBox(e)) return;
        if (e.key === 'Escape') {
            e.preventDefault(); e.stopPropagation();
            if (ac && ac.name === focus) { if (acTimer.current) clearTimeout(acTimer.current); acSeq.current++; setAc(null); } else onClose();
            return;
        }
        if (e.key === 'Enter' && !e.shiftKey && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); submit(); }
    };

    const pickerOptions = (o: { type: number; channel_types?: number[] }) => {
        const choices = o.type === T.Channel
            ? channelChoices(o, lists.channels).map((c) => ({ value: c.id, label: channelChoiceLabel(c) }))
            : (o.type === T.User ? lists.members : o.type === T.Role ? lists.roles : [...lists.members, ...lists.roles]).map((x) => ({ value: x.id, label: x.name }));
        return [{ value: '', label: t('Choose…') }, ...choices.slice(0, 500)];
    };

    return (
        <div ref={rootRef} className="app-cmdform" data-sized={resize.style.height ? '' : undefined} style={resize.style} role="group" aria-label={t('Run /{name}', { name: entry.fullName })} onKeyDownCapture={onKeyDownCapture} onKeyDown={onKeyDown}>
            {resize.grips}
            <div className="app-cmdform-head">
                <AppAvatar id={entry.app.id} name={entry.app.name} size={22} image={entry.app.icon} source={appIconSource(entry.app.id)} />
                <span className="app-cmdform-name">/{entry.fullName}</span>
                <span className="app-cmdform-app">{entry.app.name}</span>
                {entry.description && <span className="app-cmdform-desc">{entry.description}</span>}
                <button type="button" className="app-icon-btn app-cmdform-x" aria-label={t('Close')} title={t('Close (Esc)')} onClick={onClose}><X size={15} /></button>
            </div>
            <div className="app-cmdform-fields">
                {options.map((o) => {
                    const id = `app-opt-${o.name}`;
                    const inp = inputs[o.name];
                    const err = touched ? (errors[o.name] ?? (missing.includes(o.name) ? t('Required') : null)) : (inp && inp.raw !== '' ? errors[o.name] ?? null : null);
                    const hasChoices = !!o.choices?.length;
                    let control: React.ReactNode;
                    if (hasChoices || o.type === T.Boolean) {
                        const opts = hasChoices
                            ? o.choices!.map((c) => ({ value: String(c.value), label: c.name }))
                            : [{ value: 'true', label: t('True') }, { value: 'false', label: t('False') }];
                        control = <ClSelect className="app-cmdform-select" ariaLabel={o.name} id={id} value={inp?.raw ?? ''} options={[{ value: '', label: t('Choose…') }, ...opts]} onChange={(v: string) => set(o.name, v ? { raw: v } : undefined)} />;
                    } else if (o.type === T.User || o.type === T.Role || o.type === T.Channel || o.type === T.Mentionable) {
                        control = <ClSelect className="app-cmdform-select" ariaLabel={o.name} id={id} value={inp?.raw ?? ''} options={pickerOptions(o)} search={{ filter: (all, q) => all.filter((x) => String(x.label).toLowerCase().includes(q.toLowerCase())), placeholder: t('Search') }} onChange={(v: string) => set(o.name, v ? { raw: v } : undefined)} />;
                    } else if (o.type === T.Attachment) {
                        control = <div className="app-cmdform-note">{t('Files for bots are not supported yet.')}</div>;
                    } else {
                        control = (
                            <ClInput
                                id={id}
                                className="app-cmdform-input"
                                value={inp?.raw ?? ''}
                                inputMode={o.type === T.Integer || o.type === T.Number ? 'decimal' : undefined}
                                maxLength={o.type === T.String ? Math.min(o.max_length ?? 6000, 6000) : 32}
                                placeholder={o.description || optionTypeLabel(o.type)}
                                error={!!err}
                                autoComplete="off"
                                onFocus={(e) => { setFocus(o.name); setAcAnchor(e.currentTarget); if (o.autocomplete) requestAc(o.name, inputs); }}
                                onBlur={() => setFocus((f) => (f === o.name ? null : f))}
                                onChange={(e) => {
                                    const next = { ...inputs, [o.name]: e.target.value ? { raw: e.target.value } : undefined };
                                    setInputs(next);
                                    if (o.autocomplete) requestAc(o.name, next);
                                }}
                            />
                        );
                    }
                    const showAc = o.autocomplete && focus === o.name && ac?.name === o.name;
                    return (
                        <div key={o.name} className={`app-cmdform-field${err ? ' has-err' : ''}`}>
                            <label htmlFor={id} className="app-cmdform-label">
                                <span className="app-cmdform-oname">{o.name}</span>
                                {o.required ? <span className="app-req">{t('required')}</span> : <span className="app-opt-tag">{t('optional')}</span>}
                                <span className="app-cmdform-type">{optionTypeLabel(o.type)}</span>
                            </label>
                            {control}
                            {err && <div className="app-cmdform-err" role="alert">{err}</div>}
                            {showAc && acAnchor && (
                                <AcList anchor={acAnchor}>
                                    <div className="app-ac-hint"><Eye size={12} aria-hidden="true" />{t('{app} sees what you type here', { app: entry.app.name })}</div>
                                    {ac!.loading && !ac!.choices.length && <div className="app-ac-empty"><Loader2 size={12} className="app-spin" aria-hidden="true" />{t('Asking {app}…', { app: entry.app.name })}</div>}
                                    {!ac!.loading && !ac!.choices.length && <div className="app-ac-empty">{t('No suggestions')}</div>}
                                    {ac!.choices.map((c, j) => (
                                        <button key={j} type="button" role="option" aria-selected={false} className="app-ac-item" onClick={() => {
                                            set(o.name, { raw: String(c.value), label: c.name });
                                            setAc(null);
                                        }}>{c.name}</button>
                                    ))}
                                </AcList>
                            )}
                        </div>
                    );
                })}
            </div>
            <div className="app-cmdform-foot">
                <span className="app-cmdform-hint">{t('Only {app} sees what you enter. Enter runs, Esc closes.', { app: entry.app.name })}</span>
                <ClButton size="sm" variant="ghost" onClick={onClose}>{t('Cancel')}</ClButton>
                <ClButton size="sm" className="app-cmdform-run" disabled={touched && !canRun} onClick={submit}><Play size={13} /> {t('Run')}</ClButton>
            </div>
        </div>
    );
};
