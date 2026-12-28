/**
 * Server Settings → Apps and bots → Apps (apps-store plan §2.1, package S1; render 03). Its own page since 2026-12-13:
 * apps used to sit on top of the Bots page. For members who may manage apps here; the API enforces MANAGE_APPLICATIONS
 * on every change again, and answers 404 MINIAPPS_NOT_AVAILABLE while the feature is off for this account, in which
 * case the page says so (the modal hides the tab in that case anyway).
 *
 * Installed apps are compact rows: icon, APP tag, who made it (trust badge), its channel, version and storage, a
 * waiting version that asks for more, and **App settings**, which opens the SAME dialog as right-click → App Settings,
 * so there is one place to edit an app (permissions, its settings, storage cap, Clear data, Remove).
 * Below: the apps this server can still add, each through the install consent sheet ("Browse apps" jumps there until
 * Discover gets its Apps tab, package S2). S5 adds "Add from a link" (shown while the owner's switch is on) and the
 * owner's switch card "Apps Cipherline hasn't reviewed" at the bottom (render 03).
 */
import { PlatformPill } from './PlatformPill';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Compass, LayoutGrid, Link2, Loader2, Plus, SlidersHorizontal, Sparkles } from 'lucide-react';
import { ClButton } from '../../components/cl';
import { apiUrl } from '../../utils/apiPath';
import { errText } from './appErrText';
import { formatBytes } from '../../utils/formatBytes';
import { requestOpenDiscover } from '../../utils/openDiscover';
import { LIST_TIMEOUT_MS, loadServerApps, miniappsApi, MiniappsApiError, type CatalogApp, type InstallInfo } from '../api';
import type { AppUpdateRow } from '../api';
import { UpdatedLine, UpdatesSwitchCard } from './autoUpdate';
import { useAppUpdates } from './useAppUpdates';
import { AppTile, MiniAppTag } from './AppIdentity';
import { InstallConsentSheet } from './consent';
import { useMiniappsUsable } from '../usable';
import type { AppSettingsTab } from './AppSettingsDialog';
import { trustTierOf } from './appTrust';
import { AppTrustBadge } from './TrustBadge';
import { AddFromLinkDialog, UnreviewedSwitchCard } from './unreviewed';
import { t } from '../../i18n';
import { EmptyState, SectionHead } from '../../components/apps/SettingsKit';
import './miniapps.css';

// The same dialog as right-clicking the app in the channel list; loaded on first use.
const AppSettingsDialog = React.lazy(() => import('./AppSettingsDialog'));

export { AppTrustBadge };

type ChannelInfo = { name: string; categoryId: string | null };

export const ServerAppsPage: React.FC<{
    serverId: string; serverName?: string; token: string | null;
    ownerUserId?: string | null; currentUserId?: string | null; myPermissions?: bigint;
}> = ({ serverId, serverName = '', token, ownerUserId = null, currentUserId = null, myPermissions = 0n }) => {
    const [state, setState] = useState<'loading' | 'off' | 'ready' | 'error'>('loading');
    const [catalog, setCatalog] = useState<CatalogApp[]>([]);
    const [installs, setInstalls] = useState<InstallInfo[]>([]);
    const [channels, setChannels] = useState<Map<string, ChannelInfo>>(new Map());
    const [settingsFor, setSettingsFor] = useState<{ installId: string; tab: AppSettingsTab } | null>(null);
    const [adding, setAdding] = useState<CatalogApp | null>(null);
    const [addBusy, setAddBusy] = useState(false);
    const [addErr, setAddErr] = useState<string | null>(null);
    const addRef = useRef<HTMLElement>(null);
    // S5: the owner's switch (read from its card) and the "Add from a link" sheet.
    const [allowUnreviewed, setAllowUnreviewed] = useState(false);
    const [linkOpen, setLinkOpen] = useState(false);

    // Gated by the miniapps probe only (never the bot platform): a server with bots off still offers apps.
    const usable = useMiniappsUsable(token);

    const load = useCallback(async () => {
        if (!token || !usable.enabled) return;
        try {
            const [r, ch] = await Promise.all([
                loadServerApps(token, serverId),
                // Channel names for "#Soundboard" and the category the App settings dialog inherits from. Best effort.
                axios.get(apiUrl`/servers/${serverId}/channels`, { headers: { Authorization: `Bearer ${token}` }, timeout: LIST_TIMEOUT_MS })
                    .then(res => (Array.isArray(res.data) ? res.data : []) as Array<{ channel_id?: unknown; name?: unknown; parent_category_id?: unknown }>)
                    .catch(() => []),
            ]);
            const m = new Map<string, ChannelInfo>();
            for (const c of ch) {
                if (typeof c.channel_id !== 'string' || typeof c.name !== 'string') continue;
                m.set(c.channel_id, { name: c.name, categoryId: typeof c.parent_category_id === 'string' ? c.parent_category_id : null });
            }
            setChannels(m);
            setCatalog(r.catalog);
            setInstalls(r.installs);
            setState('ready');
        } catch (e) {
            setState(e instanceof MiniappsApiError && (e.code === 'MINIAPPS_NOT_AVAILABLE' || e.status === 404) ? 'off' : 'error');
        }
    }, [token, serverId, usable.enabled]);
    useEffect(() => { void load(); }, [load]);
    // Automatic updates (§29): also reads the list again when an app updated or another admin changed something.
    const updates = useAppUpdates(usable.enabled ? token : null, serverId, () => { void load(); });

    const available = useMemo(() => catalog.filter(c => !installs.some(i => i.app_id === c.app_id)), [catalog, installs]);
    const stored = useMemo(() => installs.reduce((n, i) => n + (i.stored_bytes || 0), 0), [installs]);

    const install = async () => {
        if (!token || !adding) return;
        setAddBusy(true); setAddErr(null);
        try {
            await miniappsApi.install(token, serverId, { app_id: adding.app_id, capabilities: adding.manifest.capabilities });
            setAdding(null);
            await load();
        } catch (e) { setAddErr(errText(e)); } finally { setAddBusy(false); }
    };

    if (state === 'off' || !usable.enabled) {
        return <div className="app-settings"><div className="app-settings-empty">{t('Apps are not switched on for your account yet.')}</div></div>;
    }
    const canAdd = state === 'ready' && usable.canInstall && available.length > 0;
    const canAddLink = state === 'ready' && usable.canInstall && allowUnreviewed;
    const unreviewedNames = installs.filter(i => trustTierOf(i) === 'unreviewed').map(i => i.manifest.name);
    const open = settingsFor ? installs.find(i => i.install_id === settingsFor.installId) : undefined;
    const openCh = open ? channels.get(open.channel_id) : undefined;

    return (
        <div className="app-settings mapp-page">
            <SectionHead title={t('In this server')} count={state === 'ready' ? installs.length : undefined}
                note={state === 'ready' && installs.length > 0 ? t('{size} stored', { size: formatBytes(stored) }) : undefined}>
                {canAddLink && (
                    <ClButton size="sm" variant="ghost" onClick={() => setLinkOpen(true)}>
                        <Link2 size={14} aria-hidden="true" /> {t('Add from a link')}
                    </ClButton>
                )}
                {/* Discover → Apps, pointed at this server (Settings closes behind it). */}
                {state === 'ready' && (
                    <ClButton size="sm" onClick={() => requestOpenDiscover({ tab: 'apps', serverId })}>
                        <Compass size={14} aria-hidden="true" /> {t('Browse apps')}
                    </ClButton>
                )}
            </SectionHead>

            {state === 'loading' && <div className="app-settings-empty"><Loader2 size={16} className="app-spin" aria-hidden="true" /> {t('Loading apps…')}</div>}
            {state === 'error' && (
                <div className="dlg-error" role="alert" style={{ margin: 0 }}>
                    {t('Apps could not be loaded.')} <ClButton size="sm" variant="ghost" onClick={() => { setState('loading'); void load(); }}>{t('Try again')}</ClButton>
                </div>
            )}
            {state === 'ready' && installs.length === 0 && (
                <EmptyState icon={<LayoutGrid size={20} />} title={t('No apps yet')}>{canAdd ? t('Pick one below.') : undefined}</EmptyState>
            )}
            {state === 'ready' && installs.length > 0 && (
                <ul className="mapp-rows ab-list" aria-label={t('Installed apps')}>
                    {installs.map(i => (
                        <InstalledRow key={i.install_id} inst={i} channelName={channels.get(i.channel_id)?.name ?? null}
                            update={updates.view?.apps.find(a => a.install_id === i.install_id) ?? null} serverAuto={updates.view?.auto_update === true}
                            onOpen={(tab) => setSettingsFor({ installId: i.install_id, tab })} />
                    ))}
                </ul>
            )}

            {canAdd && (
                <section className="mapp-admin-add" ref={addRef} aria-labelledby={`mapp-add-${serverId}`}>
                    <h3 className="ab-head-title" id={`mapp-add-${serverId}`}>{t('Apps you can add')}</h3>
                    <div className="mapp-admin-grid" role="list">
                        {available.map(a => (
                            <div key={a.app_id} className="mapp-admin-avail" role="listitem">
                                <AppTile appId={a.app_id} name={a.manifest.name} size={36} />
                                <div className="mapp-admin-avail-text">
                                    <div className="app-card-title"><span className="app-card-name">{a.manifest.name}</span><AppTrustBadge tier={trustTierOf(a as { trust_tier?: unknown })} /><PlatformPill platforms={a.manifest.platforms} /></div>
                                    <div className="app-card-sub">{a.manifest.description}</div>
                                </div>
                                <ClButton size="sm" variant="ghost" onClick={() => { setAddErr(null); setAdding(a); }} ariaLabel={t('Add {app}', { app: a.manifest.name })}>
                                    <Plus size={14} aria-hidden="true" /> {t('Add')}
                                </ClButton>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {state === 'ready' && <div className="ab-head"><h3 className="ab-head-title">{t('Settings')}</h3></div>}
            {state === 'ready' && <UpdatesSwitchCard updates={updates} />}
            {state === 'ready' && token && (
                <UnreviewedSwitchCard serverId={serverId} token={token} pausedNames={unreviewedNames} onChanged={setAllowUnreviewed} />
            )}

            {settingsFor && token && (
                <React.Suspense fallback={null}>
                    <AppSettingsDialog
                        serverId={serverId} token={token} installId={settingsFor.installId}
                        parentCategoryId={openCh?.categoryId ?? null}
                        ownerUserId={ownerUserId} currentUserId={currentUserId} myPermissions={myPermissions}
                        initialTab={settingsFor.tab}
                        onClose={() => setSettingsFor(null)}
                        onChanged={() => { void load(); }}
                    />
                </React.Suspense>
            )}
            {token && (
                <AddFromLinkDialog open={linkOpen} serverId={serverId} serverName={serverName} token={token}
                    onClose={() => setLinkOpen(false)} onAdded={() => { setLinkOpen(false); void load(); }} />
            )}
            <InstallConsentSheet open={!!adding} manifest={adding?.manifest ?? null} busy={addBusy} error={addErr}
                onCancel={() => setAdding(null)} onInstall={() => void install()} />
        </div>
    );
};


const InstalledRow: React.FC<{
    inst: InstallInfo; channelName: string | null; onOpen: (tab: AppSettingsTab) => void;
    update: AppUpdateRow | null; serverAuto: boolean;
}> = ({ inst, channelName, onOpen, update, serverAuto }) => {
    const m = inst.manifest;
    const tr = inst.trust;
    // Not reviewed: who made it and the pinned key take the place of size (render 03).
    const locked = inst.boost_locked;
    const sub = (tr?.tier === 'unreviewed' ? [
        channelName ? `#${channelName}` : null,
        tr.developer_name ? t('from {dev}', { dev: tr.developer_name }) : null,
        tr.key_fingerprint ? t('key {fp}', { fp: tr.key_fingerprint }) : null,
    ] : [
        // The channel only when it was renamed: "#Event Calendar" under "Event Calendar" says nothing.
        channelName && channelName !== m.name ? `#${channelName}` : null,
        inst.withdrawn ? null : t('Version {v}', { v: inst.version }),
        inst.stored_bytes > 0 ? t('{size} stored', { size: formatBytes(inst.stored_bytes) }) : null,
        update?.mode === 'always' ? t('Always updates') : update?.mode === 'never' ? t('Never updates by itself') : null,
    ]).filter(Boolean).join(' · ');
    const soon = !inst.withdrawn && !!update?.waiting?.covered && (update.mode === 'always' || (update.mode === 'follow' && serverAuto));
    const asksMore = !!inst.pending && (inst.pending.added_capabilities.length > 0 || inst.pending.added_risky_actions.length > 0);
    return (
        <li className="mapp-row" data-disabled={inst.disabled || locked ? true : undefined}>
            <AppTile appId={inst.app_id} name={m.name} size={40} />
            <div className="mapp-row-main">
                <div className="mapp-row-name">
                    <span className="app-card-name">{m.name}</span><MiniAppTag /><AppTrustBadge tier={trustTierOf(inst)} />
                    <PlatformPill platforms={m.platforms} />
                </div>
                <div className="app-card-sub mapp-row-sub">{sub}</div>
                {inst.blocked?.code === 'MINIAPP_UNREVIEWED_OFF' && <div className="app-card-quarantine" role="status">{t('Paused: apps Cipherline hasn\'t reviewed are turned off in this server.')}</div>}
                {inst.blocked?.code === 'MINIAPP_KEY_CHANGED' && <div className="app-card-quarantine" role="status">{t('Switched off: this app is now signed by a different key than when it was added.')}</div>}
                {inst.disabled && <div className="app-card-quarantine" role="status">{t('Cipherline turned this app off. It stays in the list so you can remove it.')}</div>}
                {locked && (
                    <div className="app-card-quarantine" role="status">
                        {locked.remove_at
                            ? t('Needs a boost. It will be removed with its data on {date}.', { date: new Date(locked.remove_at).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) })
                            : t('Needs a boost.')}
                    </div>
                )}
                {inst.withdrawn && !inst.disabled && !inst.pending && <div className="app-card-quarantine" role="status">{t('The maker took this version back. Remove the app, or wait for a new version.')}</div>}
                {inst.pending && (
                    <div className="mapp-row-pending" role="status">
                        <Sparkles size={14} aria-hidden="true" />
                        <span className="mapp-row-pending-text">{inst.withdrawn ? t('The maker took this version back. Version {v} is waiting for your approval.', { v: inst.pending.version })
                            : soon ? t('Version {v} installs by itself shortly.', { v: inst.pending.version })
                            : asksMore ? t('Version {v} asks for more. It stays on version {cur} until you approve.', { v: inst.pending.version, cur: inst.version })
                                : t('Version {v} is ready. It stays on version {cur} until you approve.', { v: inst.pending.version, cur: inst.version })}</span>
                        <ClButton size="sm" variant="ghost" onClick={() => onOpen('overview')}>{t('Review')}</ClButton>
                    </div>
                )}
                {update?.last && update.last.version === inst.version && <UpdatedLine last={update.last} appName={m.name} onReview={() => onOpen('permissions')} />}
            </div>
            <div className="mapp-row-open">
                <ClButton size="sm" variant="ghost" onClick={() => onOpen('overview')} ariaLabel={t('App settings for {app}', { app: m.name })}>
                    <SlidersHorizontal size={14} aria-hidden="true" /> {t('App settings')}
                </ClButton>
            </div>
        </li>
    );
};

export default ServerAppsPage;
