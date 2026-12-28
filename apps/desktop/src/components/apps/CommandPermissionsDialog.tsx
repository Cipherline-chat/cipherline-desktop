/**
 * Bot parity item 11: Server settings → Bots → <bot> → Command permissions (Discord's Integrations page).
 *
 * Left: "Bot-wide defaults" and every command the bot offers here, each marked "Uses defaults" or "Custom".
 * Right: the selected one's rules: roles and members allowed or denied, the All-channels switch with per-channel
 * exceptions, and for a command the "Use the bot-wide defaults" switch. Save sends one PUT per changed row (optimistic:
 * shown as saved at once, rolled back with an error if the server refuses). The server enforces everything again
 * (contract 9.5.c); the logic lives in utils/apps/commandPermsModel.ts.
 */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Hash, Loader2, Plus, Search, Shield, SlidersHorizontal, User as UserIcon, Users, X } from 'lucide-react';
import type { Bots } from '@cipherline/shared';
import { ClButton, ClConfirm, ClModal, ClSearch, ClToggle } from '../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader } from '../dialog/DialogFrame';
import { appsApi, AppsApiError } from '../../utils/apps/appsApi';
import { invalidatePalette } from '../../utils/apps/appsClient';
import { useEscape } from '../../hooks/useEscape';
import {
    ALL_CHANNELS, T_CHANNEL, T_ROLE, T_USER, addChannelException, allChannelsOn, changedTargets, draftFromView, isDirty,
    MAX_ENTRIES, pickCandidates, permsErrorText, removeEntry, setAllChannels, summarise, upsert,
    type Overwrite, type PermsDraft, type PickItem,
} from '../../utils/apps/commandPermsModel';
import { t } from '../../i18n';
import './apps.css';

interface Props {
    serverId: string;
    token: string;
    app: { application_id: string; name: string };
    onClose: () => void;
}

interface Directory { roles: PickItem[]; members: PickItem[]; channels: PickItem[] }

const hex = (c: number | null | undefined) => (c != null && c >= 0 ? `#${c.toString(16).padStart(6, '0')}` : null);

function errCode(e: unknown): string {
    return e instanceof AppsApiError ? e.code : 'ERROR';
}

export const CommandPermissionsDialog: React.FC<Props> = ({ serverId, token, app, onClose }) => {
    const sid = serverId.toLowerCase();
    const aid = app.application_id.toLowerCase();
    const [view, setView] = useState<Bots.ServerAppCommandPermissionsView | null>(null);
    const [loadErr, setLoadErr] = useState<string | null>(null);
    const [dir, setDir] = useState<Directory>({ roles: [], members: [], channels: [] });
    const [saved, setSaved] = useState<PermsDraft | null>(null);
    const [draft, setDraft] = useState<PermsDraft | null>(null);
    const [selected, setSelected] = useState<string>(aid);
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [justSaved, setJustSaved] = useState(false);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [reload, setReload] = useState(0);

    useEffect(() => {
        let cancelled = false;
        appsApi.commandPermissions(token, sid, aid)
            .then((v) => {
                if (cancelled) return;
                const d = draftFromView(v);
                setView(v); setSaved(d); setDraft(d);
            })
            .catch((e) => { if (!cancelled) setLoadErr(permsErrorText(errCode(e), t)); });
        // The pickers' directory. Members are an enhancement: a failure leaves roles and channels usable.
        Promise.allSettled([appsApi.serverRoles(token, sid), appsApi.serverChannels(token, sid), appsApi.serverMembers(token, sid)]).then(([r, c, m]) => {
            if (cancelled) return;
            const roles = r.status === 'fulfilled' ? (r.value as { role_id: string; name: string; color?: number; position?: number; is_everyone?: boolean }[]) : [];
            const chans = c.status === 'fulfilled' ? (c.value as { channel_id: string; name?: string | null; kind?: string }[]) : [];
            const mems = m.status === 'fulfilled' ? (m.value as { user_id: string; nickname?: string | null; username?: string | null }[]) : [];
            setDir({
                roles: [
                    { id: sid, type: T_ROLE, name: '@everyone', hint: t('Everyone in the server') },
                    ...roles.filter((x) => !x.is_everyone).sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
                        .map((x) => ({ id: x.role_id.toLowerCase(), type: T_ROLE, name: x.name, color: x.color ?? null, hint: t('Role') })),
                ],
                members: mems.map((x) => ({ id: x.user_id.toLowerCase(), type: T_USER, name: x.nickname || x.username || t('Member'), hint: x.nickname && x.username ? x.username : t('Member') })),
                channels: chans.filter((x) => (x.kind ?? 'text') === 'text').map((x) => ({ id: x.channel_id.toLowerCase(), type: T_CHANNEL, name: x.name || t('Channel') })),
            });
        });
        return () => { cancelled = true; };
    }, [token, sid, aid, reload]);

    const names = useMemo(() => {
        const m = new Map<string, PickItem>();
        for (const x of [...dir.roles, ...dir.members, ...dir.channels]) m.set(`${x.type}:${x.id}`, x);
        return m;
    }, [dir]);
    const nameOf = useCallback((o: Overwrite): { name: string; color?: string | null } => {
        if (o.type === T_ROLE && o.id === sid) return { name: '@everyone' };
        if (o.type === T_CHANNEL && o.id === ALL_CHANNELS) return { name: t('All channels') };
        const hit = names.get(`${o.type}:${o.id}`);
        if (hit) return { name: hit.name, color: hex(hit.color) };
        return { name: o.type === T_ROLE ? t('Deleted role') : o.type === T_USER ? t('Former member') : t('Deleted channel') };
    }, [names, sid]);

    const dirty = !!(saved && draft && isDirty(saved, draft, aid, sid));
    const commands = useMemo(() => view?.commands ?? [], [view]);
    const isApp = selected === aid;
    const own = draft ? (isApp ? draft.app : draft.commands[selected] ?? null) : null;
    const list = own ?? draft?.app ?? [];
    const synced = !isApp && own === null;
    const cmd = commands.find((c) => c.id.toLowerCase() === selected) ?? null;

    const setList = (next: Overwrite[]) => {
        setJustSaved(false);
        setDraft((d) => (d ? (isApp ? { ...d, app: next } : { ...d, commands: { ...d.commands, [selected]: next } }) : d));
    };
    const setSynced = (on: boolean) => {
        setJustSaved(false);
        setDraft((d) => (d ? { ...d, commands: { ...d.commands, [selected]: on ? null : [...d.app] } } : d));
    };

    const save = useCallback(async () => {
        if (!saved || !draft || saving) return;
        const changes = changedTargets(saved, draft, aid, sid);
        if (!changes.length) return;
        if (changes.some(([, l]) => l.length > MAX_ENTRIES)) { setErr(t('At most {n} entries per command.', { n: MAX_ENTRIES })); return; }
        const before = saved;
        setSaving(true); setErr(null);
        setSaved(draft); // optimistic
        const done: string[] = [];
        try {
            for (const [id, l] of changes) {
                await appsApi.putCommandPermissions(token, sid, aid, id, l);
                done.push(id);
            }
            setJustSaved(true);
        } catch (e) {
            // Roll back what did not land; the draft keeps every edit so nothing is lost.
            const rolled: PermsDraft = { app: done.includes(aid) ? draft.app : before.app, commands: { ...before.commands } };
            for (const id of done) if (id !== aid) rolled.commands[id] = draft.commands[id] ?? null;
            setSaved(rolled);
            setErr(permsErrorText(errCode(e), t));
        } finally {
            setSaving(false);
            if (done.length) invalidatePalette(sid);
        }
    }, [saved, draft, saving, aid, sid, token]);

    const tryClose = () => (dirty && !saving ? setConfirmDiscard(true) : onClose());

    // Ctrl/Cmd+S saves while the dialog is open.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [save]);

    const targets = useMemo(() => [{ id: aid, label: t('Bot-wide defaults'), sub: t('Every command without its own rules') },
        ...commands.map((c) => ({ id: c.id.toLowerCase(), label: (c.type ?? 1) === 1 ? `/${c.name}` : c.name, sub: '' }))], [aid, commands]);
    const listRef = useRef<HTMLDivElement>(null);
    const onListKey = (e: React.KeyboardEvent) => {
        const i = targets.findIndex((x) => x.id === selected);
        let n = i;
        if (e.key === 'ArrowDown') n = Math.min(targets.length - 1, i + 1);
        else if (e.key === 'ArrowUp') n = Math.max(0, i - 1);
        else if (e.key === 'Home') n = 0;
        else if (e.key === 'End') n = targets.length - 1;
        else return;
        e.preventDefault();
        setSelected(targets[n].id);
        listRef.current?.querySelector<HTMLElement>(`[data-target="${targets[n].id}"]`)?.focus();
    };

    const summaryLine = (id: string): string => {
        if (!draft) return '';
        const l = id === aid ? draft.app : draft.commands[id];
        if (id !== aid && l == null) return t('Uses defaults');
        const s = summarise(l ?? [], sid);
        const parts: string[] = [];
        if (s.everyone === false) parts.push(t('hidden from @everyone'));
        if (s.roles) parts.push(s.roles === 1 ? t('1 role') : t('{n} roles', { n: s.roles }));
        if (s.members) parts.push(s.members === 1 ? t('1 member') : t('{n} members', { n: s.members }));
        if (s.allOff) parts.push(s.channelsOn === 1 ? t('only in 1 channel') : t('only in {n} channels', { n: s.channelsOn }));
        else if (s.channelsOff) parts.push(s.channelsOff === 1 ? t('off in 1 channel') : t('off in {n} channels', { n: s.channelsOff }));
        if (!parts.length) return id === aid ? t('Everyone, everywhere') : t('Custom, no rules yet');
        return parts.join(' · ');
    };

    const memberRows = list.filter((o) => o.type !== T_CHANNEL);
    const chanRows = list.filter((o) => o.type === T_CHANNEL && o.id !== ALL_CHANNELS);
    const allOn = allChannelsOn(list);
    const readOnly = synced;

    return (
        <ClModal open onClose={tryClose} width={880} label={t('Command permissions for {bot}', { bot: app.name })} cardClassName="dlg-card cperm-card">
            <DialogHeader icon={<SlidersHorizontal size={18} />} title={t('Command permissions')}
                subtitle={t('Choose who can use {bot}\'s commands, and where.', { bot: app.name })} />
            <DialogBody flush className="cperm-body">
                {loadErr ? (
                    <div className="cperm-state" role="alert">
                        <div>{loadErr}</div>
                        <ClButton size="sm" variant="ghost" onClick={() => { setLoadErr(null); setReload((n) => n + 1); }}>{t('Try again')}</ClButton>
                    </div>
                ) : !draft ? (
                    <div className="cperm-state"><Loader2 size={16} className="app-spin" aria-hidden="true" /> {t('Loading command permissions…')}</div>
                ) : (
                    <div className="cperm-grid">
                        <div className="cperm-list" role="listbox" aria-label={t('Commands')} ref={listRef} onKeyDown={onListKey}>
                            {targets.map((x, i) => {
                                const sel = x.id === selected;
                                const custom = x.id !== aid && draft.commands[x.id] != null;
                                return (
                                    <React.Fragment key={x.id}>
                                        {i === 1 && <div className="cperm-list-label">{t('Commands')}</div>}
                                        <button type="button" role="option" aria-selected={sel} tabIndex={sel ? 0 : -1} data-target={x.id}
                                            className={`cperm-item${sel ? ' is-sel' : ''}`} onClick={() => setSelected(x.id)}>
                                            <span className="cperm-item-line">
                                                <span className="cperm-item-name">{x.label}</span>
                                                {custom && <span className="cperm-badge">{t('Custom')}</span>}
                                            </span>
                                            <span className="cperm-item-sub">{summaryLine(x.id)}</span>
                                        </button>
                                    </React.Fragment>
                                );
                            })}
                            {commands.length === 0 && <div className="cperm-list-empty">{t('This bot has no commands here yet. The defaults still apply to any it adds.')}</div>}
                        </div>
                        <div className="cperm-pane">
                            <div className="cperm-pane-head">
                                <div className="cperm-pane-title">{isApp ? t('Bot-wide defaults') : `/${cmd?.name ?? ''}`}</div>
                                <div className="cperm-pane-sub">{isApp
                                    ? t('These rules apply to every command that does not have its own.')
                                    : cmd?.description || t('A command of {bot}.', { bot: app.name })}</div>
                            </div>
                            {!isApp && (
                                <label className="cperm-sync">
                                    <span className="cperm-sync-text">
                                        <span className="cperm-sync-title">{t('Use the bot-wide defaults')}</span>
                                        <span className="cperm-sync-sub">{synced ? t('Turn this off to give this command its own rules.') : t('This command has its own rules. Turn this on to go back to the defaults.')}</span>
                                    </span>
                                    <ClToggle checked={synced} onChange={setSynced} aria-label={t('Use the bot-wide defaults')} />
                                </label>
                            )}
                            {!isApp && cmd?.default_member_permissions != null && (
                                <div className="cperm-note">{cmd.default_member_permissions === '0'
                                    ? t('Out of the box only administrators can use this command. Allow a role or member below to open it up.')
                                    : t('Out of the box this command needs certain permissions. Allowing a role or member below opens it up for them.')}</div>
                            )}
                            <section className={`cperm-section${readOnly ? ' is-ro' : ''}`} aria-label={t('Roles and members')}>
                                <div className="cperm-section-head">
                                    <Users size={14} aria-hidden="true" />
                                    <span className="app-section-label">{t('Roles and members')}</span>
                                </div>
                                <div className="cperm-help">{t('A member\'s own entry wins over their roles. If any of their roles is allowed, they are allowed. @everyone applies when nothing else does.')}</div>
                                {memberRows.length === 0 && <div className="cperm-empty">{t('No rules: everyone who can use bots here can use it.')}</div>}
                                {memberRows.map((o) => {
                                    const n = nameOf(o);
                                    return (
                                        <div className="cperm-row" key={`${o.type}:${o.id}`}>
                                            <span className="cperm-row-icon" aria-hidden="true" style={n.color ? { color: n.color } : undefined}>{o.type === T_USER ? <UserIcon size={14} /> : <Shield size={14} />}</span>
                                            <span className="cperm-row-name" style={n.color ? { color: n.color } : undefined}>{n.name}</span>
                                            <AllowDeny value={o.permission} disabled={readOnly} label={n.name} onChange={(v) => setList(upsert(list, { ...o, permission: v }, sid))} />
                                            {!readOnly && <button type="button" className="app-icon-btn" aria-label={t('Remove {name}', { name: n.name })} onClick={() => setList(removeEntry(list, o.id, o.type))}><X size={14} /></button>}
                                        </div>
                                    );
                                })}
                                {!readOnly && (
                                    <Picker label={t('Add a role or member')} placeholder={t('Search roles and members')}
                                        items={[...dir.roles, ...dir.members]} taken={list} full={list.length >= MAX_ENTRIES}
                                        onPick={(p) => setList(upsert(list, { id: p.id, type: p.type, permission: true }, sid))} />
                                )}
                            </section>
                            <section className={`cperm-section${readOnly ? ' is-ro' : ''}`} aria-label={t('Channels')}>
                                <div className="cperm-section-head">
                                    <Hash size={14} aria-hidden="true" />
                                    <span className="app-section-label">{t('Channels')}</span>
                                </div>
                                <label className="cperm-sync">
                                    <span className="cperm-sync-text">
                                        <span className="cperm-sync-title">{t('All channels')}</span>
                                        <span className="cperm-sync-sub">{allOn ? t('On: works in every channel except the ones below.') : t('Off: works only in the channels below.')}</span>
                                    </span>
                                    <ClToggle checked={allOn} disabled={readOnly} onChange={(v: boolean) => setList(setAllChannels(list, v, sid))} aria-label={t('All channels')} />
                                </label>
                                {chanRows.map((o) => {
                                    const n = nameOf(o);
                                    return (
                                        <div className="cperm-row" key={o.id}>
                                            <span className="cperm-row-icon" aria-hidden="true"><Hash size={14} /></span>
                                            <span className="cperm-row-name">{n.name}</span>
                                            <span className={`cperm-chan-state${o.permission ? ' is-on' : ''}`}>{o.permission ? t('On here') : t('Off here')}</span>
                                            {!readOnly && <button type="button" className="app-icon-btn" aria-label={t('Remove {name}', { name: n.name })} onClick={() => setList(removeEntry(list, o.id, o.type))}><X size={14} /></button>}
                                        </div>
                                    );
                                })}
                                {!readOnly && (
                                    <Picker label={allOn ? t('Turn off in a channel') : t('Turn on in a channel')} placeholder={t('Search channels')}
                                        items={dir.channels} taken={list} full={list.length >= MAX_ENTRIES} channel
                                        onPick={(p) => setList(addChannelException(list, p.id, sid))} />
                                )}
                            </section>
                            <div className="cperm-note cperm-note--quiet">{t('Administrators can always use every command, in every channel.')}</div>
                        </div>
                    </div>
                )}
            </DialogBody>
            {err && <DialogError>{err}</DialogError>}
            <DialogFooter hint={saving ? t('Saving…') : dirty ? t('You have unsaved changes.') : justSaved ? <span className="cperm-saved"><Check size={13} aria-hidden="true" /> {t('Saved')}</span> : t('Ctrl+S saves.')}>
                {dirty && <ClButton variant="ghost" size="sm" disabled={saving} onClick={() => { setDraft(saved); setErr(null); }}>{t('Reset')}</ClButton>}
                <ClButton variant="ghost" size="sm" onClick={tryClose}>{dirty ? t('Cancel') : t('Close')}</ClButton>
                <ClButton size="sm" disabled={!dirty || saving} onClick={() => void save()}>{saving ? t('Saving…') : t('Save changes')}</ClButton>
            </DialogFooter>
            {confirmDiscard && (
                <ClConfirm open title={t('Discard your changes?')} message={t('Your edits to these command permissions are not saved yet.')}
                    confirmLabel={t('Discard')} danger onClose={() => setConfirmDiscard(false)} onConfirm={() => { setConfirmDiscard(false); onClose(); }} />
            )}
        </ClModal>
    );
};

/** Allow / Deny as a two-button radio group (arrow keys move between them). */
const AllowDeny: React.FC<{ value: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }> = ({ value, onChange, disabled, label }) => {
    const onKey = (e: React.KeyboardEvent) => {
        if (disabled) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); onChange(!value); (e.currentTarget.querySelector(`[data-v="${!value}"]`) as HTMLElement | null)?.focus(); }
    };
    return (
        <div className="cperm-ad" role="radiogroup" aria-label={t('{name}: allowed or denied', { name: label })} onKeyDown={onKey}>
            <button type="button" role="radio" aria-checked={value} data-v="true" tabIndex={value ? 0 : -1} disabled={disabled}
                className={`cperm-ad-btn is-allow${value ? ' on' : ''}`} onClick={() => onChange(true)}><Check size={13} aria-hidden="true" /> {t('Allow')}</button>
            <button type="button" role="radio" aria-checked={!value} data-v="false" tabIndex={value ? -1 : 0} disabled={disabled}
                className={`cperm-ad-btn is-deny${!value ? ' on' : ''}`} onClick={() => onChange(false)}><X size={13} aria-hidden="true" /> {t('Deny')}</button>
        </div>
    );
};

/** "Add …" button that opens an inline search with a keyboard-driven list. */
const Picker: React.FC<{
    label: string; placeholder: string; items: PickItem[]; taken: Overwrite[]; full: boolean; channel?: boolean;
    onPick: (p: PickItem) => void;
}> = ({ label, placeholder, items, taken, full, channel, onPick }) => {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const [sel, setSel] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const boxRef = useRef<HTMLDivElement>(null);
    const listId = `cperm-pick-${useId().replace(/:/g, '')}`;
    const shown = useMemo(() => pickCandidates(items, taken, q, 50), [items, taken, q]);
    useEscape(() => setOpen(false), open);
    useEffect(() => {
        if (!open) return;
        inputRef.current?.focus({ preventScroll: true });
        // Bring the whole picker (search + results) into view inside the scrolling pane.
        boxRef.current?.scrollIntoView?.({ block: 'nearest' });
    }, [open]);

    if (!open) {
        return (
            <button type="button" className="cperm-add" disabled={full} onClick={() => { setSel(0); setOpen(true); }} title={full ? t('At most {n} entries per command.', { n: MAX_ENTRIES }) : undefined}>
                <Plus size={14} aria-hidden="true" /> {label}
            </button>
        );
    }
    const choose = (p: PickItem) => { onPick(p); setQ(''); setSel(0); };
    return (
        <div className="cperm-pick" ref={boxRef}>
            <ClSearch ref={inputRef} icon={<Search size={14} aria-hidden="true" />} value={q} onChange={(e: React.ChangeEvent<HTMLInputElement>) => { setQ(e.target.value); setSel(0); }} placeholder={placeholder}
                role="combobox" aria-expanded aria-controls={listId} aria-activedescendant={shown[sel] ? `${listId}-${sel}` : undefined} aria-label={placeholder}
                onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(shown.length - 1, s + 1)); }
                    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
                    else if (e.key === 'Enter') { e.preventDefault(); if (shown[sel]) choose(shown[sel]); }
                }} />
            <div className="cperm-pick-list" role="listbox" id={listId}>
                {shown.length === 0 && <div className="cperm-pick-empty">{q ? t('Nothing matches.') : t('Everything is already listed.')}</div>}
                {shown.map((p, i) => (
                    <button key={`${p.type}:${p.id}`} id={`${listId}-${i}`} type="button" role="option" aria-selected={i === sel} tabIndex={-1}
                        className={`cperm-pick-item${i === sel ? ' is-sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => choose(p)}>
                        <span className="cperm-row-icon" aria-hidden="true" style={hex(p.color) ? { color: hex(p.color)! } : undefined}>
                            {channel ? <Hash size={14} /> : p.type === T_USER ? <UserIcon size={14} /> : <Shield size={14} />}
                        </span>
                        <span className="cperm-row-name">{p.name}</span>
                        {p.hint && <span className="cperm-pick-hint">{p.hint}</span>}
                    </button>
                ))}
            </div>
            <div className="cperm-pick-foot">
                <span>{t('Enter adds · Esc closes')}</span>
                <ClButton size="sm" variant="ghost" onClick={() => setOpen(false)}>{t('Done')}</ClButton>
            </div>
        </div>
    );
};

export default CommandPermissionsDialog;
