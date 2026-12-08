import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { ChevronDown, Hash, Plus } from 'lucide-react';
import { ClMenu, ClMenuItem, ClSelect, ClToggle } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { KitNote, SettingRow } from '../kit/ModKit';
import { InlineError, Skeleton } from '../safety/parts';
import { LOG_CATEGORIES, buildLogsPut, buildModLogChannelBody, buildModLogPut, modConfigOf, modWarnings } from '../safety/safetyLogic';
import { errText, useSafety, useTextChannels } from '../safety/useSafety';
import { invalidateModCopyStatus } from '../../../utils/modLogCopy';
import { REMOVED_MESSAGES_COPY, RETENTION_OPTIONS, modCopyPutRequest, coverageSummary, namedSummary, readModCopy, type ModCopySettings, type RetentionDays } from './modCopySettings';
import { t } from '../../../i18n';

/**
 * Audit log -> "Log channels" and "Edits and deletes" (SPEC 4.8, the three tiers).
 *
 * TIER A (always on, metadata): the audit log itself. "Log channels" ALSO mirrors chosen categories into one private channel as
 * ordinary encrypted channel messages of the system kind. The server only stores which event happened, who and to whom; every member's
 * app composes the sentence on their own device, so the server never writes text and there is nothing in the row to read.
 *
 * TIER B (opt-in, SHIPPED as option 2, owner decision D4 2026-11-28): "Removed messages". When a MODERATOR deletes someone's message in a
 * covered channel, the moderator's own device writes an encrypted copy into the log channel. Off by default, disclosed to members by a chip.
 * Capturing members' OWN edits and deletes (option 3) is deliberately NOT built.
 *
 * TIER C (never): members' own edits and deletes, typing, reads, reactions, who talks to whom.
 */
interface Props { server: { server_id: string }; token: string | null; isOwner: boolean }

export function LogChannelsPanel({ server, token, isOwner }: Props) {
    const toast = useToast();
    const s = useSafety(server.server_id, token);
    const { channels, error: chError, reload: reloadChannels } = useTextChannels(server.server_id, token, s.mode === 'full');
    const [busy, setBusy] = useState(false);
    const [createError, setCreateError] = useState<string | null>(null);
    const logs = modConfigOf(s.view).logs;
    const warnings = useMemo(() => modWarnings(s.view).filter(w => /MOD_LOG/.test(w)), [s.view]);
    const known = channels?.find(c => c.channel_id === logs.mod_log_channel_id) ?? null;
    const missing = !!logs.mod_log_channel_id && channels !== null && !known;

    const save = async (body: Record<string, unknown>, message: string) => {
        const r = await s.put(body);
        if (!r.ok) return false;
        toast.push({ kind: 'success', message });
        return true;
    };

    const createChannel = async () => {
        if (busy || !token) return;
        setBusy(true); setCreateError(null);
        try {
            // Created WITH its permission overrides (@everyone cannot view), so it is never visible half-restricted.
            const roles = await axios.get(apiUrl`/servers/${server.server_id}/roles`, s.auth);
            const everyone = ((Array.isArray(roles.data) ? roles.data : []) as Array<{ role_id: string; is_everyone?: boolean }>).find(r => r.is_everyone)?.role_id ?? null;
            const ch = await axios.post(apiUrl`/servers/${server.server_id}/channels`, buildModLogChannelBody(everyone, null), s.auth);
            const id = (ch.data as { channel_id?: string })?.channel_id;
            await reloadChannels();
            if (id) await save(buildModLogPut(id), t('Log channel is now #mod-log. Only you and administrators can see it.'));
        } catch (e) { setCreateError(errText(e, t('Could not create the channel.'))); } finally { setBusy(false); }
    };

    const header = <p className="aud-lead">{t('Post a line in a private channel whenever something happens, so your moderators see it without opening the audit log.')}</p>;
    if (s.mode === 'loading') return <div className="aud-logs" data-testid="logs-loading">{header}<Skeleton rows={4} label={t('Loading log settings')} /></div>;
    if (s.mode === 'error') return <div className="aud-logs" data-testid="logs-error">{header}<InlineError message={t('Could not load the log settings.')} onRetry={s.retry} /></div>;
    if (s.mode === 'limited' || !s.view) {
        return <div className="aud-logs" data-testid="logs-limited">{header}<KitNote>{t('Changing where the log goes needs the Manage Server permission. The audit log tab shows everything it already holds.')}</KitNote></div>;
    }

    const options = [
        { value: '', label: t('Not set') },
        ...(channels ?? []).map(c => ({ value: c.channel_id, label: `#${c.name}` })),
        ...(missing ? [{ value: logs.mod_log_channel_id!, label: t('A channel that no longer exists') }] : []),
    ];
    const off = !logs.mod_log_channel_id;

    return (
        <div className="aud-logs" data-testid="logs-channels">
            {header}
            {s.saveError && <InlineError message={s.saveError} />}
            {s.view.pending_migration && <KitNote tone="caution"><span role="alert">{t('Safety is not switched on for this server yet, so changes here will not save.')}</span></KitNote>}
            <KitNote>
                {t('Each line says what happened, who did it and to whom. It never contains anyone’s messages. Every member’s app writes the sentence on their own device, so Cipherline’s servers only hold which event it was.')}</KitNote>

            <section className="ms-group" aria-label={t('Where the log goes')}>
                <h3 className="ms-group-title">{t('Where the log goes')}</h3>
                <div className="ms-group-rows">
                    <SettingRow label={t('Log channel')} hint={t('Pick a channel only moderators can see. Nothing is posted while this is not set.')}>
                        {channels === null && !chError ? <Skeleton rows={1} label={t('Loading channels')} /> : (
                            <ClSelect<string> value={logs.mod_log_channel_id ?? ''} options={options} ariaLabel={t('Log channel')} disabled={s.saving || busy}
                                search={(channels?.length ?? 0) >= 8 ? { filter: (opts, q) => opts.filter(o => String(o.label).toLowerCase().includes(q.trim().toLowerCase())), placeholder: t('Find a channel') } : undefined}
                                onChange={v => void save(buildModLogPut(v || null), v ? `Log channel is now #${channels?.find(c => c.channel_id === v)?.name ?? 'set'}` : 'Logging to a channel is off')} />
                        )}
                    </SettingRow>
                    <div className="aud-logs-create">
                        <button type="button" className="ms-btn is-sm" disabled={busy || s.saving} onClick={() => void createChannel()} data-testid="create-mod-log">
                            <Plus size={13} aria-hidden="true" /> {(busy ? t('Creating…') : t('Create a private #mod-log for me'))}
                        </button>
                        <span className="ms-muted">{t('Only you and administrators can see it until you give a role access.')}</span>
                    </div>
                </div>
                {missing && <KitNote tone="caution">{t('The log channel was deleted. Pick another or create a new one.')}</KitNote>}
                {warnings.map(w => (
                    <KitNote key={w} tone="caution">
                        {w === 'MOD_LOG_CHANNEL_VISIBLE_TO_ALL' ? t('Every member can see this channel, so the log is not private. Remove View for @everyone in the channel’s permissions.')
                            : w === 'MOD_LOG_CHANNEL_MISSING' ? t('The log channel is gone, so lines have nowhere to go.') : t('Check the log channel’s permissions.')}
                    </KitNote>
                ))}
                {chError && <InlineError message={t('Could not load the channel list.')} onRetry={() => void reloadChannels()} />}
                {createError && <InlineError message={createError} />}
            </section>

            <section className="ms-group" aria-label={t('What gets logged')}>
                <h3 className="ms-group-title">{t('What gets logged')}</h3>
                {off && <p className="ms-group-hint">{t('These take effect once a log channel is set.')}</p>}
                <div className="ms-group-rows">
                    {LOG_CATEGORIES.map(c => (
                        <SettingRow key={c.id} label={c.label} hint={c.hint}>
                            <ClToggle checked={logs.categories[c.id] === true} disabled={s.saving} aria-label={t('Log: {cLabel}', { cLabel: c.label })}
                                onChange={on => void save(buildLogsPut({ categories: { [c.id]: on } }), `${c.label}: ${on ? 'logged' : 'not logged'}`)} />
                        </SettingRow>
                    ))}
                    <SettingRow label={t('Include what automations do')} hint={t('Automatic steps: the warning ladder, the trap channel, raid protection and spam rules.')}>
                        <ClToggle checked={logs.include_automated} disabled={s.saving} aria-label={t('Log automatic actions')}
                            onChange={on => void save(buildLogsPut({ include_automated: on }), (on ? t('Automatic actions: logged') : t('Automatic actions: not logged')))} />
                    </SettingRow>
                </div>
            </section>

            <KitNote>
                <Hash size={13} aria-hidden="true" className="ms-inline-ico" /> {' '}{(isOwner ? t('Never logged, by design: what members do to their own messages (their own edits and deletes), typing, who has read what, reactions, and who talks to whom. The one thing that can be kept is a copy of a message a moderator removes, and only if you turn that on under Removed messages.') : t('Never logged, by design: what members do to their own messages (their own edits and deletes), typing, who has read what, reactions, and who talks to whom. The one thing that can be kept is a copy of a message a moderator removes, and only if you turn that on under Removed messages. Only a manager can change these settings.'))}
            </KitNote>
        </div>
    );
}

/** A small checklist pill for naming channels (the only way a private channel is ever covered). */
function ChannelChecklist({ label, ids, channels, disabled, onChange }: {
    label: string; ids: string[]; channels: Array<{ channel_id: string; name: string }>; disabled?: boolean; onChange: (ids: string[]) => void;
}) {
    const [open, setOpen] = useState(false);
    const btn = useRef<HTMLButtonElement>(null);
    const names = new Map(channels.map(c => [c.channel_id, `#${c.name}`]));
    return (
        <>
            <button ref={btn} type="button" disabled={disabled} className={`mk-pill${ids.length ? ' is-active' : ''}${open ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={open}
                aria-label={label} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-text">{namedSummary(ids, id => names.get(id) ?? 'a channel')}</span>
                <ChevronDown size={14} aria-hidden="true" className="mk-pill-chev" />
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={btn} align="end" label={label} contentWidth={260} focusFirst>
                {channels.length === 0 && <div className="mk-empty" role="status">{t('No other text channels yet.')}</div>}
                {channels.map(c => (
                    <ClMenuItem key={c.channel_id} role="menuitemcheckbox" check="box" checked={ids.includes(c.channel_id)}
                        onSelect={() => onChange(ids.includes(c.channel_id) ? ids.filter(x => x !== c.channel_id) : [...ids, c.channel_id])}>#{c.name}</ClMenuItem>
                ))}
            </ClMenu>
        </>
    );
}

/**
 * Tier B, SHIPPED as option 2 (owner decision D4, 2026-11-28): a copy of what MODERATORS remove. Off by default, per server. The switch lives
 * in `automation-settings/mod_log_copy`; the capture happens on the moderator's own device (utils/modLogCopy.ts). Members' own edits and
 * deletes are never copied (option 3 is not built), and the copy is an ordinary encrypted message in the log channel.
 */
export function RemovedMessagesPanel({ server, token }: Pick<Props, 'server' | 'token'>) {
    const toast = useToast();
    const s = useSafety(server.server_id, token);
    const { channels } = useTextChannels(server.server_id, token, s.mode === 'full');
    const logs = modConfigOf(s.view).logs;
    const [copy, setCopy] = useState<ModCopySettings | null>(null);
    const [pending, setPending] = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token ?? ''}` } }), [token]);
    const url = apiUrl`/servers/${server.server_id}/automation-settings`;

    const load = useCallback(async () => {
        if (!token) return;
        try {
            const r = await axios.get(url, auth);
            const d = (r.data ?? {}) as { pending_migration?: boolean; mod_log_copy?: unknown };
            setCopy(readModCopy(d.mod_log_copy)); setPending(d.pending_migration === true); setLoadError(false);
        } catch { setLoadError(true); }
    }, [url, auth, token]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { if (s.mode === 'full') void load(); }, [s.mode, load]);

    const save = async (patch: Partial<ModCopySettings>, message: string) => {
        if (!copy || saving) return;
        setSaving(true); setError(null);
        try {
            const body = modCopyPutRequest(copy, patch);
            const r = await axios.put(`${url}/mod_log_copy`, body, auth);
            setCopy(readModCopy((r.data as { mod_log_copy?: unknown })?.mod_log_copy ?? body.value));
            invalidateModCopyStatus();
            toast.push({ kind: 'success', message });
        } catch (e) { setError(errText(e, t('Could not save that.'))); void load(); } finally { setSaving(false); }
    };

    const pickable = (channels ?? []).filter(c => c.channel_id !== logs.mod_log_channel_id);
    const nameOf = (id: string) => { const c = (channels ?? []).find(x => x.channel_id === id); return c ? `#${c.name}` : 'a channel'; };
    const noLog = !logs.mod_log_channel_id;

    return (
        <div className="aud-logs" data-testid="logs-removed-messages">
            <p className="aud-lead">{REMOVED_MESSAGES_COPY.lead}</p>
            <KitNote>{REMOVED_MESSAGES_COPY.how}</KitNote>
            {s.mode === 'loading' && <Skeleton rows={2} label={t('Loading')} />}
            {s.mode === 'error' && <InlineError message={t('Could not load the log settings.')} onRetry={s.retry} />}
            {s.mode === 'limited' && <KitNote>{t('Only a manager can change this.')}</KitNote>}
            {s.mode === 'full' && loadError && <InlineError message={t('Could not load this setting.')} onRetry={() => void load()} />}
            {s.mode === 'full' && !loadError && !copy && <Skeleton rows={3} label={t('Loading')} />}
            {error && <InlineError message={error} />}
            {pending && <KitNote tone="caution"><span role="alert">{t('This isn’t available on this server yet, so changes here will not save.')}</span></KitNote>}
            {s.mode === 'full' && copy && (
                <>
                    <section className="ms-group" aria-label={t('Removed messages setting')}>
                        <div className="ms-group-rows">
                            <SettingRow label={t('Keep a copy of messages moderators remove')}
                                hint={noLog ? t('Needs a log channel first. Set one under Log channels.') : t('Off by default. Members of covered channels are told.')}>
                                <ClToggle checked={copy.enabled} disabled={saving || (noLog && !copy.enabled)} aria-label={t('Keep a copy of messages moderators remove')}
                                    onChange={on => void save({ enabled: on }, on ? 'Moderators now keep a copy of what they remove' : 'Moderators no longer keep a copy')} />
                            </SettingRow>
                            <SettingRow label={t('Keep copies for')} hint={t('Then they are deleted on their own.')}>
                                <ClSelect<string> value={String(copy.retention_days)} options={RETENTION_OPTIONS.map(o => ({ value: String(o.value), label: o.label }))} ariaLabel={t('How long copies are kept')}
                                    disabled={saving} onChange={v => void save({ retention_days: Number(v) as RetentionDays }, t('Copies are kept for {v} days', { v }))} />
                            </SettingRow>
                            <SettingRow label={t('Public channels')} hint={t('Every channel all members can see.')}>
                                <ClToggle checked={copy.include_public} disabled={saving} aria-label={t('Cover public channels')}
                                    onChange={on => void save({ include_public: on }, on ? 'Public channels are covered' : 'Public channels are not covered')} />
                            </SettingRow>
                            <SettingRow label={t('Private channels')} hint={t('Only the ones you name. Never covered otherwise.')}>
                                <ChannelChecklist label={t('Private channels to cover')} ids={copy.channel_ids} channels={pickable} disabled={saving}
                                    onChange={ids => void save({ channel_ids: ids }, ids.length ? `Covering ${ids.length} named ${ids.length === 1 ? 'channel' : 'channels'}` : 'No named channels')} />
                            </SettingRow>
                        </div>
                        {copy.enabled && <p className="mr-muted" role="status" data-testid="removed-coverage" style={{ margin: '0 16px 14px' }}>{coverageSummary(copy, nameOf)}</p>}
                    </section>
                    <KitNote>{REMOVED_MESSAGES_COPY.members}</KitNote>
                </>
            )}
            <section className="ms-group" aria-label={t('What is never copied and the limits')}>
                <h3 className="ms-group-title">{t('What is never copied, and the limits')}</h3>
                <ul className="aud-logs-list">
                    <li>{REMOVED_MESSAGES_COPY.never}</li>
                    {REMOVED_MESSAGES_COPY.limits.map(l => <li key={l}>{l}</li>)}
                </ul>
            </section>
        </div>
    );
}
