/**
 * Bot platform T8: Server Settings → Apps (plan section 8). For members who may manage apps here
 * (canManageApplications); the server enforces every change again.
 *
 *  - Installed apps, each with what it CAN DO (permission switches, only the ones it asked for; adding is capped by
 *    the server at what the manager holds), what it CAN SEE (data-scope switches) and Remove.
 *  - A paused bot shows why: anti-nuke (with Release) or Cipherline staff (no Release; only staff lift it).
 *  - "Command permissions" (item 11): who may use which command and in which channels (CommandPermissionsDialog).
 *  - "Add an app": paste the app's install link (or its ID) → the review (server-checked preview: name, verified,
 *    server count band, permissions in red when dangerous, scopes, the fixed "can never see" lines) → Add.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, BadgeCheck, Bot as BotIcon, ChevronDown, Link2, Loader2, MessageSquare, Plus, ShieldAlert, SlidersHorizontal, Store, Trash2, Server } from 'lucide-react';
import axios from 'axios';
import { Bots, permsFromString, permsToString } from '@cipherline/shared';
// Bots.parseBotStatus / Bots.BotStatus: contract 9.5.f status line.
import { ClButton, ClCheckbox, ClConfirm, ClInput, ClModal, ClToggle } from '../cl';
import { DialogBody, DialogCallout, DialogError, DialogFooter, DialogHeader } from '../dialog/DialogFrame';
import { AppTrustBadge } from '../../miniapps/ui/TrustBadge';
import { apiUrl } from '../../utils/apiPath';
import { appsApi, AppsApiError } from '../../utils/apps/appsApi';
import { safeAppName } from '../../utils/apps/appMessageModel';
import { appsAccess, invalidatePalette } from '../../utils/apps/appsClient';
import { parseInstallLink } from '../../utils/apps/installLink';
import { AppAvatar, AppProfileCard, AppTag, BotStatusLine, HostedNote } from './AppIdentity';
import { CommandPermissionsDialog } from './CommandPermissionsDialog';
import { appIconSource } from './useAppImage';
import { parseAppImage } from '../../utils/apps/appImages';
import { isHostedByCipherline, primeServerBots } from '../../utils/apps/serverBots';
import { BotConsentList } from './BotConsent';
import { BotDirectory } from './BotDirectory';
import { EmptyState, SectionHead } from './SettingsKit';
import { requestOpenDiscover } from '../../utils/openDiscover';
import { useBotStoreVisible } from '../discover/store/useStoreTabs';
import { APP_PERMISSION_ROWS, scopeLabel } from './botPermissionRows';
import { APPS_INSTALLS_CHANGED_EVENT } from './AppsHost';
import { useAuth } from '../../contexts/AuthContext';
import { requestAgePrompt } from '../../utils/ageDeclare';
import { requestOpenAppDm } from '../../utils/apps/appDms';
import { canOfferBotMessage } from '../../utils/apps/botPeople';
import { useAppsUsable, useAppsVersion } from './useApps';
import { formatNumericDate } from '../../utils/messageTimeFormat';
import { t } from '../../i18n';
import './apps.css';

interface InstalledApp {
    application_id: string; bot_user_id: string; name: string; verified: boolean; installed_at: string; quarantined: boolean;
    permissions?: string; requested_permissions?: string; scopes?: string[]; requested_scopes?: string[]; quarantine_reason?: string | null;
    /** The bot's encrypted picture (contract 9.5.e), parsed with parseAppImage before use. */
    icon?: unknown;
    /** 9.5.f: the bot's bio and status line (parsed with Bots.parseBotStatus before use). */
    description?: string;
    cl_status?: unknown;
    /** Sent to every member when Cipherline runs the bot. */
    hosted_by_cipherline?: boolean;
}

/** A server that is restarting must end in "Try again", never in a spinner that stays. */
const PREVIEW_TIMEOUT_MS = 15_000;

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

function errText(e: unknown): string {
    if (e instanceof AppsApiError) {
        if (e.code === 'AGE_ADULT_REQUIRED') return t('Only adults can add bots.');
        if (e.code === 'APP_BANNED') return t('This bot is banned from this server.');
        if (e.code === 'RATE_LIMITED') return t('Slow down a little, then try again.');
        if (e.code === 'NOT_FOUND') return t('No bot found for that link.');
        if (e.code === 'FORBIDDEN') return t('You do not have permission to do that.');
    }
    return t('That did not work. Try again.');
}

export const ServerAppsTab: React.FC<{ serverId: string; token: string | null }> = ({ serverId, token }) => {
    const [apps, setApps] = useState<InstalledApp[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    // The install review: from a link (no preset) or a bot picked in the directory (preset + the bot to go back to).
    const [adding, setAdding] = useState<null | { preset: Record<string, string> | null; fromBot: string | null; bot?: Bots.BotDirectoryDetail }>(null);
    const [browsing, setBrowsing] = useState<null | { botId: string | null }>(null);
    const botStoreTab = useBotStoreVisible(token);
    useAppsVersion();
    // Apps (built-in mini apps) have their own page since 2026-12-13 (ServerAppsPage); this page is bots only.
    const botsOn = useAppsUsable();
    const ageStatus = (useAuth() as { user?: { age_status?: string } | null }).user?.age_status ?? null;
    const canInstall = !!appsAccess()?.install;
    const blocked = canInstall ? null : ageStatus === 'unknown' ? t('Confirm your age in Settings to add bots.') : t('Only adults can add bots.');

    const openStore = () => botStoreTab ? requestOpenDiscover({ tab: 'bots', serverId }) : setBrowsing({ botId: null });

    const load = useCallback(async () => {
        if (!token || !botsOn) return;
        try {
            const list = await appsApi.serverApps(token, serverId);
            setApps(list as InstalledApp[]);
            setError(null);
            primeServerBots(serverId, list); // the member list draws the same fresh status lines / bios
        } catch (e) { setError(errText(e)); setApps((a) => a ?? []); }
    }, [serverId, token, botsOn]);

    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
        const on = (e: Event) => { const sid = (e as CustomEvent<{ server_id: string | null }>).detail?.server_id; if (!sid || sid === serverId) void load(); };
        window.addEventListener(APPS_INSTALLS_CHANGED_EVENT, on);
        return () => window.removeEventListener(APPS_INSTALLS_CHANGED_EVENT, on);
    }, [load, serverId]);

    return (
        <div className="app-settings">
            {botsOn && <>
            <SectionHead title={t('In this server')} count={apps?.length} note={t('Bots can run commands and post here. They never see your messages unless someone sends one to them.')}>
                {/* Anyone here may browse; adding is adults-only (GET /v1/apps/me `install`) and the server refuses it anyway. */}
                {canInstall
                    ? <ClButton size="sm" variant="ghost" onClick={() => setAdding({ preset: null, fromBot: null })}><Link2 size={14} aria-hidden="true" /> {t('Use an install link')}</ClButton>
                    // Never declared an age: the server treats that as under 18 until answered (under-18 flag contract).
                    : ageStatus === 'unknown' && <ClButton size="sm" variant="ghost" onClick={requestAgePrompt}>{t('Confirm your age to add bots')}</ClButton>}
                {/* Discover → Bots pointed at this server when the store tab is open to this account; else the store dialog. */}
                <ClButton size="sm" onClick={openStore}><Store size={14} aria-hidden="true" /> {t('Cipherline Store')}</ClButton>
            </SectionHead>
            {error && <div className="dlg-error" role="alert" style={{ margin: 0 }}>{error}</div>}
            {apps === null ? (
                <div className="app-settings-empty ab-loading"><Loader2 size={16} className="app-spin" aria-hidden="true" /> {t('Loading bots…')}</div>
            ) : apps.length === 0 ? (
                <EmptyState icon={<BotIcon size={20} />} title={t('No bots yet')}>{t('Find one in the Cipherline Store.')}</EmptyState>
            ) : (
                <ul className="ab-list" aria-label={t('Bots in this server')}>
                    {apps.map((a) => <InstalledAppCard key={a.application_id} app={a} serverId={serverId} token={token} onChanged={load} />)}
                </ul>
            )}
            {browsing && token && (
                <BotDirectory
                    token={token}
                    initialBotId={browsing.botId}
                    addBlockedReason={blocked}
                    addedIds={new Set((apps ?? []).map((a) => a.application_id))}
                    onClose={() => setBrowsing(null)}
                    onUseLink={canInstall ? () => { setBrowsing(null); setAdding({ preset: null, fromBot: null }); } : undefined}
                    onAdd={(bot) => {
                        setBrowsing(null);
                        setAdding({ bot, fromBot: bot.application_id, preset: { client_id: bot.application_id, scope: (bot.install.scopes.length ? bot.install.scopes : ['bot', 'applications.commands']).join(' '), permissions: bot.install.permissions, ...(bot.install.cl_scopes.length ? { cl_scopes: bot.install.cl_scopes.join(' ') } : {}) } });
                    }}
                />
            )}
            {adding && token && (
                <AddAppDialog
                    serverId={serverId}
                    token={token}
                    preset={adding.preset}
                    bot={adding.bot}
                    onBack={adding.fromBot ? () => { const b = adding.fromBot; setAdding(null); setBrowsing({ botId: b }); } : undefined}
                    onClose={() => setAdding(null)}
                    onAdded={() => { setAdding(null); invalidatePalette(serverId); void load(); }}
                />
            )}
            </>}
        </div>
    );
};

export const InstalledAppCard: React.FC<{ app: InstalledApp; serverId: string; token: string | null; onChanged: () => void }> = ({ app, serverId, token, onChanged }) => {
    const name = safeAppName(app.name, t('Bot'));
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [cmdPerms, setCmdPerms] = useState(false);
    const [open, setOpen] = useState(false);
    const perms = permsFromString(app.permissions ?? '0');
    const requested = permsFromString(app.requested_permissions ?? '0');
    const manager = app.permissions !== undefined;
    const rows = APP_PERMISSION_ROWS.filter((r) => (requested & r.bit) !== 0n || (perms & r.bit) !== 0n);
    const scopes = app.scopes ?? [];
    const reqScopes = app.requested_scopes ?? [];

    const patch = async (body: { permissions?: string; scopes?: string[] }) => {
        if (!token) return;
        setBusy(true); setErr(null);
        try { await appsApi.updateServerApp(token, serverId, app.application_id, body); onChanged(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
    };

    const paused = app.quarantined;
    const panelId = `bot-manage-${app.application_id}`;
    const added = t('Added {date}', { date: formatNumericDate(new Date(app.installed_at)) });

    return (
        <li className="ab-item" data-testid="bot-row">
            <div className="ab-row">
                <AppAvatar id={app.application_id} name={name} size={40} image={parseAppImage(app.icon)} source={appIconSource(app.application_id)} />
                <div className="ab-row-main">
                    <div className="app-card-title">
                        <span className="app-card-name">{name}</span><AppTag kind="app" verified={app.verified} />
                        {paused && <span className="ab-chip">{t('Paused')}</span>}
                    </div>
                    <BotStatusLine status={Bots.parseBotStatus(app.cl_status)} />
                    {app.description && <div className="ab-row-desc" title={app.description}>{app.description}</div>}
                    <div className="app-card-sub">{added}</div>
                </div>
                {manager && (
                    <div className="ab-row-actions">
                        {canOfferBotMessage() && <ClButton size="sm" variant="ghost" onClick={() => requestOpenAppDm(app.application_id, name)}><MessageSquare size={13} aria-hidden="true" /> {t('Message')}</ClButton>}
                        <ClButton size="sm" variant="ghost" ariaPressed={open} ariaLabel={t('Manage {app}', { app: name })} onClick={() => setOpen((o) => !o)}>
                            {t('Manage')} <ChevronDown size={14} aria-hidden="true" className="ab-manage-ic" data-open={open || undefined} />
                        </ClButton>
                    </div>
                )}
            </div>
            {isHostedByCipherline(app) && <HostedNote />}
            {paused && (
                <div className="app-card-quarantine"><ShieldAlert size={13} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} /><span style={{ flex: 1, minWidth: 0 }}>{app.quarantine_reason === 'staff'
                    ? t('Paused by Cipherline staff. It can do nothing until staff lift the pause.')
                    : t('Paused: it went over a safety limit. It can do nothing until someone releases it.')}</span>
                    {/* A staff pause is lifted only by Cipherline staff (the server refuses it with 403). */}
                    {manager && app.quarantine_reason !== 'staff' && <ClButton size="sm" variant="ghost" disabled={busy} onClick={async () => {
                        if (!token) return; setBusy(true);
                        try {
                            const r = await appsApi.releaseServerApp(token, serverId, app.application_id);
                            if (r?.still_frozen) setErr(t('Released, but its deletes are still paused. Ask the server owner to unfreeze it.'));
                            onChanged();
                        } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
                    }}>{t('Release')}</ClButton>}
                </div>
            )}
            {manager && open && (
                <div className="ab-panel" id={panelId}>
                    {(rows.length > 0 || reqScopes.length > 0) && (
                        <>
                            <div className="app-section-label">{t('Permissions')}</div>
                            <div className="app-perm-grid">
                                {rows.map((r) => {
                                    const on = (perms & r.bit) !== 0n;
                                    const asked = (requested & r.bit) !== 0n;
                                    return (
                                        <label key={String(r.bit)} className="app-perm">
                                            <span className="app-perm-label" style={r.danger ? { color: 'var(--cl-flash-text, var(--cl-flash))' } : undefined}>{r.label()}</span>
                                            <ClToggle checked={on} disabled={busy || (!on && !asked)} onChange={(v: boolean) => void patch({ permissions: permsToString(v ? perms | r.bit : perms & ~r.bit) })} title={r.label()} />
                                        </label>
                                    );
                                })}
                                {reqScopes.map((s) => {
                                    const on = scopes.includes(s);
                                    return (
                                        <label key={s} className="app-perm">
                                            <span className="app-perm-label">{scopeLabel(s)}</span>
                                            <ClToggle checked={on} disabled={busy} onChange={(v: boolean) => void patch({ scopes: v ? [...scopes, s] : scopes.filter((x) => x !== s) })} title={scopeLabel(s)} />
                                        </label>
                                    );
                                })}
                            </div>
                        </>
                    )}
                    <div className="ab-panel-foot">
                        {/* Item 11: who may use which command, and where (Discord's Integrations page). */}
                        <ClButton size="sm" variant="ghost" disabled={busy || !token} onClick={() => setCmdPerms(true)}><SlidersHorizontal size={13} aria-hidden="true" /> {t('Command permissions')}</ClButton>
                        <ClButton size="sm" variant="danger" disabled={busy} onClick={() => setConfirmRemove(true)}><Trash2 size={13} aria-hidden="true" /> {t('Remove')}</ClButton>
                    </div>
                </div>
            )}
            {err && <div className="app-cmdform-err" role="alert">{err}</div>}
            {cmdPerms && token && <CommandPermissionsDialog serverId={serverId} token={token} app={{ application_id: app.application_id, name }} onClose={() => setCmdPerms(false)} />}
            {confirmRemove && (
                <ClConfirm
                    open
                    title={t('Remove {app}?', { app: name })}
                    message={t('It leaves the server, its role is deleted and its commands disappear. Its old messages stay.')}
                    confirmLabel={t('Remove')}
                    danger
                    onClose={() => setConfirmRemove(false)}
                    onConfirm={async () => {
                        setConfirmRemove(false);
                        if (!token) return;
                        setBusy(true);
                        try { await appsApi.removeServerApp(token, serverId, app.application_id); invalidatePalette(serverId); onChanged(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
                    }}
                />
            )}
        </li>
    );
};

interface Preview {
    application: { id: string; name: string; description: string | null; verified: boolean; privacy_policy_url: string | null; terms_of_service_url: string | null; server_count_band: string; icon?: unknown; banner?: unknown; cl_status?: unknown; cl_reviewed?: boolean; hosted_by_cipherline?: boolean };
    scopes: string[]; permissions: string; dangerous_permissions: string; cl_scopes: string[];
    guilds: { id: string; name: string; grantable_permissions: string; installed: boolean }[];
}

/**
 * The install review. Read-only (owner 2026-12-11): it lists what the bot asks for; what is granted is
 * requested & what the installer holds here, plus every requested data scope. `preset` = opened from the
 * directory (skips the link step; Back returns to the directory).
 */
export const AddAppDialog: React.FC<{ serverId: string; token: string; onClose: () => void; onAdded: () => void; preset?: Record<string, string> | null; bot?: Bots.BotDirectoryDetail | null; onBack?: () => void }> = ({ serverId, token, onClose, onAdded, preset, bot, onBack }) => {
    const [link, setLink] = useState('');
    const [preview, setPreview] = useState<Preview | null>(null);
    const [query, setQuery] = useState<Record<string, string> | null>(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    /** Apps-store S5 (decision 7): a bot that is not in the reviewed directory reads "Not reviewed" and needs a tick. */
    const [understood, setUnderstood] = useState(false);
    const guild = preview?.guilds.find((g) => g.id === serverId) ?? null;
    const unreviewed = preview?.application.cl_reviewed === false;
    const grantable = guild ? permsFromString(guild.grantable_permissions) : 0n;
    const requested = preview ? permsFromString(preview.permissions) : 0n;

    const look = async (q0?: Record<string, string> | null) => {
        const q = q0 ?? parseInstallLink(link);
        if (!q) { setErr(t('Paste the bot\'s install link or its ID.')); return; }
        setBusy(true); setErr(null);
        try {
            const r = await axios.get(apiUrl`/oauth2/authorize/preview`, { ...auth(token), params: { ...q, guild_id: serverId }, timeout: PREVIEW_TIMEOUT_MS });
            setPreview(r.data as Preview); setQuery(q);
        } catch (e) {
            const status = (e as { response?: { status?: number } })?.response?.status;
            setErr(status === 404 ? t('No bot found for that link.') : status === 429 ? t('Slow down a little, then try again.') : t('That did not work. Try again.'));
        } finally { setBusy(false); }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for a bot picked in the directory
    useEffect(() => { if (preset) void look(preset); }, []);

    const add = async () => {
        if (!preview || !query) return;
        setBusy(true); setErr(null);
        try {
            await axios.post(apiUrl`/oauth2/authorize`, {
                client_id: preview.application.id, guild_id: serverId, permissions: permsToString(requested & grantable),
                scope: (preview.scopes.length ? preview.scopes : ['bot', 'applications.commands']).join(' '), cl_scopes: preview.cl_scopes,
            }, auth(token));
            onAdded();
        } catch (e) {
            const d = (e as { response?: { status?: number; data?: { code?: unknown } } })?.response;
            if ((d?.data as { code?: unknown; age_status?: unknown } | undefined)?.code === 'AGE_ADULT_REQUIRED' && (d?.data as { age_status?: unknown }).age_status === 'unknown') { onClose(); requestAgePrompt(); return; }
            setErr(errText(new AppsApiError(typeof (d?.data as { cl_code?: unknown } | undefined)?.cl_code === 'string' ? String((d!.data as { cl_code: string }).cl_code) : typeof d?.data?.code === 'string' ? d.data.code : d?.status === 404 ? 'NOT_FOUND' : d?.status === 403 ? 'FORBIDDEN' : 'ERROR', d?.status ?? null)));
        } finally { setBusy(false); }
    };

    // A bot picked in the store is already known, so the sheet is drawn at once; only "Add bot" waits for the server.
    const known = preview?.application.name ?? bot?.name;
    const name = known ? safeAppName(known, t('Bot')) : '';
    const goBack = preview && !preset ? () => setPreview(null) : onBack ?? onClose;
    return (
        <ClModal open onClose={onClose} width={540} label={t('Add a bot')} cardClassName="dlg-card">
            <DialogHeader icon={<Plus size={18} />} title={name ? t('Add {app}', { app: name }) : t('Add a bot')} subtitle={preview || bot ? t('Here is what it asks for in this server.') : preset ? t('Getting the bot ready…') : t('Paste the install link the bot\'s developer gave you.')} />
            <DialogBody className="dlg-body--fields">
                {!preview ? (
                    bot ? (
                        <div className="app-settings" style={{ gap: 12 }}>
                            <BotConsentList botName={name} requested={permsFromString(bot.install.permissions)} scopes={bot.install.cl_scopes} cap={null} />
                        </div>
                    ) : preset ? (
                        <div className="app-settings-empty">{busy ? <><Loader2 size={16} className="app-spin" aria-hidden="true" /> {t('Checking…')}</> : null}</div>
                    ) : (
                        <form onSubmit={(e) => { e.preventDefault(); void look(); }}>
                            <ClInput autoFocus value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://cipherline.chat/oauth2/authorize?client_id=…" aria-label={t('Install link')} />
                        </form>
                    )
                ) : (
                    <div className="app-settings" style={{ gap: 12 }}>
                        <AppProfileCard
                            appId={preview.application.id}
                            name={name}
                            verified={preview.application.verified}
                            icon={parseAppImage(preview.application.icon)}
                            banner={parseAppImage(preview.application.banner)}
                            sub={<>{preview.application.verified ? <><BadgeCheck size={12} aria-hidden="true" /> {t('Verified')} · </> : null}{t('In {band} servers', { band: preview.application.server_count_band })}</>}
                            description={preview.application.description}
                            status={Bots.parseBotStatus(preview.application.cl_status)}
                        />
                        {unreviewed && (
                            <DialogCallout icon={<AlertTriangle size={15} aria-hidden="true" />}>
                                <span className="bot-unrev"><AppTrustBadge tier="unreviewed" /> {t('Cipherline has not reviewed this bot. You are trusting the person who made it, for everyone in your server.')}</span>
                            </DialogCallout>
                        )}
                        {preview.application.hosted_by_cipherline === true && (
                            <DialogCallout icon={<Server size={15} aria-hidden="true" />}>{t('Cipherline hosts this bot. Its keys are on a Cipherline machine, so what is sent to it can be read there.')}</DialogCallout>
                        )}
                        {!guild && <div className="app-card-quarantine">{t('You can not add bots to this server.')}</div>}
                        {guild?.installed && <div className="app-card-sub">{t('Already here: adding again updates what it can do.')}</div>}
                        <BotConsentList botName={name} requested={requested} scopes={preview.cl_scopes} cap={guild ? grantable : null} />
                        {unreviewed && guild && (
                            <ClCheckbox checked={understood} onChange={setUnderstood} label={t('I understand. Nobody at Cipherline checked what this bot does.')} />
                        )}
                    </div>
                )}
            </DialogBody>
            {err && <DialogError>{err}</DialogError>}
            <DialogFooter hint={preview ? t('To give it less, remove permissions later in Server settings, Bots.') : undefined}>
                <ClButton variant="ghost" size="sm" onClick={goBack}>{preview || onBack ? t('Back') : t('Cancel')}</ClButton>
                {preview
                    ? <ClButton size="sm" disabled={busy || !guild || (unreviewed && !understood)} onClick={() => void add()}>{busy ? t('Adding…') : t('Add bot')}</ClButton>
                    : !preset ? <ClButton size="sm" disabled={busy || !link.trim()} onClick={() => void look()}>{busy ? t('Checking…') : t('Next')}</ClButton>
                    : err ? <ClButton size="sm" onClick={() => void look(preset)}>{t('Try again')}</ClButton>
                    : bot && <ClButton size="sm" disabled><Loader2 size={14} className="app-spin" aria-hidden="true" /> {t('Checking…')}</ClButton>}
            </DialogFooter>
        </ClModal>
    );
};

export default ServerAppsTab;
