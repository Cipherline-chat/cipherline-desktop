import React, { useMemo, useRef, useState } from 'react';
import { useUnsavedReport } from '../../../hooks/useUnsavedChangesGuard';
import axios from 'axios';
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, Plus, Trash2 } from 'lucide-react';
import { ClButton, ClConfirm, ClInput, ClSelect, ClToggle } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { KitNote, SettingRow } from '../kit/ModKit';
import { RadioCards } from '../safety/parts';
import { RolePicker, StaffRoleWarning } from './communityParts';
import type { ChannelLite, RoleLite } from './automationsModel';
import {
    MAX_OPTIONS, MODE_CARDS, STARTERS, addOption, blankDraft, chooseRole, draftProblems, hasMaxPicks, mapMenuError, menuFromDraft, moveOption, offerableRoles, patchOption, removeOption, rolesLeftFor,
    saveBody, summaryLine, withMode, type MenuDraft,
} from './roleMenuModel';
import { RoleMenuView } from './RoleMenuViews';
import type { RoleMenuMode } from '@cipherline/shared';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-build3b.css';
import { t } from '../../../i18n';

export interface RoleMenuBuilderProps {
    serverId: string;
    token: string | null;
    roles: RoleLite[];
    channels: ChannelLite[];
    /** The menu being edited, or null for a new one. */
    menuId: string | null;
    initial: MenuDraft | null;
    /** True when the server already holds the most menus it may. */
    atCap?: boolean;
    onClose: (saved: boolean) => void;
}

/**
 * Role menu builder (SPEC 5.13): five numbered steps on one page with a sticky preview that is the SAME component members get. Works for a NEW menu
 * (with three starters) and for editing an existing one (the list already carries the full menu). Nothing is saved until Publish; the server checks the
 * roles again (they exist, none is powerful, none is above you) and its answer is shown in words.
 */
export const RoleMenuBuilder: React.FC<RoleMenuBuilderProps> = ({ serverId, token, roles, channels, menuId, initial, atCap, onClose }) => {
    const toast = useToast();
    const [d, setD] = useState<MenuDraft>(initial ?? blankDraft());
    const [started, setStarted] = useState<boolean>(initial !== null || menuId !== null);
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [more, setMore] = useState<boolean>(!!(initial && (initial.required_role_id || initial.blocked_role_ids.length || initial.also_remove_role_ids.length || initial.group_id || initial.expires_at)));
    const [tried, setTried] = useState(false);
    const nameRef = useRef<HTMLInputElement>(null);
    const [leaving, setLeaving] = useState(false);

    const offer = useMemo(() => offerableRoles(roles), [roles]);
    const textChannels = useMemo(() => channels.filter(c => c.kind === 'text'), [channels]);
    const problems = useMemo(() => draftProblems(d, roles), [d, roles]);
    const dirty = useMemo(() => JSON.stringify(d) !== JSON.stringify(initial ?? blankDraft()), [d, initial]);
    const editing = menuId !== null;
    const nameOf = (id: string) => roles.find(r => r.role_id.toLowerCase() === id.toLowerCase())?.name ?? 'a deleted role';
    const roleOptions = (optionId: string) => [{ value: '', label: t('Choose a role') }, ...rolesLeftFor(offer, d, optionId).map(r => ({ value: r.role_id, label: r.name }))];
    const channelOptions = [{ value: '', label: t('Not placed in a channel yet') }, ...textChannels.map(c => ({ value: c.channel_id, label: `#${c.name}` }))];
    const roleSelectOptions = [{ value: '', label: t('Anyone') }, ...roles.filter(r => !r.is_everyone).map(r => ({ value: r.role_id, label: r.name }))];

    const close = () => { if (dirty) setLeaving(true); else onClose(false); };
    useUnsavedReport(dirty, { label: t('This role menu') });

    const publish = async () => {
        if (saving) return;
        setTried(true);
        if (problems.length) return;
        setSaving(true); setErr(null);
        try {
            const headers = { Authorization: `Bearer ${token}` };
            if (editing) await axios.put(apiUrl`/servers/${serverId}/role-menus/${menuId}`, saveBody(d), { headers });
            else await axios.post(apiUrl`/servers/${serverId}/role-menus`, saveBody(d), { headers });
            toast.push({ kind: 'success', message: (editing ? t('Updated {dName}. {d}.', { dName: d.name.trim(), d: summaryLine(d) }) : t('Published {dName}. {d}.', { dName: d.name.trim(), d: summaryLine(d) })) });
            onClose(true);
        } catch (e) { setErr(mapMenuError(e).message); }
        finally { setSaving(false); }
    };

    const previewMenu = { id: 'preview', menu: menuFromDraft(d) };

    if (!started) {
        return (
            <div className="mcb" data-testid="rmb-start">
                <div className="mcb-top">
                    <button type="button" className="mk-link mcb-back" onClick={() => onClose(false)}><ArrowLeft size={14} aria-hidden="true" /> {' '}{t('Back')}</button>
                    <h3 className="mcb-title">{t('New role menu')}</h3>
                </div>
                <p className="mcm-hint">{t('A role menu is a card in a channel where members pick roles for themselves. Start from one of these, or from nothing; you choose the roles next.')}</p>
                <div className="rmb-starters" role="group" aria-label={t('Starters')}>
                    {STARTERS.map(s => (
                        <button key={s.id} type="button" className="rmb-starter" data-testid={`rmb-starter-${s.id}`}
                            onClick={() => { setD(s.draft(textChannels[0]?.channel_id ?? null)); setStarted(true); }}>
                            <span className="rmb-starter-title">{s.title}</span><span className="rmb-starter-blurb">{s.blurb}</span>
                        </button>
                    ))}
                    <button type="button" className="rmb-starter" data-testid="rmb-starter-blank" onClick={() => { setD(blankDraft(textChannels[0]?.channel_id ?? null)); setStarted(true); queueMicrotask(() => nameRef.current?.focus()); }}>
                        <span className="rmb-starter-title">{t('Start from nothing')}</span><span className="rmb-starter-blurb">{t('Name it, pick how many roles each member may take, then add the roles.')}</span>
                    </button>
                </div>
                {atCap && <KitNote tone="caution">{t('This server already has the most role menus it can have. Delete one first.')}</KitNote>}
            </div>
        );
    }

    return (
        <div className="mcb" data-testid="rmb">
            <div className="mcb-top">
                <button type="button" className="mk-link mcb-back" onClick={close}><ArrowLeft size={14} aria-hidden="true" /> {' '}{t('Back')}</button>
                <h3 className="mcb-title">{(editing ? t('Edit {value}', { value: initial?.name || 'role menu' }) : t('New role menu'))}</h3>
            </div>
            <div className="mcb-split">
                <div className="mcb-main">
                    <section className="mcb-step" aria-labelledby="rmb-s1">
                        <div className="mcb-step-head"><span className="mcb-num" aria-hidden="true">1</span><h4 className="mcb-step-title" id="rmb-s1">{t('Name and channel')}</h4></div>
                        <div className="mcb-fields">
                            <div className="mcb-field"><label className="mcb-label" htmlFor="rmb-name">{t('Name')}</label>
                                <ClInput id="rmb-name" ref={nameRef} value={d.name} maxLength={60} placeholder={t('Pick your colour')} error={tried && !d.name.trim()} onChange={e => setD(x => ({ ...x, name: e.target.value }))} data-testid="rmb-name" /></div>
                            <div className="mcb-field"><span className="mcb-label" id="rmb-ch-l">{t('Shown in')}</span>
                                <ClSelect<string> ariaLabel={t('Channel the menu is shown in')} value={d.channel_id ?? ''} options={channelOptions} onChange={v => setD(x => ({ ...x, channel_id: v || null }))} /></div>
                        </div>
                    </section>

                    <section className="mcb-step" aria-labelledby="rmb-s2">
                        <div className="mcb-step-head"><span className="mcb-num" aria-hidden="true">2</span><h4 className="mcb-step-title" id="rmb-s2">{t('How picking works')}</h4></div>
                        <RadioCards<RoleMenuMode> label={t('How picking works')} value={d.mode} onChange={m => setD(x => withMode(x, m))}
                            options={MODE_CARDS.map(c => ({ value: c.mode, title: c.title, body: t('{body} Good for: {example}.', { body: c.body, example: c.example }) }))} columns={2} />
                        {(hasMaxPicks(d.mode) || d.mode === 'timed') && (
                            <div className="mcb-fields">
                                {hasMaxPicks(d.mode) && (
                                    <div className="mcb-field"><label className="mcb-label" htmlFor="rmb-max">{t('Most picks (optional)')}</label>
                                        <ClInput id="rmb-max" inputMode="numeric" value={d.max_picks} placeholder={t('No limit')} onChange={e => setD(x => ({ ...x, max_picks: e.target.value.replace(/\D/g, '').slice(0, 2) }))} /></div>
                                )}
                                {d.mode === 'timed' && (
                                    <div className="mcb-field"><label className="mcb-label" htmlFor="rmb-days">{t('Days each role lasts')}</label>
                                        <ClInput id="rmb-days" inputMode="numeric" value={d.timed_days} placeholder="7" error={tried && !d.timed_days} onChange={e => setD(x => ({ ...x, timed_days: e.target.value.replace(/\D/g, '').slice(0, 3) }))} /></div>
                                )}
                            </div>
                        )}
                    </section>

                    <section className="mcb-step" aria-labelledby="rmb-s3">
                        <div className="mcb-step-head"><span className="mcb-num" aria-hidden="true">3</span><h4 className="mcb-step-title" id="rmb-s3">{t('Roles to offer')}</h4></div>
                        <div className="mcb-opt-head" aria-hidden="true"><span>{t('Emoji')}</span><span>{t('Label')}</span><span>{t('Role')}</span><span>{t('Most members')}</span><span /></div>
                        <ul className="mcb-opts" aria-label={t('Roles in this menu')} data-testid="rmb-options">
                            {d.options.map((o, i) => (
                                <li key={o.id} className="mcb-opt" data-testid="rmb-option">
                                    <ClInput aria-label={t('Emoji for row {value}', { value: i + 1 })} value={o.emoji} maxLength={8} placeholder="🙂" onChange={e => setD(x => patchOption(x, o.id, { emoji: e.target.value }))} />
                                    <ClInput aria-label={t('Label for row {value}', { value: i + 1 })} value={o.label} maxLength={40} placeholder={t('Label')} error={tried && !o.label.trim()} onChange={e => setD(x => patchOption(x, o.id, { label: e.target.value }))} />
                                    <ClSelect<string> ariaLabel={t('Role for row {value}', { value: i + 1 })} value={o.role_id} options={roleOptions(o.id)} onChange={v => setD(x => chooseRole(x, o.id, offer.find(r => r.role_id === v)))} />
                                    <ClInput aria-label={t('Most members for row {value}', { value: i + 1 })} inputMode="numeric" value={o.limit} placeholder={t('No cap')} onChange={e => setD(x => patchOption(x, o.id, { limit: e.target.value.replace(/\D/g, '').slice(0, 7) }))} />
                                    <span className="mcb-opt-ctl">
                                        <button type="button" className="mk-iconbtn" aria-label={t('Move row {value} up', { value: i + 1 })} disabled={i === 0} onClick={() => setD(x => moveOption(x, o.id, -1))}><ArrowUp size={15} /></button>
                                        <button type="button" className="mk-iconbtn" aria-label={t('Move row {value} down', { value: i + 1 })} disabled={i === d.options.length - 1} onClick={() => setD(x => moveOption(x, o.id, 1))}><ArrowDown size={15} /></button>
                                        <button type="button" className="mk-iconbtn" aria-label={t('Remove row {value}', { value: i + 1 })} disabled={d.options.length <= 1} onClick={() => setD(x => removeOption(x, o.id))}><Trash2 size={15} /></button>
                                    </span>
                                </li>
                            ))}
                        </ul>
                        <div className="mcb-actions" style={{ justifyContent: 'space-between' }}>
                            <span className="mcb-mini">{t('{count} of {MAX_OPTIONS}. Roles with powerful permissions are never offered.', { count: d.options.length, MAX_OPTIONS })}</span>
                            <ClButton size="sm" variant="ghost" disabled={d.options.length >= MAX_OPTIONS} onClick={() => setD(x => addOption(x))}><Plus size={14} aria-hidden="true" /> {' '}{t('Add a role')}</ClButton>
                        </div>
                        <StaffRoleWarning roles={offer} ids={d.options.map(o => o.role_id).filter(Boolean)} where={t('Anyone who can use this menu can give themselves those powers. Use a moderator role only if you mean to.')} />
                        {offer.length === 0 && <KitNote tone="caution">{t('No role can be offered yet. Create a role first (powerful roles are never listed).')}</KitNote>}
                    </section>

                    <section className="mcb-step" aria-labelledby="rmb-s4">
                        <div className="mcb-step-head"><span className="mcb-num" aria-hidden="true">4</span><h4 className="mcb-step-title" id="rmb-s4">{t('Who can use it')}</h4></div>
                        <button type="button" className="mk-link mcb-back" aria-expanded={more} onClick={() => setMore(m => !m)}>
                            <ChevronDown size={14} aria-hidden="true" style={{ transform: more ? 'rotate(180deg)' : undefined }} /> {(more ? (d.required_role_id || d.blocked_role_ids.length ? t('Hide who can use it and more (limited)') : t('Hide who can use it and more (everyone)')) : (d.required_role_id || d.blocked_role_ids.length ? t('Show who can use it and more (limited)') : t('Show who can use it and more (everyone)')))}</button>
                        {more && (
                            <div className="mcb-more" data-testid="rmb-more">
                                <SettingRow label={t('Only people with this role')} hint={t('Leave on Anyone for an open menu.')}>
                                    <ClSelect<string> ariaLabel={t('Only people with this role')} value={d.required_role_id ?? ''} options={roleSelectOptions} onChange={v => setD(x => ({ ...x, required_role_id: v || null }))} />
                                </SettingRow>
                                <SettingRow label={t('Not for people with')} hint={t('Anyone with one of these roles cannot use the menu.')}>
                                    <RolePicker roles={roles.filter(r => !r.is_everyone)} value={d.blocked_role_ids} onChange={ids => setD(x => ({ ...x, blocked_role_ids: ids }))} label={t('Not for people with')} max={25} />
                                </SettingRow>
                                <SettingRow label={t('Picking also takes away')} hint={t('Roles removed when someone picks from this menu.')}>
                                    <RolePicker roles={roles.filter(r => !r.is_everyone)} value={d.also_remove_role_ids} onChange={ids => setD(x => ({ ...x, also_remove_role_ids: ids }))} label={t('Picking also takes away')} max={25} />
                                </SettingRow>
                                <SettingRow label={t('Linked menus')} hint={t('Menus with the same link name act as one: a pick in one clears the roles from the others.')}>
                                    <ClInput aria-label={t('Link name')} value={d.group_id} maxLength={40} placeholder={t('e.g. colours')} onChange={e => setD(x => ({ ...x, group_id: e.target.value.replace(/[^A-Za-z0-9_.-]/g, '') }))} />
                                </SettingRow>
                                <SettingRow label={t('Ends on')} hint={t('After this the menu stops working. Leave empty to keep it open.')}>
                                    <input type="date" className="inp" aria-label={t('Menu ends on')} value={d.expires_at.slice(0, 10)} onChange={e => setD(x => ({ ...x, expires_at: e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : '' }))} />
                                </SettingRow>
                                <SettingRow label={t('Paused')} hint={t('A paused menu stays here but nobody can pick from it.')}>
                                    <ClToggle checked={d.paused} onChange={v => setD(x => ({ ...x, paused: v }))} aria-label={t('Pause this menu')} />
                                </SettingRow>
                            </div>
                        )}
                    </section>

                    {tried && problems.length > 0 && <ul className="mcb-problems" role="alert" data-testid="rmb-problems">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
                    <div className="mcb-actions">
                        {err && <span className="mcm-err" role="alert" data-testid="rmb-error">{err}</span>}
                        <ClButton size="sm" variant="ghost" onClick={close}>{t('Cancel')}</ClButton>
                        <ClButton size="sm" variant="primary" loading={saving} disabled={saving || (atCap === true && !editing)} onClick={() => void publish()} data-testid="rmb-publish">{(editing ? t('Save changes') : t('Publish'))}</ClButton>
                    </div>
                </div>

                <aside className="mcb-side" aria-label={t('Preview')}>
                    <span className="mcb-flow-label">{t('What members see')}</span>
                    <RoleMenuView menu={previewMenu} phone testId="rmb-preview" />
                    <p className="mcb-mini">{(d.required_role_id ? t('{d}. Only people with {required_role_id}.', { d: summaryLine(d), required_role_id: nameOf(d.required_role_id) }) : t('{d}. Anyone can use it.', { d: summaryLine(d) }))}</p>
                </aside>
            </div>
            <ClConfirm open={leaving} onClose={() => setLeaving(false)} onConfirm={() => onClose(false)} title={t('Leave without publishing?')} message={t('Your changes to this menu will be lost.')} confirmLabel={t('Leave')} danger />
        </div>
    );
};

export default RoleMenuBuilder;
