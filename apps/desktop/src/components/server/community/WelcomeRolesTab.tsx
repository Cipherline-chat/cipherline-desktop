import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Hand, HelpCircle, ListChecks, Pencil, Plus, Trash2 } from 'lucide-react';
import { ClButton, ClConfirm, ClSegment, ClSelect, ClToggle } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { KitNote, ModuleCard, PageHeader, SettingRow } from '../kit/ModKit';
import { CommitNumber, HelpButton, RowCard, Skeleton } from '../safety/parts';
import { readServerTemplateFresh, saveServerTemplate } from '../../../utils/serverTemplatesIo';
import { RolePicker, StaffRoleWarning, useRolesAndChannels, type ServerRef } from './communityParts';
import { canManageAutomationsClient, grantableRoles } from './automationsModel';
import { OnboardingEditor } from './OnboardingEditor';
import { LandingChannelCard } from './LandingChannelCard';
import { RoleMenuBuilder } from './RoleMenuBuilder';
import { WelcomeWording } from './WelcomeWording';
import { MAX_MENUS, draftFromMenu, type MenuDraft } from './roleMenuModel';
import { onboardingSaveBody, type DraftQuestion } from './onboardingModel';
import { persistWordings, withLoaded, wordingProblems, wordingsDirty, wordingsFrom, type WordingDraft } from './welcomeWordingModel';
import { useUnsavedReport } from '../../../hooks/useUnsavedChangesGuard';
import {
    DEFAULT_VIEW, MOMENT_OPTIONS, STICKY_MAX_DAYS, STICKY_MIN_DAYS, mapSettingsError, menuLine, modeWord, normaliseView, onboardingBody,
    mergeWelcomeDraft, onboardingSummary, savedWords, sectionProblem, stickyBody, stickySummary, welcomeBody, welcomeSavePatch, welcomeSummary,
    type RoleMenuRow, type RoleMenusView, type Section, type SettingsView, type WelcomeSettings,
} from './welcomeModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-welcome.css';
import { t } from '../../../i18n';

export interface WelcomeRolesTabProps {
    server: ServerRef;
    token: string | null;
    userId: string | null;
    myPermissions: bigint;
    /** Opens the Automations page (where the message builder and pinned info cards live). */
    onOpenAutomations?: () => void;
    /** Opens Insights & activity on its Leaderboard & levels view (activity counting, the leaderboard and level roles moved there, 2026-12-06). */
    onOpenLeaderboard?: () => void;
}

const HELP = {
    get title() { return t('How Welcome & roles works'); },
    lines: [
        'Welcome can give new members starting roles and show a card in a channel. The card is drawn by each member\'s own app, so the text never reaches the server.',
        'Keeping roles gives a returning member their roles back if they come back within the window. Never after a ban.',
        'Roles with powerful permissions can never be handed out automatically.',
    ],
};

type Phase = 'loading' | 'ready' | 'error' | 'pending' | 'limited';

export const WelcomeRolesTab: React.FC<WelcomeRolesTabProps> = ({ server, token, myPermissions, onOpenAutomations, onOpenLeaderboard }) => {
    const toast = useToast();
    const serverId = server.server_id;
    const canEdit = canManageAutomationsClient(myPermissions);
    const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
    const { roles, channels, error: lookupError, names, reload: reloadLookup } = useRolesAndChannels(serverId, token, true);
    const pickable = useMemo(() => grantableRoles(roles ?? []), [roles]);
    const textChannels = useMemo(() => (channels ?? []).filter(c => c.kind === 'text'), [channels]);

    const [phase, setPhase] = useState<Phase>(canEdit ? 'loading' : 'limited');
    const [view, setView] = useState<SettingsView>(DEFAULT_VIEW);
    const [saving, setSaving] = useState<Section | null>(null);
    const [err, setErr] = useState<Partial<Record<Section, string>>>({});
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState<WelcomeSettings>(DEFAULT_VIEW.welcome);

    const [wordings, setWordings] = useState<WordingDraft[]>([]);
    const [wordingsLoading, setWordingsLoading] = useState(false);
    const [editingOnboarding, setEditingOnboarding] = useState(false);
    const [menuEdit, setMenuEdit] = useState<{ id: string | null; initial: MenuDraft | null } | null>(null);

    const [menus, setMenus] = useState<RoleMenuRow[] | null>(null);
    const [menusPhase, setMenusPhase] = useState<'loading' | 'ready' | 'error' | 'pending'>('loading');
    const [delMenu, setDelMenu] = useState<RoleMenuRow | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [menuErr, setMenuErr] = useState<string | null>(null);

    const loadSettings = useCallback(async () => {
        if (!token || !canEdit) return;
        setPhase(p => (p === 'ready' ? p : 'loading'));
        try {
            const r = await axios.get<Partial<SettingsView>>(apiUrl`/servers/${serverId}/automation-settings`, { headers });
            if (r.data?.pending_migration) { setPhase('pending'); return; }
            setView(normaliseView(r.data));
            setPhase('ready');
        } catch (e) {
            const k = mapSettingsError(e).kind;
            setPhase(k === 'forbidden' ? 'limited' : k === 'pending' ? 'pending' : 'error');
        }
    }, [token, canEdit, serverId, headers]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { void loadSettings(); }, [loadSettings]);

    const loadMenus = useCallback(async () => {
        if (!token) return;
        try {
            const r = await axios.get<RoleMenusView>(apiUrl`/servers/${serverId}/role-menus`, { headers });
            if (r.data?.pending_migration) { setMenusPhase('pending'); setMenus([]); return; }
            setMenus(Array.isArray(r.data?.menus) ? r.data.menus : []);
            setMenusPhase('ready');
        } catch { setMenusPhase('error'); }
    }, [token, serverId, headers]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { void loadMenus(); }, [loadMenus]);

    // Keep the editor's draft in step with what the server holds, WITHOUT throwing away what the person is still editing: flipping the
    // card's on/off switch with the editor open saves and returns a new `view.welcome`, which used to reset the moment, starting roles and
    // card channel they had picked but not saved yet (server settings audit 2026-12-19). A field they changed keeps their value.
    const savedWelcome = useRef(view.welcome);
    useEffect(() => {
        const prev = savedWelcome.current;
        savedWelcome.current = view.welcome;
        setDraft(d => mergeWelcomeDraft(prev, view.welcome, d));
    }, [view.welcome]);

    // Opening the welcome editor reads and decrypts the stored wording(s) on this device (the server only holds their ids).
    const storedIds = `${view.welcome.template_id ?? ''}|${view.welcome.variant_template_ids.join(',')}`;
    useEffect(() => {
        if (!editing) return undefined;
        let live = true;
        const base = wordingsFrom(view.welcome.template_id, view.welcome.variant_template_ids);
        setWordings(base);
        if (base.length === 0) return undefined;
        setWordingsLoading(true);
        void (async () => {
            const read = await Promise.all(base.map(async w => {
                try { const r = await readServerTemplateFresh(serverId, w.id as string, 'welcome'); return r.kind === 'ok' ? r.text : null; } catch { return null; }
            }));
            if (!live) return;
            setWordings(base.map((w, i) => withLoaded(w, read[i])));
            setWordingsLoading(false);
        })();
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `storedIds` stands for the two id fields
    }, [editing, serverId, storedIds]);

    /** One save: validate with the shared validator, send the whole section, keep what the SERVER answered, say it in words. */
    const save = async (section: Section, body: { value: unknown }): Promise<boolean> => {
        if (saving) return false;
        const problem = sectionProblem(section, body.value);
        if (problem) { setErr(m => ({ ...m, [section]: problem })); return false; }
        setSaving(section); setErr(m => ({ ...m, [section]: undefined }));
        try {
            const r = await axios.put<Partial<Record<Section, unknown>>>(apiUrl`/servers/${serverId}/automation-settings/${section}`, body, { headers });
            setView(v => normaliseView({ ...v, [section]: (r.data as Record<string, unknown> | undefined)?.[section] ?? body.value } as Partial<SettingsView>));
            toast.push({ kind: 'success', message: savedWords(section, r.data, names) });
            return true;
        } catch (e) {
            setErr(m => ({ ...m, [section]: mapSettingsError(e).message }));
            void loadSettings(); // show what the server really holds
            return false;
        } finally { setSaving(null); }
    };

    const removeMenu = async () => {
        const m = delMenu;
        if (!m || deleting) return;
        setDeleting(true); setMenuErr(null);
        try {
            await axios.delete(apiUrl`/servers/${serverId}/role-menus/${m.id}`, { headers });
            toast.push({ kind: 'success', message: t('Deleted the role menu {menuName}.', { menuName: m.menu.name }) });
            setDelMenu(null);
            await loadMenus();
        } catch (e) { setMenuErr(mapSettingsError(e, t('That role menu did not delete.')).message); setDelMenu(null); }
        finally { setDeleting(false); }
    };

    /** Encrypt what changed on this device first, then send the whole section with the template ids. A failed encrypt saves nothing. */
    const saveWelcome = async () => {
        if (saving) return;
        const problems = wordingProblems(wordings);
        if (problems.length) { setErr(m => ({ ...m, welcome: problems[0] })); return; }
        let ids = { template_id: view.welcome.template_id, variant_template_ids: view.welcome.variant_template_ids };
        if (wDirty) {
            setSaving('welcome'); setErr(m => ({ ...m, welcome: undefined }));
            const r = await persistWordings(wordings, text => saveServerTemplate(serverId, 'welcome', text));
            setSaving(null);
            if (!r.ok) { setErr(m => ({ ...m, welcome: r.message })); return; }
            ids = { template_id: r.template_id, variant_template_ids: r.variant_template_ids };
        }
        const ok = await save('welcome', welcomeBody(view.welcome, welcomeSavePatch(view.welcome, draft, ids, wDirty)));
        if (ok) setEditing(false);
    };

    const saveOnboarding = async (enabled: boolean, qs: DraftQuestion[]): Promise<boolean> => save('onboarding', onboardingSaveBody(enabled, qs));

    const w = view.welcome;
    const storedCount = (w.template_id ? 1 : 0) + w.variant_template_ids.length;
    const wDirty = wordingsDirty(wordings, storedCount);
    const dirty = JSON.stringify(draft) !== JSON.stringify(w) || (wDirty && !wordingsLoading);
    useUnsavedReport(editing && dirty, { label: t('Welcome settings') });
    const chOptions = [{ value: '', label: t('No welcome card') }, ...textChannels.map(c => ({ value: c.channel_id, label: `#${c.name}` }))];

    if (menuEdit && canEdit) {
        return (
            <div className="mcm" data-testid="mcm-welcome">
                <RoleMenuBuilder
                    serverId={serverId} token={token} roles={roles ?? []} channels={channels ?? []} menuId={menuEdit.id} initial={menuEdit.initial} atCap={(menus ?? []).length >= MAX_MENUS}
                    onClose={saved => { setMenuEdit(null); if (saved) void loadMenus(); }}
                />
            </div>
        );
    }

    return (
        <div className="mcm" data-testid="mcm-welcome">
            <PageHeader title={t('Welcome & roles')} subtitle={t('What happens when someone joins, and the roles people can pick for themselves.')} actions={<HelpButton title={HELP.title} lines={HELP.lines} />} />

            {phase === 'loading' && <Skeleton rows={4} label={t('Loading welcome settings')} />}
            {phase === 'error' && <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void loadSettings()}>{t('Retry')}</button>}><span role="alert" data-testid="mcm-w-error">{t('Welcome settings did not load.')}</span></KitNote>}
            {phase === 'pending' && <KitNote tone="info"><span data-testid="mcm-w-pending">{t('Welcome and keeping roles aren\'t switched on for this server yet. Nothing here can be saved until the server is updated.')}</span></KitNote>}
            {phase === 'limited' && <KitNote tone="info"><span data-testid="mcm-w-limited">{t('Welcome and keeping roles are set by the people who manage this server. You can see the role menus below.')}</span></KitNote>}
            {phase === 'ready' && lookupError && <KitNote tone="caution" action={<button type="button" className="mk-link is-strong" onClick={() => void reloadLookup()}>{t('Retry')}</button>}>{t('Roles and channels did not load, so names may show as "a deleted role".')}</KitNote>}

            {phase === 'ready' && (
                <>
                    <h3 className="mcm-sec">{t('When someone joins')}</h3>
                    <div className="mcm-cards">
                        <ModuleCard
                            data-testid="mcm-welcome-card" icon={<Hand size={18} />} title={t('Welcome and starting roles')} tone={w.enabled ? 'on' : 'off'}
                            summary={welcomeSummary(w, names)} enabled={w.enabled} disabled={!canEdit || saving !== null}
                            onToggle={v => void save('welcome', welcomeBody(w, { enabled: v }))}
                            onSetUp={canEdit ? () => setEditing(e => !e) : undefined} setUpLabel={editing ? 'Close' : 'Change'}
                        />
                        {(canEdit || view.onboarding.questions.length > 0) && (
                            <ModuleCard
                                data-testid="mcm-onboarding-card" icon={<ListChecks size={18} />} title={t('Onboarding questions')} tone={view.onboarding.enabled ? 'on' : 'off'}
                                summary={onboardingSummary(view.onboarding)} enabled={view.onboarding.enabled && view.onboarding.questions.length > 0}
                                disabled={!canEdit || saving !== null} hideToggle={view.onboarding.questions.length === 0}
                                onToggle={v => void save('onboarding', onboardingBody(view.onboarding, v))}
                                onSetUp={canEdit ? () => setEditingOnboarding(e => !e) : undefined} setUpLabel={editingOnboarding ? 'Close' : view.onboarding.questions.length ? 'Change' : 'Set up'}
                            />
                        )}
                    </div>
                    <LandingChannelCard serverId={serverId} token={token} channels={textChannels} canEdit={canEdit} />
                    {err.onboarding && !editingOnboarding && <p className="mcm-err" role="alert">{err.onboarding}</p>}
                    {editingOnboarding && canEdit && (
                        <RowCard title={t('Onboarding questions')} testId="mcm-onboarding-editor">
                            <OnboardingEditor
                                enabled={view.onboarding.enabled} questions={view.onboarding.questions} roles={roles ?? []} saving={saving === 'onboarding'} error={err.onboarding}
                                onSave={saveOnboarding} onClose={() => setEditingOnboarding(false)}
                            />
                        </RowCard>
                    )}
                    {editing && canEdit && (
                        <RowCard title={t('Welcome settings')} testId="mcm-welcome-editor">
                            <SettingRow label={t('When it happens')} hint={t('The moment the starting roles and the card are given.')}>
                                <ClSegment<WelcomeSettings['on']> options={MOMENT_OPTIONS as unknown as Array<{ value: WelcomeSettings['on']; label: string }>} value={draft.on} onChange={on => setDraft(d => ({ ...d, on }))} />
                            </SettingRow>
                            <SettingRow label={t('Starting roles')} hint={t('Given to everyone at that moment. Up to 10. Powerful roles are never offered.')} wide changed={draft.role_ids.length > 0}>
                                <div style={{ display: 'grid', gap: 8, justifyItems: 'start' }}>
                                    <RolePicker roles={pickable} value={draft.role_ids} onChange={role_ids => setDraft(d => ({ ...d, role_ids }))} label={t('Starting roles')} gives />
                                    <StaffRoleWarning roles={pickable} ids={draft.role_ids} where={t('Every new member gets those powers. Use a moderator role only if you mean to.')} />
                                </div>
                            </SettingRow>
                            <SettingRow label={t('Welcome card channel')} hint={t('A join line for each new member goes here, for everyone to see.')}>
                                <ClSelect<string> ariaLabel={t('Welcome card channel')} value={draft.channel_id ?? ''} options={chOptions} onChange={v => setDraft(d => ({ ...d, channel_id: v || null }))} />
                            </SettingRow>
                            <SettingRow label={t('Welcome message')} hint={t('Sent privately to each new member. Written and encrypted on this device; the server never sees it.')} wide>
                                <WelcomeWording value={wordings} onChange={setWordings} serverName={server.name} loading={wordingsLoading} disabled={saving !== null} />
                            </SettingRow>
                            <div className="mcm-editor-foot">
                                {err.welcome && <span className="mcm-err" role="alert">{err.welcome}</span>}
                                <button type="button" className="mk-link" disabled={!dirty} onClick={() => setDraft(w)}>{t('Reset')}</button>
                                <ClButton size="sm" variant="primary" loading={saving === 'welcome'} disabled={!dirty || saving !== null || wordingsLoading} onClick={() => void saveWelcome()}>{t('Save welcome')}</ClButton>
                            </div>
                        </RowCard>
                    )}
                    {!editing && err.welcome && <p className="mcm-err" role="alert">{err.welcome}</p>}

                    <h3 className="mcm-sec">{t('Keeping roles')}</h3>
                    <RowCard testId="mcm-sticky" hint={stickySummary(view.sticky_roles)}>
                        <SettingRow label={t('Returning members get their roles back')} hint={t('Only for members who left on their own.')} changed={view.sticky_roles.enabled}>
                            <ClToggle checked={view.sticky_roles.enabled} disabled={!canEdit || saving !== null} onChange={v => void save('sticky_roles', stickyBody(view.sticky_roles, { enabled: v }))} aria-label={t('Returning members get their roles back')} />
                        </SettingRow>
                        {view.sticky_roles.enabled && (
                            <>
                                <SettingRow label={t('For how long')} hint={t('{STICKY_MIN_DAYS} to {STICKY_MAX_DAYS} days after they leave.', { STICKY_MIN_DAYS, STICKY_MAX_DAYS })}>
                                    <span className="mcm-inline"><CommitNumber value={view.sticky_roles.window_days} min={STICKY_MIN_DAYS} max={STICKY_MAX_DAYS} label={t('Days to keep roles')} disabled={!canEdit || saving !== null} onCommit={n => void save('sticky_roles', stickyBody(view.sticky_roles, { window_days: n }))} /> {' '}{t('days')}</span>
                                </SettingRow>
                                <SettingRow label={t('Also after a kick')} hint={t('Never after a ban.')}>
                                    <ClToggle checked={view.sticky_roles.restore_after_kick} disabled={!canEdit || saving !== null} onChange={v => void save('sticky_roles', stickyBody(view.sticky_roles, { restore_after_kick: v }))} aria-label={t('Also restore roles after a kick')} />
                                </SettingRow>
                            </>
                        )}
                        {err.sticky_roles && <p className="mcm-err" role="alert">{err.sticky_roles}</p>}
                    </RowCard>
                </>
            )}

            <div className="mcm-sec-row">
                <h3 className="mcm-sec">{t('Role menus')}</h3>
                {canEdit && menusPhase === 'ready' && (
                    <ClButton size="sm" variant="ghost" disabled={(menus ?? []).length >= MAX_MENUS} onClick={() => setMenuEdit({ id: null, initial: null })} data-testid="mcm-menu-new"><Plus size={14} aria-hidden="true" /> {' '}{t('New role menu')}</ClButton>
                )}
            </div>
            {menusPhase === 'ready' && menuErr && <p className="mcm-err" role="alert">{menuErr}</p>}
            {menusPhase === 'error' && <KitNote tone="blocked" action={<button type="button" className="mk-link is-strong" onClick={() => void loadMenus()}>{t('Retry')}</button>}><span role="alert" data-testid="mcm-menus-error">{t('Role menus did not load.')}</span></KitNote>}
            {menusPhase === 'loading' && <Skeleton rows={2} label={t('Loading role menus')} />}
            {menusPhase === 'pending' && <p className="mcm-hint" data-testid="mcm-menus-pending">{t('Role menus aren\'t switched on for this server yet.')}</p>}
            {menusPhase === 'ready' && (menus ?? []).length === 0 && <div className="mcm-state is-slim" data-testid="mcm-menus-empty"><HelpCircle size={18} aria-hidden="true" /><p>{t('No role menus on this server.')}</p>{canEdit && <span>{t('Colour roles, a region or a verify button: members pick, you stay out of it.')}</span>}</div>}
            {menusPhase === 'ready' && (menus ?? []).length > 0 && (
                <ul className="mcm-list" aria-label={t('Role menus')} data-testid="mcm-menus">
                    {(menus ?? []).map(m => (
                        <li key={m.id} className="mcm-row" data-testid="mcm-menu">
                            <div className="mcm-row-main">
                                <div className="mcm-row-top"><strong className="mcm-row-name">{m.menu.name}</strong><span className="mk-tag is-off">{modeWord(m.menu.mode)}</span></div>
                                <div className="mcm-row-sum">{menuLine(m, channels ?? [])}</div>
                            </div>
                            {canEdit && <div className="mcm-row-ctl"><button type="button" className="mk-iconbtn" aria-label={t('Edit the role menu {menuName}', { menuName: m.menu.name })} title={t('Edit')} data-testid="mcm-menu-edit" onClick={() => setMenuEdit({ id: m.id, initial: draftFromMenu(m.menu) })}><Pencil size={16} /></button><button type="button" className="mk-iconbtn" aria-label={t('Delete the role menu {menuName}', { menuName: m.menu.name })} title={t('Delete')} onClick={() => setDelMenu(m)}><Trash2 size={16} /></button></div>}
                        </li>
                    ))}
                </ul>
            )}

            {canEdit && (
                <KitNote tone="info" action={onOpenLeaderboard ? <button type="button" className="mk-link is-strong" onClick={onOpenLeaderboard}>{t('Open Leaderboard & levels')}</button> : undefined}>
                    <span data-testid="mcm-leaderboard-note">{t('Activity counting, the leaderboard and level roles are under Insights & activity, in Leaderboard & levels.')}</span>
                </KitNote>
            )}

            {canEdit && (
                <KitNote tone="info" action={onOpenAutomations ? <button type="button" className="mk-link is-strong" onClick={onOpenAutomations}>{t('Open Automations')}</button> : undefined}>
                    <span data-testid="mcm-infocard-note">{t('Pinned info cards (rules, links, how to get help) are built in Automations, under Messages.')}</span>
                </KitNote>
            )}

            <ClConfirm
                open={delMenu !== null} danger loading={deleting} onClose={() => setDelMenu(null)} onConfirm={() => void removeMenu()}
                title={t('Delete {count}?', { count: delMenu?.menu.name ?? 'this role menu' })} message={t('The menu stops working for everyone. Roles members already picked stay as they are.')} confirmLabel={t('Delete role menu')}
            />
        </div>
    );
};

export default WelcomeRolesTab;
