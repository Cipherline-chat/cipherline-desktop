/**
 * Webhooks (Discord-style), shown in Channel settings → Webhooks (one channel) and Server settings → Webhooks (every
 * channel, with a "Posts to" column). Electron and Cipherline Next draw the same screen.
 *
 *  - New webhook: name, channel, optional avatar. A Sealed webhook's key pair is made on this device
 *    (utils/webhooks/webhookKeys.ts); the server gets only the public half. Plain (Discord-identical) webhooks are offered
 *    only when the server says they exist (`plain_available`): they stay off until the known-CSAM image-list provider is
 *    chosen (owner rule 2026-12-11).
 *  - Each webhook: avatar, name, which channel it posts to, Copy URL (only on the device that made the URL: the server
 *    keeps a hash of the token), New URL (the old one stops at once), Edit (name, avatar, move to another channel),
 *    Delete.
 *  - Avatars pass the on-device explicit-picture gate profile pictures and role icons use (refused, never "use
 *    anyway"), then the API resizes and re-encrypts them like a role icon.
 *  - Webhooks are adults-only: a member whose age is unknown is asked to confirm it; under 18 sees why the button is
 *    missing. Everything is enforced again by the server; this screen only mirrors it.
 *
 * Posts from a webhook follow the same rules as a member's post (slowmode, lockdown, timeouts, rules, 18+ channels);
 * that is server-side (bot-post-gate.ts), so this screen only says so.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, ImagePlus, KeyRound, Link2, Loader2, Pencil, Plus, RefreshCw, Trash2, Webhook as WebhookIcon, X } from 'lucide-react';
import { ClButton, ClConfirm, ClInput, ClModal, ClSegment, ClSelect, ClToggle } from '../../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader } from '../../dialog/DialogFrame';
import { AppAvatar, AppTag } from '../../apps/AppIdentity';
import { EmptyState, SectionHead } from '../../apps/SettingsKit';
import { WebhookAvatar } from './WebhookAvatar';
import { useAttachments } from '../../../hooks/useAttachments';
import { useEscape } from '../../../hooks/useEscape';
import { useIdentityImageGate } from '../../explicit/useIdentityImageGate';
import { useAuth } from '../../../contexts/AuthContext';
import { AppsApiError } from '../../../utils/apps/appsApi';
import { appsAccess } from '../../../utils/apps/appsClient';
import { requestAgePrompt } from '../../../utils/ageDeclare';
import { copyText } from '../../../utils/clipboard';
import { openExternalLink } from '../../../utils/openExternalLink';
import { webhooksApi, type Webhook, type WebhookSettings } from '../../../utils/webhooks/webhooksApi';
import { fragmentOf, makeSealedKey, savedUrl, saveUrl } from '../../../utils/webhooks/webhookKeys';
import { t } from '../../../i18n';
import '../../apps/apps.css';
import { AVATAR_MIMES, WEBHOOK_DOCS_URL, WEBHOOK_NAME_MAX, webhookAvatarFileError, webhookErrorText, webhookNameError } from './webhookText';
import './webhooks.css';

export interface WebhookChannel { channel_id: string; name: string; kind?: string }

export interface WebhooksPanelProps {
    serverId: string;
    token: string | null;
    /** The server's channels; only text channels can hold a webhook. Left out, the panel loads them itself. */
    channels?: WebhookChannel[];
    /** Channel settings: show and create webhooks for this channel only. */
    channelId?: string;
    /** Server settings with MANAGE_SERVER: show the "Allow plain webhooks" switch (when Plain exists at all). */
    canSwitchPlain?: boolean;
}

// ── avatar ───────────────────────────────────────────────────────────────────

/** Pick a picture, run the on-device check, upload it as this server's webhook avatar, attach it. */
function useAvatarUpload(serverId: string, token: string | null) {
    const { uploadEncryptedFile } = useAttachments(token);
    const allowed = useIdentityImageGate();
    return useCallback(async (hookId: string, file: File): Promise<Webhook | null> => {
        if (!token) return null;
        const pre = webhookAvatarFileError(file);
        if (pre) throw new AppsApiError('INVALID', 400, pre);
        if (!(await allowed(file))) return null; // refused by the explicit-picture gate (it already said why)
        const up = await uploadEncryptedFile(file, '', file.type, undefined, undefined, serverId, 'webhook_avatar');
        return webhooksApi.setAvatar(token, serverId, hookId, { attachment_id: up.attachmentId, key_b64: up.keyB64, nonce_b64: up.nonceB64 });
    }, [allowed, serverId, token, uploadEncryptedFile]);
}

// ── the panel ────────────────────────────────────────────────────────────────

/** A URL just made, shown once (and kept on this device). */
interface Revealed { id: string; url: string; sealedWithoutSeed: boolean }

export const WebhooksPanel: React.FC<WebhooksPanelProps> = ({ serverId, token, channels, channelId, canSwitchPlain }) => {
    const auth = useAuth() as { user?: { user_id?: string; age_status?: string } | null; userId?: string | null };
    const userId = auth.user?.user_id ?? auth.userId ?? null;
    const ageStatus = auth.user?.age_status ?? null;
    const mayManage = appsAccess()?.webhook === true;

    const [hooks, setHooks] = useState<Webhook[] | null>(null);
    const [settings, setSettings] = useState<WebhookSettings | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [revealed, setRevealed] = useState<Revealed | null>(null);
    const [savingSwitch, setSavingSwitch] = useState(false);

    const [loadedChannels, setLoadedChannels] = useState<WebhookChannel[]>([]);
    useEffect(() => {
        if (channels || !token) return;
        let live = true;
        webhooksApi.channels(token, serverId).then((list) => { if (live) setLoadedChannels(list); }).catch(() => { /* the list still shows; "Posts to" says unknown */ });
        return () => { live = false; };
    }, [channels, serverId, token]);
    const textChannels = useMemo(() => (channels ?? loadedChannels).filter((c) => !c.kind || c.kind === 'text'), [channels, loadedChannels]);
    const channelName = useCallback((id: string) => textChannels.find((c) => c.channel_id === id)?.name ?? t('unknown channel'), [textChannels]);

    const load = useCallback(async () => {
        if (!token) return;
        try {
            const list = channelId ? await webhooksApi.listChannel(token, serverId, channelId) : await webhooksApi.listServer(token, serverId);
            setHooks(list);
            setError(null);
        } catch (e) {
            setHooks((h) => h ?? []);
            setError(webhookErrorText(e));
        }
        try { setSettings(await webhooksApi.settings(token, serverId)); } catch { setSettings(null); }
    }, [channelId, serverId, token]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-change: the list loads when the server or channel changes
    useEffect(() => { void load(); }, [load]);

    const replace = (w: Webhook) => setHooks((list) => (list ?? []).map((x) => (x.id === w.id ? { ...x, ...w } : x)).filter((x) => !channelId || x.channel_id === channelId));

    const plainAvailable = settings?.plain_available === true;

    return (
        <div className="app-settings wh-panel" data-testid="webhooks-panel">
            <SectionHead title={channelId ? t('In this channel') : t('In this server')} count={hooks?.length}
                note={<>{channelId
                    ? t('Webhooks let other services post into this channel, like a build server or a feed reader.')
                    : t('Webhooks let other services post into your channels, like a build server or a feed reader.')}
                    {' '}{t('Their posts follow this server\'s rules, slowmode and lockdown, like a member\'s.')}</>}>
                {mayManage && textChannels.length > 0
                    ? <ClButton size="sm" onClick={() => setCreating(true)} className="wh-new-btn"><Plus size={14} aria-hidden="true" /> {t('New webhook')}</ClButton>
                    : ageStatus === 'unknown'
                        ? <ClButton size="sm" variant="ghost" onClick={requestAgePrompt}>{t('Confirm your age to make webhooks')}</ClButton>
                        : null}
            </SectionHead>

            {!mayManage && ageStatus === 'minor' && <div className="wh-note" role="note">{t('Only adults can make or change webhooks.')}</div>}

            {!plainAvailable && (
                <div className="wh-note" role="note" data-testid="webhook-sealed-note">
                    <KeyRound size={14} aria-hidden="true" />
                    <span>
                        {t('Webhooks here are Sealed: the sending service encrypts each post, so Cipherline cannot read it. Use the URL with the Cipherline webhook client, CLI or GitHub Action.')}
                        {' '}<button type="button" className="wh-link" onClick={() => openExternalLink(WEBHOOK_DOCS_URL)}>{t('How to send')}</button>
                    </span>
                </div>
            )}

            {!channelId && plainAvailable && canSwitchPlain && settings && (
                <div className="wh-switch">
                    <div style={{ minWidth: 0 }}>
                        <div className="wh-switch-title">{t('Allow plain webhooks')}</div>
                        <div className="app-card-sub">{t('Plain webhooks take Discord, Slack and GitHub posts as they are. Cipherline\'s servers can read those posts for a moment before encrypting them, and every post says so.')}</div>
                    </div>
                    <ClToggle
                        checked={settings.allow_plain}
                        disabled={savingSwitch}
                        aria-label={t('Allow plain webhooks')}
                        onChange={async (v) => {
                            if (!token) return;
                            setSavingSwitch(true);
                            try { await webhooksApi.putSettings(token, serverId, v); setSettings({ ...settings, allow_plain: v }); }
                            catch (e) { setError(webhookErrorText(e)); }
                            finally { setSavingSwitch(false); }
                        }}
                    />
                </div>
            )}

            {error && <div className="dlg-error" role="alert" style={{ margin: 0 }}>{error}</div>}

            {hooks === null ? (
                <div className="app-settings-empty ab-loading"><Loader2 size={16} className="app-spin" aria-hidden="true" /> {t('Loading webhooks…')}</div>
            ) : hooks.length === 0 ? (
                <EmptyState icon={<WebhookIcon size={20} />} title={channelId ? t('No webhooks in this channel yet.') : t('No webhooks in this server yet.')} />
            ) : (
                <ul className="wh-list ab-list" aria-label={t('Webhooks')}>
                    {hooks.map((h) => (
                        <WebhookRow
                            key={h.id}
                            hook={h}
                            serverId={serverId}
                            token={token}
                            userId={userId}
                            canManage={mayManage}
                            showChannel={!channelId}
                            channels={textChannels}
                            channelName={channelName}
                            revealed={revealed?.id === h.id ? revealed : null}
                            onReveal={setRevealed}
                            onChanged={replace}
                            onDeleted={(id) => { setHooks((l) => (l ?? []).filter((x) => x.id !== id)); saveUrl(userId, id, null); if (revealed?.id === id) setRevealed(null); }}
                            onError={setError}
                        />
                    ))}
                </ul>
            )}

            {creating && token && (
                <CreateWebhookDialog
                    serverId={serverId}
                    token={token}
                    channels={textChannels}
                    defaultChannelId={channelId ?? textChannels[0]?.channel_id ?? ''}
                    lockChannel={!!channelId}
                    plainAvailable={plainAvailable && settings?.allow_plain !== false}
                    onClose={() => setCreating(false)}
                    onCreated={(w, url) => {
                        setCreating(false);
                        saveUrl(userId, w.id, url);
                        setRevealed({ id: w.id, url, sealedWithoutSeed: false });
                        setHooks((l) => [...(l ?? []), w]);
                    }}
                />
            )}
        </div>
    );
};

// ── one webhook ──────────────────────────────────────────────────────────────

const WebhookRow: React.FC<{
    hook: Webhook;
    serverId: string;
    token: string | null;
    userId: string | null;
    canManage: boolean;
    showChannel: boolean;
    channels: WebhookChannel[];
    channelName: (id: string) => string;
    revealed: Revealed | null;
    onReveal: (r: Revealed | null) => void;
    onChanged: (w: Webhook) => void;
    onDeleted: (id: string) => void;
    onError: (msg: string | null) => void;
}> = ({ hook, serverId, token, userId, canManage, showChannel, channels, channelName, revealed, onReveal, onChanged, onDeleted, onError }) => {
    const [editing, setEditing] = useState(false);
    // Escape closes the editor first (it sits above the settings window on the shared stack).
    useEscape(() => setEditing(false), editing);
    const [name, setName] = useState(hook.name);
    const [channel, setChannel] = useState(hook.channel_id);
    const [busy, setBusy] = useState<null | 'save' | 'url' | 'delete' | 'avatar'>(null);
    const [rowError, setRowError] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<null | 'delete' | 'url'>(null);
    const [copied, setCopied] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const uploadAvatar = useAvatarUpload(serverId, token);
    const stored = savedUrl(userId, hook.id);
    const isBot = !!hook.application_id;

    // eslint-disable-next-line react-hooks/set-state-in-effect -- a closed editor follows the saved webhook (another manager may rename it)
    useEffect(() => { if (!editing) { setName(hook.name); setChannel(hook.channel_id); } }, [editing, hook.name, hook.channel_id]);

    const run = async (kind: NonNullable<typeof busy>, f: () => Promise<void>) => {
        setBusy(kind); setRowError(null); onError(null);
        try { await f(); } catch (e) { setRowError(webhookErrorText(e)); } finally { setBusy(null); }
    };

    const copy = async (url: string) => {
        if (await copyText(url)) { setCopied(true); setTimeout(() => setCopied(false), 1600); }
    };

    const nameErr = editing ? webhookNameError(name) : null;
    const dirty = name.trim() !== hook.name || channel !== hook.channel_id;

    const save = () => run('save', async () => {
        if (!token || nameErr) return;
        const body: { name?: string; channel_id?: string } = {};
        if (name.trim() !== hook.name) body.name = name.trim();
        if (channel !== hook.channel_id) body.channel_id = channel;
        if (Object.keys(body).length) onChanged(await webhooksApi.update(token, serverId, hook.id, body));
        setEditing(false);
    });

    const newUrl = () => run('url', async () => {
        if (!token) return;
        const w = await webhooksApi.newUrl(token, serverId, hook.id);
        if (!w.url) return;
        // A Sealed webhook keeps its key, so its seed (held only by the device that made it) still completes the URL.
        const frag = hook.cl_kind === 'sealed' ? fragmentOf(stored) : null;
        const url = frag ? w.url + frag : w.url;
        saveUrl(userId, hook.id, url);
        onReveal({ id: hook.id, url, sealedWithoutSeed: hook.cl_kind === 'sealed' && !frag });
        const { token: _t, url: _u, ...rest } = w;
        void _t; void _u;
        onChanged(rest);
    });

    const pickAvatar = (file: File | undefined) => {
        if (fileRef.current) fileRef.current.value = '';
        if (!file) return;
        void run('avatar', async () => {
            const w = await uploadAvatar(hook.id, file);
            if (w) onChanged(w);
        });
    };

    return (
        <li className={`ab-item wh-row${editing ? ' wh-row--editing' : ''}`} data-testid="webhook-row">
            <div className="ab-row">
                <div className="wh-avatar-slot">
                    <WebhookAvatar hook={hook} serverId={serverId} token={token} size={40} />
                    {busy === 'avatar' && <span className="wh-avatar-busy"><Loader2 size={16} className="app-spin" aria-hidden="true" /></span>}
                </div>
                <div className="ab-row-main">
                    <div className="app-card-title">
                        <span className="app-card-name">{hook.name}</span>
                        <AppTag kind="webhook" />
                        <span className={`wh-kind wh-kind--${hook.cl_kind}`} title={hook.cl_kind === 'sealed' ? t('Encrypted by the sender. Cipherline cannot read its posts.') : t('Cipherline encrypts its posts on arrival, so it can read them for a moment.')}>
                            {hook.cl_kind === 'sealed' ? t('Sealed') : t('Plain')}
                        </span>
                    </div>
                    <div className="app-card-sub wh-row-sub">
                        {showChannel && <span className="wh-posts-to">{t('Posts to')} <span className="wh-channel">#{channelName(hook.channel_id)}</span></span>}
                        {isBot && <span>{t('Made by a bot')}</span>}
                    </div>
                </div>
                {canManage && !editing && (
                    <div className="ab-row-actions">
                        {stored && (
                            <ClButton size="sm" variant="ghost" onClick={() => void copy(stored)} tooltip={t('Copy this webhook\'s URL')}>
                                {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? t('Copied') : t('Copy URL')}
                            </ClButton>
                        )}
                        <ClButton size="sm" variant="ghost" disabled={!!busy} onClick={() => setConfirm('url')} tooltip={t('Make a new URL. The old one stops working.')}>
                            <RefreshCw size={13} aria-hidden="true" /> {t('New URL')}
                        </ClButton>
                        <ClButton size="sm" variant="ghost" icon disabled={!!busy} onClick={() => setEditing(true)} ariaLabel={t('Edit {name}', { name: hook.name })} tooltip={t('Edit')}>
                            <Pencil size={14} aria-hidden="true" />
                        </ClButton>
                        <ClButton size="sm" variant="ghost" icon disabled={!!busy} onClick={() => setConfirm('delete')} ariaLabel={t('Delete {name}', { name: hook.name })} tooltip={t('Delete webhook')}>
                            <Trash2 size={14} aria-hidden="true" color="var(--cl-flash-text, var(--cl-flash))" />
                        </ClButton>
                    </div>
                )}
            </div>

            {revealed && (
                <div className="wh-reveal" role="status">
                    <div className="wh-reveal-title"><Link2 size={14} aria-hidden="true" /> {t('Webhook URL')}</div>
                    <div className="wh-reveal-row">
                        <input className="wh-url" readOnly value={revealed.url} aria-label={t('Webhook URL')} onFocus={(e) => e.currentTarget.select()} />
                        <ClButton size="sm" onClick={() => void copy(revealed.url)}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? t('Copied') : t('Copy')}</ClButton>
                        <button type="button" className="wh-icon-btn" onClick={() => onReveal(null)} aria-label={t('Hide the URL')}><X size={14} /></button>
                    </div>
                    <div className="app-card-sub">
                        {revealed.sealedWithoutSeed
                            ? t('This device does not hold this webhook\'s secret key, so this URL cannot sign posts. Make the new URL on the device that made the webhook, or delete it and make a new one.')
                            : t('Treat it like a password: anyone with it can post here. This device remembers it; on other devices use New URL.')}
                    </div>
                </div>
            )}

            {editing && (
                <div className="wh-edit">
                    <div className="wh-edit-grid">
                        <label className="wh-field">
                            <span className="app-section-label">{t('Name')}</span>
                            <ClInput value={name} maxLength={WEBHOOK_NAME_MAX + 20} onChange={(e) => setName(e.target.value)} error={!!nameErr} aria-label={t('Name')}
                                onKeyDown={(e) => { if (e.key === 'Enter' && dirty && !nameErr) void save(); }} />
                            {nameErr && <span className="wh-field-error">{nameErr}</span>}
                        </label>
                        <div className="wh-field">
                            <span className="app-section-label">{t('Channel')}</span>
                            <ClSelect
                                value={channel}
                                onChange={setChannel}
                                aria-label={t('Channel')}
                                options={channels.map((c) => ({ value: c.channel_id, label: `#${c.name}` }))}
                            />
                        </div>
                        <div className="wh-field">
                            <span className="app-section-label">{t('Avatar')}</span>
                            <div className="wh-avatar-edit">
                                <WebhookAvatar hook={hook} serverId={serverId} token={token} size={32} />
                                <ClButton size="sm" variant="ghost" disabled={!!busy} onClick={() => fileRef.current?.click()}><ImagePlus size={13} /> {hook.avatar ? t('Change') : t('Upload')}</ClButton>
                                {hook.avatar && (
                                    <ClButton size="sm" variant="ghost" disabled={!!busy} onClick={() => void run('avatar', async () => { if (token) onChanged(await webhooksApi.clearAvatar(token, serverId, hook.id)); })}>{t('Remove')}</ClButton>
                                )}
                            </div>
                        </div>
                    </div>
                    <div className="wh-edit-foot">
                        <ClButton size="sm" variant="ghost" onClick={() => setEditing(false)}>{t('Cancel')}</ClButton>
                        <ClButton size="sm" disabled={!dirty || !!nameErr || !!busy} loading={busy === 'save'} onClick={() => void save()}>{t('Save')}</ClButton>
                    </div>
                </div>
            )}
            <input ref={fileRef} type="file" accept={AVATAR_MIMES.join(',')} hidden onChange={(e) => pickAvatar(e.target.files?.[0])} />
            {rowError && <div className="dlg-error" role="alert" style={{ margin: 0 }}>{rowError}</div>}

            <ClConfirm
                open={confirm === 'delete'}
                onClose={() => setConfirm(null)}
                danger
                title={t('Delete {name}?', { name: hook.name })}
                message={t('Its URL stops working right away. Posts it already made stay in the channel.')}
                confirmLabel={t('Delete webhook')}
                loading={busy === 'delete'}
                onConfirm={() => void run('delete', async () => {
                    if (!token) return;
                    await webhooksApi.remove(token, serverId, hook.id);
                    setConfirm(null);
                    onDeleted(hook.id);
                })}
            />
            <ClConfirm
                open={confirm === 'url'}
                onClose={() => setConfirm(null)}
                title={t('Make a new URL for {name}?', { name: hook.name })}
                message={t('The current URL stops working right away. Anything using it needs the new one.')}
                confirmLabel={t('Make new URL')}
                loading={busy === 'url'}
                onConfirm={() => { setConfirm(null); void newUrl(); }}
            />
        </li>
    );
};

// ── create ───────────────────────────────────────────────────────────────────

const CreateWebhookDialog: React.FC<{
    serverId: string;
    token: string;
    channels: WebhookChannel[];
    defaultChannelId: string;
    lockChannel: boolean;
    plainAvailable: boolean;
    onClose: () => void;
    onCreated: (w: Webhook, url: string) => void;
}> = ({ serverId, token, channels, defaultChannelId, lockChannel, plainAvailable, onClose, onCreated }) => {
    const [name, setName] = useState('');
    const [channel, setChannel] = useState(defaultChannelId);
    const [kind, setKind] = useState<'sealed' | 'plain'>('sealed');
    const [file, setFile] = useState<File | null>(null);
    const [preview, setPreview] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [touched, setTouched] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const uploadAvatar = useAvatarUpload(serverId, token);
    const allowed = useIdentityImageGate();
    const nameErr = webhookNameError(name);

    useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

    const pick = async (f: File | undefined) => {
        if (fileRef.current) fileRef.current.value = '';
        if (!f) return;
        const pre = webhookAvatarFileError(f);
        if (pre) { setErr(pre); return; }
        // Checked as soon as it is picked, so a refused picture never looks accepted.
        if (!(await allowed(f))) return;
        setErr(null);
        setFile(f);
        setPreview(URL.createObjectURL(f));
    };

    const create = async () => {
        setTouched(true);
        if (nameErr || !channel) return;
        setBusy(true); setErr(null);
        try {
            const sealed = kind === 'sealed' ? makeSealedKey() : null;
            const w = await webhooksApi.create(token, serverId, channel, {
                name: name.trim(),
                cl_kind: kind,
                ...(sealed ? { signing_pub_b64: sealed.signingPubB64 } : {}),
            });
            const url = (w.url ?? '') + (sealed ? sealed.fragment : '');
            const { token: _t, url: _u, ...hook } = w;
            void _t; void _u;
            let out: Webhook = hook;
            if (file) {
                // Only an answer that is this webhook replaces it: a server fault must not leave a row with no name.
                try { const set = await uploadAvatar(w.id, file); if (set?.id === w.id) out = set; }
                catch (e) { console.warn('[webhooks] avatar not set', (e as AppsApiError)?.code); }
            }
            onCreated(out, url);
        } catch (e) {
            setErr(webhookErrorText(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <ClModal open onClose={onClose} width={520} label={t('New webhook')} cardClassName="dlg-card">
            <DialogHeader icon={<WebhookIcon size={18} />} title={t('New webhook')} subtitle={t('You get its URL once it is made. Anyone with the URL can post as this webhook.')} />
            <DialogBody className="dlg-body--fields">
                <form className="wh-create" onSubmit={(e) => { e.preventDefault(); void create(); }}>
                    <div className="wh-create-top">
                        <button type="button" className="wh-avatar-pick" onClick={() => fileRef.current?.click()} aria-label={t('Choose an avatar')}>
                            {preview ? <img src={preview} alt="" /> : <AppAvatar id={name || 'new'} name={name || '?'} size={56} />}
                            <span className="wh-avatar-pick-badge"><ImagePlus size={12} aria-hidden="true" /></span>
                        </button>
                        <label className="wh-field" style={{ flex: 1, minWidth: 0 }}>
                            <span className="app-section-label">{t('Name')}</span>
                            <ClInput autoFocus value={name} maxLength={WEBHOOK_NAME_MAX + 20} onChange={(e) => setName(e.target.value)} onBlur={() => setTouched(true)} error={touched && !!nameErr} placeholder={t('e.g. Build bot')} aria-label={t('Name')} />
                            {touched && nameErr && <span className="wh-field-error">{nameErr}</span>}
                        </label>
                    </div>
                    {file && <button type="button" className="wh-link" onClick={() => { setFile(null); setPreview(null); }}>{t('Remove avatar')}</button>}
                    <div className="wh-field">
                        <span className="app-section-label">{t('Channel')}</span>
                        <ClSelect value={channel} onChange={setChannel} disabled={lockChannel} aria-label={t('Channel')} options={channels.map((c) => ({ value: c.channel_id, label: `#${c.name}` }))} />
                    </div>
                    {plainAvailable && (
                        <div className="wh-field">
                            <span className="app-section-label">{t('Kind')}</span>
                            <ClSegment
                                value={kind}
                                onChange={(v) => setKind(v as 'sealed' | 'plain')}
                                options={[{ value: 'sealed', label: t('Sealed') }, { value: 'plain', label: t('Plain') }]}
                            />
                            <span className="app-card-sub">
                                {kind === 'sealed'
                                    ? t('The sender encrypts each post. Needs the Cipherline webhook client, CLI or GitHub Action.')
                                    : t('Takes Discord, Slack and GitHub posts as they are. Cipherline can read them for a moment, and each post says so.')}
                            </span>
                        </div>
                    )}
                    <input ref={fileRef} type="file" accept={AVATAR_MIMES.join(',')} hidden onChange={(e) => void pick(e.target.files?.[0])} />
                    <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
                </form>
                {err && <DialogError>{err}</DialogError>}
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" onClick={onClose}>{t('Cancel')}</ClButton>
                <ClButton size="sm" disabled={busy || (touched && !!nameErr) || !channel} loading={busy} onClick={() => void create()} className="wh-create-btn">{t('Create webhook')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
