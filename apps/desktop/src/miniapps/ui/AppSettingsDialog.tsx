/**
 * App settings: right-click an app in the channel list (or "Permissions" on its card in Server Settings → Apps).
 *
 * The owner's idea (2026-12-13): an app has its own settings like a channel does, with Permissions like a regular
 * channel, then tabs for the app's own settings. So:
 *   - Overview: what it is, a waiting version, who can use it at a glance, storage, Clear data.
 *   - Permissions: THE channel override editor (ChannelPermissionEditor) over @everyone / roles / members, with the
 *     app's rows: See the app, Use the app, each action it declares, its chat, Manage the app. Explained the same way
 *     channels explain theirs, and enforced by the API (channel overrides + `PUT /miniapps/installs/:id/access`).
 *   - A tab named after the app (contract §5.5, 2026-12-15), only when it has settings: what the manifest declares,
 *     drawn by the host, then the app's own page (`settings_page`) in the app's normal frame with `surface: "settings"`.
 *     The page saves itself; Save covers Overview, Permissions and the host-drawn fields.
 *
 * Permissions opens on "What people can do in <App>" (Use, Manage, each action, with role and member chips and
 * Change); the channel-style editor stays below it as Advanced, collapsed. Both edit the same draft.
 *
 * Everything is a draft until Save, like the channel dialog. Approve, Clear data and Remove act at once, behind a
 * confirm. The API checks every change again; this dialog only hides what the caller cannot do.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { ChevronRight, Loader2, Save, ShieldCheck, Trash2, X } from 'lucide-react';
import { Miniapps, Permissions, canManageApplications, isAdministrator } from '@cipherline/shared';
import { ClButton, ClConfirm, ClModal, ClSegment, ClSelect, ClToggle } from '../../components/cl';
import { useModalExit } from '../../hooks/useModalExit';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { apiUrl } from '../../utils/apiPath';
import { formatBytes } from '../../utils/formatBytes';
import { HeldUploads } from './HeldUploads';
import { ChannelPermissionEditor } from '../../components/server/channelPerms/ChannelPermissionEditor';
import { usePermissionData } from '../../components/server/channelPerms/usePermissionData';
import { useOverrideEditor } from '../../components/server/channelPerms/useOverrideEditor';
import { computeGuard } from '../../components/server/channelPerms/editorGuard';
import { resolveEffective, roleFromWire, type PermTier } from '../../components/server/channelPerms/effectivePermissions';
import { tierFromDraft } from '../../components/server/channelPerms/accessSummary';
import { draftsEqual, type DraftMap } from '../../components/server/channelPerms/overrideDraft';
import { onInstallChanged } from '../runtime/wsBus';
import { miniappsStore } from '../store';
import { roleColorHex } from '../runtime/accessView';
import { UpdateModeRow, UpdatedLine } from './autoUpdate';
import { useAppUpdates } from './useAppUpdates';
import { AppSettingsFrame } from './AppSettingsFrame';
import { IdentitySettingsRow } from './IdentityNotice';
import { PlatformPill } from './PlatformPill';
import { appRunsOnDesktop, platformChangeWords, platformDiff } from '../platforms';
import { WhoCanDoList, type WhoSubject } from './WhoCanDoList';
import { changeFor, whoCanDo, type WhoInput, type WhoRow } from './whoCanDo';
import { describeFailures, saveOverrideDiff } from '../../components/server/channelPerms/saveOverrides';
import { miniappsApi, MiniappsApiError, releaseUnlessGone, withdrawnManifest, type AppAccessView, type InstallRow, type ReleaseRecord } from '../api';
import { invalidateInstall, loadInstall } from '../runtime/installData';
import { capabilityRows } from './consent';
import { AppTrustBadge } from './TrustBadge';
import { DomainList } from './unreviewed';
import { newDomainsOf } from './unreviewedRules';
import { AppTile, MiniAppTag } from './AppIdentity';
import { SettingRow } from './appSettingRow';
import { errText } from './appErrText';
import {
    APP_USE_BIT, REAL_MASK, appGuard, appPermissionSections, changedAppRows, channelPart, combinedDraft, withAppBase, namedActions,
} from './appPermissions';
import { t } from '../../i18n';
import '../../components/apps/apps.css';
import '../../styles/server-dock.css';
import { HelperSection } from './helper/HelperSection';
import './miniapps.css';

export type AppSettingsTab = 'overview' | 'permissions' | 'settings';

interface Props {
    serverId: string;
    token: string | null;
    installId: string;
    /** The app channel's category, whose overrides the channel inherits (null = none). */
    parentCategoryId: string | null;
    parentCategoryName?: string | null;
    ownerUserId: string | null;
    currentUserId: string | null;
    /** The caller's server-level bits (Remove needs Manage Apps; channel rows need Manage Channels). */
    myPermissions: bigint;
    initialTab?: AppSettingsTab;
    /** `ui.openPermissions { action }`: open that row of "What people can do". */
    initialAction?: string | null;
    onClose: () => void;
    /** After a save, a removal or a cleared app: the caller refreshes what it shows. */
    onChanged?: () => void;
}

type Loaded = { row: InstallRow; release: ReleaseRecord; pending: ReleaseRecord | null; withdrawn: boolean };
type Settings = Record<string, boolean | number | string>;
/** How long the app's page has to say that it draws the declared settings itself, before this dialog draws them. */
const OWN_SETTINGS_WAIT_MS = 2_500;

const CAPS = () => [
    { value: 'none', label: t('No limit (server storage)') },
    { value: '100', label: t('{size} MB', { size: 100 }) },
    { value: '500', label: t('{size} MB', { size: 500 }) },
    { value: '1024', label: t('{size} GB', { size: 1 }) },
];
const capValue = (bytes: number | null) => {
    if (bytes == null) return 'none';
    const mb = String(Math.round(bytes / (1024 * 1024)));
    return CAPS().some(c => c.value === mb) ? mb : 'none';
};

export const AppSettingsDialog: React.FC<Props> = ({
    serverId, token, installId, parentCategoryId, parentCategoryName, ownerUserId, currentUserId, myPermissions,
    initialTab = 'overview', initialAction = null, onClose, onChanged,
}) => {
    const { closing, handleClose } = useModalExit(onClose, 260);
    const unsaved = useUnsavedChangesGuard(t('Your app changes'));
    const [tabState, setTabState] = useState<AppSettingsTab>(initialTab);
    /** The app's own page is opened on the first visit to its tab and kept until the dialog closes. */
    const [visitedApp, setVisitedApp] = useState(initialTab === 'settings');
    const [focusAction, setFocusAction] = useState<string | null>(initialAction);
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const setTab = useCallback((next: AppSettingsTab, action?: string) => {
        setTabState(next);
        if (next === 'settings') setVisitedApp(true);
        if (action !== undefined) setFocusAction(action);
    }, []);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [loadErr, setLoadErr] = useState<string | null>(null);
    /** null while loading; 'none' when the caller may not manage this app (channel rows only then). */
    const [access, setAccess] = useState<AppAccessView | 'none' | null>(null);
    const [saving, setSaving] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<null | 'remove' | 'clear'>(null);
    const [settingsDraft, setSettingsDraft] = useState<Settings>({});
    const [capDraft, setCapDraft] = useState<string>('none');

    const load = useCallback(async () => {
        if (!token) return;
        setLoadErr(null);
        try {
            const { installs } = await miniappsApi.installs(token, serverId);
            const row = installs.find(i => i.install_id === installId);
            if (!row) { setLoadErr(t('This app is gone, or you can no longer see it.')); return; }
            const [release, pending] = await Promise.all([
                releaseUnlessGone(miniappsApi.release(token, row.release_id)),
                row.pending_release_id ? miniappsApi.release(token, row.pending_release_id).catch(() => null) : Promise.resolve(null),
            ]);
            setLoaded({
                row, pending, withdrawn: !release,
                release: release ?? { release_id: row.release_id, app_id: row.app_id, version: '', bundle_hash: '', manifest: withdrawnManifest(row, pending?.manifest) },
            });
            setSettingsDraft({ ...row.settings });
            setCapDraft(capValue(row.storage_cap_bytes));
        } catch (e) { setLoadErr(errText(e)); }
        try { setAccess(await miniappsApi.access(token, installId)); }
        catch {
            // Not this app's manager, an API from before app permissions, or offline: the channel half still works,
            // and the app's own rows are left out rather than guessed.
            setAccess('none');
        }
    }, [token, serverId, installId]);
    useEffect(() => { void load(); }, [load]);
    // Automatic updates (§29): absent for a manager of this app who cannot manage the server's apps.
    const updates = useAppUpdates(token, serverId, () => { if (!saving) void load(); });
    const updateRow = updates.view?.apps.find(a => a.install_id === installId) ?? null;

    const manifest = loaded?.release.manifest ?? null;
    const appName = manifest?.name ?? t('App');
    const actions = useMemo(() => (access && access !== 'none' ? namedActions(access.actions, manifest?.actions ?? []) : manifest?.actions ?? []), [access, manifest]);
    const accessView = access && access !== 'none' ? access : null;

    // ── Permissions: one draft over the channel's overrides and the app's rows ─────────────────────────────────
    const channelId = loaded?.row.channel_id ?? null;
    const data = usePermissionData({
        serverId, token,
        inheritFromCategoryId: parentCategoryId,
        own: channelId ? { scope: 'channel', id: channelId } : null,
        myPermissions,
    });
    const permRoles = useMemo(() => withAppBase(data.roles.map(roleFromWire)), [data.roles]);
    const everyoneRoleId = data.roles.find(r => r.is_everyone)?.role_id ?? null;
    const baseline: DraftMap = useMemo(
        () => (data.ownRows && access ? combinedDraft(data.ownRows, accessView?.overrides ?? [], actions) : {}),
        [data.ownRows, access, accessView, actions],
    );
    const inheritedTiers: PermTier[] = useMemo(() => (parentCategoryId
        ? [{ kind: 'category' as const, label: t('category ‘{name}’', { name: parentCategoryName ?? '' }), overrides: data.inherited }]
        : []), [parentCategoryId, parentCategoryName, data.inherited]);
    const channelGuard = useMemo(() => computeGuard({
        roles: permRoles, members: data.members, ownerUserId, currentUserId,
        myPermissions: data.myPerms ?? 0n, baseline, scope: 'channel', inheritedTiers,
    }), [permRoles, data.members, ownerUserId, currentUserId, data.myPerms, baseline, inheritedTiers]);
    const guard = useMemo(() => appGuard(channelGuard, accessView?.me ?? null, actions), [channelGuard, accessView, actions]);
    const { state: editor, dispatch, reset } = useOverrideEditor(guard);

    const allSections = useMemo(() => appPermissionSections(appName, actions, manifest ? Miniapps.appChatOf(manifest) : null), [appName, actions, manifest]);
    // Without app access only the channel's own rows are shown: the app's rows would be guesses.
    const sections = useMemo(
        () => (accessView ? allSections : allSections.map(s => ({ ...s, permissions: s.permissions.filter(p => (p.bit & ~REAL_MASK) === 0n) })).filter(s => s.permissions.length)),
        [accessView, allSections],
    );

    const permsReady = data.rolesState === 'ready' && data.myPerms !== null && data.ownRows !== null && access !== null;

    // "What people can do in <App>": worked out from the draft, so it follows every edit (here or in Advanced).
    const whoMembers = useMemo(() => data.members.map(m => ({ user_id: m.user_id, name: m.name, role_ids: m.role_ids })), [data.members]);
    const roleColors = useMemo(() => new Map(data.roles.map(r => [r.role_id, roleColorHex(r.color)])), [data.roles]);
    const whoInput: WhoInput = useMemo(() => ({
        appName, actions, roles: permRoles, members: whoMembers, ownerUserId, draft: editor.draft, inheritedTiers,
    }), [appName, actions, permRoles, whoMembers, ownerUserId, editor.draft, inheritedTiers]);
    const whoRows = useMemo(() => (permsReady && accessView ? whoCanDo(whoInput) : null), [permsReady, accessView, whoInput]);
    const pickRoles = useMemo(() => permRoles.filter(r => !isAdministrator(r.permissions)), [permRoles]);
    const changeWho = useCallback((row: WhoRow, subject: WhoSubject, give: boolean) => {
        dispatch(changeFor(whoInput, row, subject, give));
    }, [dispatch, whoInput]);
    const [loadedFor, setLoadedFor] = useState<string | null>(null);
    // The draft holds an app's actions by their place in the manifest: an update that adds one moves the others, so the draft starts over
    // from what is saved (it used to keep the old places, show the wrong people, and offer to save that).
    const loadKey = permsReady ? `${channelId}:${access === 'none' ? 'none' : actions.map(a => a.id).join(',')}` : null;
    if (loadKey && loadedFor !== loadKey) { setLoadedFor(loadKey); reset(baseline); }

    const permsDirty = permsReady && loadedFor !== null && !draftsEqual(baseline, editor.draft);
    const settingsDirty = !!loaded && JSON.stringify(settingsDraft) !== JSON.stringify(loaded.row.settings);
    const capDirty = !!loaded && capDraft !== capValue(loaded.row.storage_cap_bytes);
    const dirty = permsDirty || settingsDirty || capDirty;
    const { setDirty, report } = unsaved;
    useEffect(() => { setDirty(dirty); }, [dirty, setDirty]);
    // The app's own page saves by itself; `ui.unsaved` says when it holds something that waits for its Save button.
    const [pageUnsaved, setPageUnsaved] = useState(false);
    useEffect(() => { report('app-page', pageUnsaved ? { dirty: true } : null); }, [pageUnsaved, report]);
    useEffect(() => { setPageUnsaved(false); }, [installId]);
    /** Who draws the declared settings (§5.4): the app's page once it says so (`ui.ownSettings`), else this dialog. null = not known yet;
     *  a page that says nothing for a moment is an older release, or one that leaves them to Cipherline. */
    const [pageOwns, setPageOwns] = useState<boolean | null>(null);
    useEffect(() => { setPageOwns(null); }, [installId]);
    useEffect(() => {
        if (!visitedApp || !loaded || pageOwns !== null) return;
        const id = setTimeout(() => setPageOwns(false), OWN_SETTINGS_WAIT_MS);
        return () => clearTimeout(id);
    }, [visitedApp, loaded, pageOwns]);
    // The app's own page saved its settings (`settings.set`): show them, unless the member is editing those fields here.
    useEffect(() => onInstallChanged(id => { if (id === installId && !settingsDirty && !capDirty) void load(); }), [installId, settingsDirty, capDirty, load]);

    const canManageApp = !loaded?.row.disabled && (accessView?.me.manage ?? loaded?.row.can_manage ?? false);
    const canRemove = canManageApplications(myPermissions) || (!!currentUserId && currentUserId === ownerUserId);
    // The app's own settings page is part of the app: where the app does not run, only what Cipherline draws is offered.
    const runsHere = appRunsOnDesktop(manifest?.platforms);
    const hasSettings = !!manifest && !loaded?.withdrawn && Miniapps.hasSettingsTab(runsHere ? manifest : { ...manifest, settings_page: undefined });
    const hasFields = (manifest?.settings?.length ?? 0) > 0;
    // An app without settings has no tab of its own: a request for it lands on Overview.
    const tab: AppSettingsTab = loaded && !hasSettings && tabState === 'settings' ? 'overview' : tabState;

    // Overview: "who can use it" in one line, from the draft (so it follows the Permissions tab).
    const openToEveryone = useMemo(() => {
        if (!everyoneRoleId || !permsReady) return null;
        const r = resolveEffective(
            { roles: permRoles, ownerUserId, tiers: [...inheritedTiers, tierFromDraft('channel', t('this app'), editor.draft)] },
            { kind: 'role', roleId: everyoneRoleId },
        );
        return r.has(Permissions.VIEW_CHANNEL) && r.has(APP_USE_BIT);
    }, [everyoneRoleId, permsReady, permRoles, ownerUserId, inheritedTiers, editor.draft]);

    const auth = { headers: { Authorization: `Bearer ${token}` } };
    const save = async (): Promise<boolean> => {
        if (!token || !loaded || saving) return false;
        setSaving(true); setError(null);
        try {
            if (settingsDirty || capDirty) {
                await miniappsApi.update(token, installId, {
                    ...(settingsDirty ? { settings: settingsDraft } : {}),
                    ...(capDirty ? { storage_cap_mb: capDraft === 'none' ? null : Number(capDraft) } : {}),
                });
            }
            if (permsDirty && channelId) {
                // The app's rows first: they never lock the caller out of the channel, and a refused one stops here.
                for (const row of changedAppRows(baseline, editor.draft, actions)) await miniappsApi.setAccess(token, installId, row);
                const r = await saveOverrideDiff({
                    http: { patch: (u, b) => axios.patch(u, b, auth), delete: u => axios.delete(u, auth) },
                    base: apiUrl`/servers/${serverId}/channels/${channelId}/overrides`,
                    baseline: channelPart(baseline), draft: channelPart(editor.draft), everyoneRoleId,
                    resolveMine: channelGuard.resolveMine ? (d => channelGuard.resolveMine!(d) & REAL_MASK) : undefined,
                });
                const failure = describeFailures(r);
                if (failure) { setError(failure); setTab('permissions'); await reloadAll(); return false; }
            }
            invalidateInstall(installId);
            onChanged?.();
            setDirty(false);
            handleClose();
            return true;
        } catch (e) {
            setError(e instanceof MiniappsApiError ? errText(e) : t('That did not save. Try again.'));
            await reloadAll();
            return false;
        } finally { setSaving(false); }
    };
    const reloadAll = async () => { setLoadedFor(null); await Promise.all([load(), data.reloadOwn()]); };

    const act = async (fn: () => Promise<unknown>, after?: () => void) => {
        if (!token) return;
        setBusy(true); setError(null);
        try { await fn(); invalidateInstall(installId); onChanged?.(); after?.(); }
        catch (e) { setError(errText(e)); }
        finally { setBusy(false); setConfirm(null); }
    };

    const requestClose = () => { if (saving) return; unsaved.guard(handleClose); };
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && dirty) { e.preventDefault(); void save(); }
    };

    const body = () => {
        if (loadErr) {
            return (
                <div className="flex-1 flex flex-col items-center justify-center gap-3 py-16">
                    <div className="text-[12.5px] text-cl-flash-text">{loadErr}</div>
                    <ClButton size="sm" variant="ghost" onClick={() => { void load(); }}>{t('Try again')}</ClButton>
                </div>
            );
        }
        if (!loaded || !manifest) {
            return (
                <div className="flex-1 flex items-center justify-center py-16" role="status" aria-label={t('Loading app settings')}>
                    <Loader2 size={18} className="app-spin" aria-hidden="true" />
                </div>
            );
        }
        if (tab === 'permissions') {
            if (data.rolesState === 'error' || data.ownError) {
                return (
                    <div className="flex-1 flex flex-col items-center justify-center gap-3 py-16">
                        <div className="text-[12.5px] text-cl-flash-text">{data.rolesError ?? data.ownError}</div>
                        <ClButton size="sm" variant="ghost" onClick={data.retry}>{t('Retry')}</ClButton>
                    </div>
                );
            }
            if (!permsReady) {
                return (
                    <div className="flex-1 flex items-center justify-center py-16" role="status" aria-label={t('Loading permissions')}>
                        <div className="w-5 h-5 border-2 border-white/20 border-t-cl-lume rounded-full motion-safe:animate-spin" />
                    </div>
                );
            }
            const editorEl = (
                <ChannelPermissionEditor
                    serverId={serverId}
                    kind="text"
                    scope="channel"
                    scopeLabel={appName}
                    roles={data.roles}
                    permRoles={permRoles}
                    members={data.members}
                    ownerUserId={ownerUserId}
                    currentUserId={currentUserId}
                    inheritedTiers={inheritedTiers}
                    inheritedNote={accessView ? null : t('Only people who can manage this app can change who may use it and what they can do in it.')}
                    state={editor}
                    dispatch={dispatch}
                    guard={guard}
                    sectionsOverride={sections}
                    tierLabelOverride={t('this app')}
                />
            );
            return (
                <div className="relative z-[1] flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar px-5 py-4 space-y-3" data-modal-scroll>
                    {accessView && whoRows ? (
                        <div className="mapp-admin-block" style={{ borderTop: 0, paddingTop: 0 }}>
                            <div className="app-section-label">{t('What people can do in {app}', { app: appName })}</div>
                            {editor.notice && (
                                <div className="mapp-who-notice" role="status">
                                    <span>{editor.notice}</span>
                                    <button type="button" className="mapp-who-x" aria-label={t('Dismiss')} onClick={() => dispatch({ type: 'dismissNotice' })}><X size={11} aria-hidden="true" /></button>
                                </div>
                            )}
                            <WhoCanDoList rows={whoRows} roles={pickRoles} everyoneRoleId={everyoneRoleId} members={whoMembers} colors={roleColors}
                                onChange={canManageApp ? changeWho : null} focusAction={focusAction} />
                            <div className="app-card-sub mapp-who-always">{t('The server owner and Administrators can always do everything.')}</div>
                        </div>
                    ) : (
                        <div className="app-card-sub">{t('Only people who can manage this app can change who may use it and what they can do in it.')}</div>
                    )}
                    <div className="mapp-admin-block">
                        <button type="button" className="mapp-advanced-toggle" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen(o => !o)} data-testid="mapp-advanced">
                            <ChevronRight size={14} aria-hidden="true" className={advancedOpen ? 'is-open' : ''} />
                            <span className="app-section-label">{t('Advanced')}</span>
                            <span className="app-card-sub">{t('Every permission for each role and member, like a channel: who sees the app, its chat and more.')}</span>
                        </button>
                        {advancedOpen && <div className="mapp-advanced-editor flex flex-col">{editorEl}</div>}
                    </div>
                </div>
            );
        }
        if (tab === 'settings') return null; // drawn by appTab() below, kept while the dialog is open
        const row = loaded.row;
        const trust = row.trust ?? null;
        const isOwner = !!currentUserId && currentUserId === ownerUserId;
        const pendingDomains = loaded.pending ? newDomainsOf(trust?.approved_domains ?? [], loaded.pending.manifest) : [];
        return (
            <div className="relative z-[1] flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar px-5 py-4 space-y-4" data-modal-scroll>
                <div className="mapp-set-hero">
                    <AppTile appId={row.app_id} name={appName} size={48} />
                    <div className="min-w-0 flex-1">
                        <div className="app-card-title"><span className="app-card-name">{appName}</span><MiniAppTag />
                            <PlatformPill platforms={manifest.platforms} />
                        </div>
                        <div className="app-card-sub">{manifest.description}</div>
                        {row.disabled
                            ? <div className="app-card-quarantine" role="status">{t('This app has been turned off. You can remove it.')}</div>
                            : loaded.withdrawn
                            ? <div className="app-card-quarantine" role="status">{loaded.pending ? t('The maker took this version back. Version {v} is waiting for your approval.', { v: loaded.pending.version }) : t('The maker took this version back. Remove the app, or wait for a new version.')}</div>
                            : <div className="app-card-sub">{t('Version {v}', { v: loaded.release.version })}</div>}
                        {trust?.tier === 'unreviewed' && (
                            <div className="app-card-sub mapp-set-trust">
                                <AppTrustBadge tier="unreviewed" />
                                {trust.developer_name && <span>{t('from {dev}', { dev: trust.developer_name })}</span>}
                                {trust.key_fingerprint && <span>{t('key {fp}', { fp: trust.key_fingerprint })}</span>}
                            </div>
                        )}
                    </div>
                </div>

                {loaded.pending && (
                    <div className="mapp-admin-pending" role="status">
                        <ShieldCheck size={15} aria-hidden="true" />
                        <div className="mapp-admin-pending-text">
                            <div className="mapp-admin-pending-title">{trust?.tier === 'unreviewed' ? t('Version {v} is waiting for your yes', { v: loaded.pending.version }) : t('Version {v} is ready', { v: loaded.pending.version })}</div>
                            {pendingDomains.length > 0 && (
                                <>
                                    <div className="app-card-sub">{t('It reaches new websites. Anything people do in the app can be sent there:')}</div>
                                    <DomainList domains={pendingDomains} />
                                </>
                            )}
                            <ul>
                                {capabilityRows(loaded.pending.manifest.capabilities.filter(c => !manifest.capabilities.includes(c)), appName).map(r => <li key={r.id}>{r.label}</li>)}
                                {!Miniapps.appChatOf(manifest) && Miniapps.appChatOf(loaded.pending.manifest) && <li>{t('Adds a chat of its own to the app.')}</li>}
                                {Miniapps.appChatOf(manifest) && !Miniapps.appChatOf(loaded.pending.manifest) && <li>{t('Takes the app\'s chat away. Its messages are kept and come back if the chat does.')}</li>}
                                {platformDiff(manifest.platforms, loaded.pending.manifest.platforms) && <li>{platformChangeWords(platformDiff(manifest.platforms, loaded.pending.manifest.platforms)!)}</li>}
                                {loaded.pending.manifest.actions.filter(a => a.risky && !manifest.actions.some(x => x.id === a.id && x.risky)).map(a => <li key={a.id} className="is-risky">{a.label}</li>)}
                                {loaded.pending.manifest.actions.filter(a => !a.risky && !manifest.actions.some(x => x.id === a.id)).map(a => (
                                    <li key={a.id}>{a.default === 'everyone' ? t('New permission: {label}. Everyone has it at first.', { label: a.label }) : t('New permission: {label}. Only people who manage the app have it at first.', { label: a.label })}</li>
                                ))}
                            </ul>
                            {!loaded.withdrawn && <div className="app-card-sub">{updateRow?.waiting?.covered && (updateRow.mode === 'always' || (updateRow.mode === 'follow' && updates.view?.auto_update))
                                ? t('It installs by itself shortly. Press Update to have it now.')
                                : t('It stays on version {v} until you approve.', { v: loaded.release.version })}</div>}
                        </div>
                        <ClButton size="sm" disabled={busy || !canManageApp} onClick={() => void act(() => miniappsApi.update(token!, installId, { approve_release_id: loaded.pending!.release_id, ...(pendingDomains.length ? { approve_domains: pendingDomains } : {}) }), () => { const to = loaded.pending!.release_id; void load(); void loadInstall(token!, installId).then(d => { if (d.me.release_id === to) miniappsStore.moveToRelease(installId, to); }).catch(() => { /* the header offers Reload */ }); })}>{t('Update')}</ClButton>
                    </div>
                )}

                {trust?.tier === 'unreviewed' && (
                    <div className="mapp-admin-block">
                        <div className="app-section-label">{t('Not reviewed by Cipherline')}</div>
                        {trust.kind === 'connected' && trust.approved_domains.length > 0 && (
                            <div className="mapp-admin-row">
                                <div className="mapp-admin-row-text">
                                    <div className="mapp-admin-row-label">{t('Websites it reaches')}</div>
                                    <DomainList domains={trust.approved_domains} />
                                </div>
                            </div>
                        )}
                        <div className="mapp-admin-row">
                            <div className="mapp-admin-row-text">
                                <div className="mapp-admin-row-label" id={`mapp-minors-${installId}`}>{t('Members under 18 can open this')}</div>
                                <div className="app-card-sub">
                                    {manifest.age_rating === '18+' ? t('This app is for adults only.')
                                        : isOwner ? t('When off, members under 18 see "Ask a server admin" instead of the app.')
                                        : t('Only the server owner can change this.')}
                                </div>
                            </div>
                            <ClToggle checked={trust.minors_can_open} disabled={busy || !isOwner || manifest.age_rating === '18+'}
                                aria-label={t('Members under 18 can open this')}
                                onChange={v => void act(() => miniappsApi.update(token!, installId, { minors_can_open: v }), () => void load())} />
                        </div>
                    </div>
                )}

                {token && !loaded.withdrawn && manifest.kind === 'connected' && manifest.capabilities.includes('identity') && (
                    <IdentitySettingsRow token={token} installId={installId} release={loaded.release} />
                )}

                {updateRow && (
                    <div className="mapp-admin-block">
                        <div className="app-section-label">{t('Updates')}</div>
                        <UpdateModeRow updates={updates} row={updateRow} appName={appName} />
                        {updateRow.last && updateRow.last.version === loaded.release.version && <UpdatedLine last={updateRow.last} appName={appName} onReview={() => setTab('permissions')} />}
                    </div>
                )}

                <div className="mapp-admin-block">
                    <div className="mapp-admin-row">
                        <div className="mapp-admin-row-text">
                            <div className="app-section-label">{t('Who can do what')}</div>
                            <div className="app-card-sub">
                                {openToEveryone === null ? t('Checking…') : openToEveryone ? t('Everyone on this server can see it.') : t('Only the roles and members you pick can see it.')}
                            </div>
                        </div>
                        <ClButton size="sm" variant="ghost" onClick={() => setTab('permissions')}>{t('Change')}</ClButton>
                    </div>
                    {whoRows && <WhoCanDoList compact rows={whoRows} roles={pickRoles} everyoneRoleId={everyoneRoleId} members={whoMembers} colors={roleColors} onChange={null} />}
                </div>

                {canManageApp && token && !loaded.withdrawn && manifest.capabilities.includes('helper') && (
                    <HelperSection installId={installId} token={token} appName={appName}
                        calls={(manifest as { helper?: { calls: Array<{ name: string; label: string }> } }).helper?.calls ?? []}
                        nameOf={(id) => data.members.find(m => m.user_id === id)?.name} />
                )}

                <div className="mapp-admin-block">
                    <div className="app-section-label">{t('Storage')}</div>
                    <div className="mapp-admin-row">
                        <div className="mapp-admin-row-text">
                            <div className="mapp-admin-row-label">{t('Most it may keep')}</div>
                            <div className="app-card-sub">{t('{size} stored now. Encrypted app data counts toward this server\'s storage.', { size: formatBytes(row.stored_bytes) })}</div>
                        </div>
                        <ClSelect ariaLabel={t('Most {app} may keep', { app: appName })} options={CAPS()} value={capDraft}
                            disabled={!canManageApp || saving} onChange={setCapDraft} />
                    </div>
                    <HeldUploads bytes={row.held_bytes} disabled={busy || !canManageApp}
                        onFree={() => void act(() => miniappsApi.freeUploads(token!, installId), () => void load())} />
                    <div className="mapp-admin-row">
                        <div className="mapp-admin-row-text">
                            <div className="mapp-admin-row-label">{t('Clear data')}</div>
                            <div className="app-card-sub">{t('Deletes everything people made or saved in it, for everyone. The app and its settings stay.')}</div>
                        </div>
                        <ClButton size="sm" variant="ghost" disabled={busy || !canManageApp || row.stored_bytes === 0} onClick={() => setConfirm('clear')}>{t('Clear data')}</ClButton>
                    </div>
                </div>
            </div>
        );
    };

    /** The tab named after the app: the host-drawn fields first, then the app's own page (contract §5.5). */
    const appTab = () => {
        if (!loaded || !manifest || !token) return null;
        const page = manifest.settings_page === true && runsHere;
        const fields = hasFields && (!page || pageOwns === false);
        return (
            <div className={`relative z-[1] flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar px-5 py-4 flex flex-col gap-3${tab === 'settings' ? '' : ' hidden'}`} data-modal-scroll data-testid="mapp-app-tab">
                {fields && (
                    <div className="mapp-admin-block" style={{ borderTop: 0, paddingTop: 0 }}>
                        <div className="app-card-sub" style={{ marginBottom: 6 }}>{t('{app} offers these settings. They apply to everyone on this server.', { app: appName })}</div>
                        {manifest.settings!.map(st => (
                            <SettingRow key={st.id} decl={st} value={settingsDraft[st.id] ?? st.default} disabled={!canManageApp || saving}
                                onChange={(v) => setSettingsDraft(d => ({ ...d, [st.id]: v }))} />
                        ))}
                    </div>
                )}
                {page && (
                    <div className={fields ? 'mapp-admin-block mapp-settings-page' : 'mapp-settings-page'}>
                        {fields && <div className="app-section-label">{t('More from {app}', { app: appName })}</div>}
                        <AppSettingsFrame token={token} serverId={serverId} installId={installId} visible={tab === 'settings'}
                            onUnsaved={setPageUnsaved} onOwnSettings={setPageOwns}
                            onOpenTab={(next, action) => setTab(next === 'settings' ? 'settings' : next === 'permissions' ? 'permissions' : 'overview', action)} />
                    </div>
                )}
            </div>
        );
    };

    const tabs = [
        { value: 'overview' as const, label: t('Overview') },
        { value: 'permissions' as const, label: t('Permissions') },
        // §5.5: the app's own tab carries the app's name (the old "Settings" tab).
        ...(hasSettings ? [{ value: 'settings' as const, label: <span className="mapp-tab-app">{appName}</span> }] : []),
    ];

    return (
        <>
            <ClModal open={!closing} onClose={requestClose} width={860} label={t('{app} settings', { app: appName })} cardClassName="mcard--panel">
                <div className="flex flex-col min-h-0 flex-1" onKeyDown={onKeyDown}>
                    <div className="flex items-center gap-3 px-5 py-3 border-b border-cl-border/40 shrink-0">
                        {loaded ? <AppTile appId={loaded.row.app_id} name={appName} size={32} /> : <div className="w-8 h-8 rounded-xl bg-cl-lume/15 shrink-0" />}
                        <div className="min-w-0 flex-1">
                            <div className="text-[9px] font-mono font-semibold uppercase text-cl-faint truncate m-0" style={{ letterSpacing: '1.3px' }}>{t('App settings')}</div>
                            <h2 className="font-display font-semibold text-[16px] text-cl-text truncate m-0">{appName}</h2>
                        </div>
                        <ClSegment<AppSettingsTab> value={tab} onChange={(v) => setTab(v)} options={tabs} />
                        <ClButton icon onClick={requestClose} variant="ghost" tooltip={t('Close')}><X size={16} /></ClButton>
                    </div>

                    <div className="flex-1 min-h-0 relative flex flex-col overflow-hidden" style={{ background: 'var(--cl-deep)' }} data-modal-body>
                        <div className="dock-caustics" aria-hidden="true">
                            <i className="dock-caustic dock-caustic--m1" />
                            <i className="dock-caustic dock-caustic--m2" />
                        </div>
                        {(tab !== 'settings' || !hasSettings) && <div className="relative z-[1] h-[min(720px,calc(100dvh-190px))] min-h-[160px] shrink-0 flex flex-col">{body()}</div>}
                        {(tab === 'settings' || visitedApp) && hasSettings && (
                            <div className={tab === 'settings' ? 'relative z-[1] h-[min(720px,calc(100dvh-190px))] min-h-[160px] shrink-0 flex flex-col' : 'hidden'}>{appTab()}</div>
                        )}
                    </div>

                    <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-cl-border/40 shrink-0">
                        <div className="flex items-center gap-3 min-w-0">
                            {tab === 'overview' && canRemove && loaded && (
                                <ClButton size="sm" variant="danger" disabled={busy || saving} onClick={() => setConfirm('remove')}>
                                    <Trash2 size={12} /> {' '}{t('Remove app')}</ClButton>
                            )}
                        </div>
                        <div className="flex items-center gap-2 min-w-0">
                            {error && <span className="text-[11.5px] text-cl-flash-text truncate max-w-[340px]" role="alert" title={error}>{error}</span>}
                            {dirty && !error && <span className="text-[11px] text-cl-glow-text">{t('Unsaved changes')}</span>}
                            {/* The app's own page saves by itself: nothing to save or cancel here. */}
                            {tab === 'settings' && !dirty ? <>
                                {pageUnsaved && <span className="text-[11.5px] text-cl-glow-text">{t('Not everything on this page is saved yet')}</span>}
                                <ClButton onClick={requestClose}>{t('Done')}</ClButton>
                            </> : <>
                                <ClButton variant="ghost" onClick={requestClose}>{t('Cancel')}</ClButton>
                                <ClButton onClick={() => { void save(); }} disabled={!dirty || saving} loading={saving} tooltip={t('Save (Ctrl+Enter)')}>
                                    <Save size={14} /> {saving ? t('Saving…') : t('Save')}
                                </ClButton>
                            </>}
                        </div>
                    </div>
                </div>
            </ClModal>

            <ClConfirm
                open={confirm === 'remove'} danger onClose={() => setConfirm(null)} loading={busy}
                title={t('Remove {app}?', { app: appName })}
                message={t('Its channel and everything it keeps go away for everyone, and the encrypted data is deleted from the server now. Installing it again starts empty.')}
                confirmLabel={t('Remove')}
                onConfirm={() => void act(() => miniappsApi.uninstall(token!, installId), () => { setDirty(false); handleClose(); })}
            />
            <ClConfirm
                open={confirm === 'clear'} danger onClose={() => setConfirm(null)} loading={busy}
                title={t('Clear everything {app} keeps?', { app: appName })}
                message={t('Everything people made or saved in it is deleted for everyone on this server. The app and its settings stay. This cannot be undone.')}
                confirmLabel={t('Clear data')}
                onConfirm={() => void act(() => miniappsApi.clearData(token!, installId), () => void load())}
            />
            {unsaved.dialog}
        </>
    );
};

export default AppSettingsDialog;
