import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import axios from 'axios';
import { Flag, ShieldAlert, Trash2, Users, RefreshCw, Check, X, UserCheck } from 'lucide-react';
import { ClButton, ClSegment, ClSelect, ClTextarea, ClInput, ClConfirm } from '../cl';
import type { ClSelectOption } from '../cl';
import { useToast } from '../../contexts/ToastContext';
import { apiUrl } from '../../utils/apiPath';
import { MOD_REPORT_EVENT } from '../../utils/modEvents';
import { categoryLabel, ageLabel } from '../../utils/modReports';
import {
    MOD_REASON_MAX, BAN_DURATION_PRESETS, CUSTOM_DURATION_ID, CLEANUP_OPTIONS, customDurationSeconds,
    parseUserIdList, buildBulkBanBody, parsePurgeCount, buildPurgeBody,
    type DurationUnit, type ModOptions,
} from '../../utils/moderationOptions';
import { ModerateMemberDialog } from './moderate/ModerateMemberDialog';
import { CasesTab } from './cases/CasesTab';
import { PageHeader } from './kit/ModKit';

/** The report rows offer these two; the dialog it opens also has Warn and Time out. */
type MemberActionKind = 'kick' | 'ban';
import { StartLockdownDialog, EndLockdownDialog } from './LockdownDialog';
import { SafetyJoinRequests } from './SafetyJoinRequests';
import { NameFilterSection } from './NameFilterSection';
import { LOCKDOWN_EVENT, type LockdownDetail } from '../../utils/safety';
import { t, tx } from '../../i18n';

/**
 * Server Settings → Moderation: the moderators' desk.
 *
 *  1. REPORTS (Mod inbox v0): what members reported to this server's moderators. Metadata only: the
 *     category, the channel, the author and a count; never the message text and never WHO reported
 *     (anonymous to moderators by default). Read the message in its channel. Claim it, then resolve or
 *     dismiss it; kick / ban the author straight from here.
 *  2. BULK BAN: paste up to 200 user ids; one request, one key rotation for the lot.
 *  3. PURGE: delete the last N messages in a text channel, optionally only one member's.
 *
 * UX only. Every action is enforced by the API (permissions, role hierarchy, rate limits). The tab is
 * visible to anyone with a moderation permission, and each section's controls simply report the
 * server's refusal if the member lacks the matching permission.
 *
 * Contract: docs/plans/mod-phase1-api.md.
 */

interface ServerLike { server_id: string; name: string }

export interface ModReport {
    id: string;
    channel_id: string | null;
    channel_name: string | null;
    message_id: string | null;
    target_user_id: string | null;
    target_username: string | null;
    target_discriminator?: number | string | null;
    category: string;
    status: 'open' | 'resolved' | 'dismissed';
    claimed_by: string | null;
    claimed_by_username: string | null;
    created_at: string;
    resolved_at: string | null;
    other_reports: number;
}

type ReportStatus = ModReport['status'];
const STATUS_OPTIONS = [
    { value: 'open' as const, get label() { return t('Open'); } },
    { value: 'resolved' as const, get label() { return t('Resolved'); } },
    { value: 'dismissed' as const, get label() { return t('Dismissed'); } },
];

const errMessage = (e: unknown, fallback: string): string =>
    (e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

const CARD = 'dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-4 space-y-3';

// ── 1. Reports ───────────────────────────────────────────────────────────────

function ReportsSection({ server, token, onAct }: {
    server: ServerLike; token: string | null;
    onAct: (kind: MemberActionKind, r: ModReport) => void;
}) {
    const toast = useToast();
    const [status, setStatus] = useState<ReportStatus>('open');
    const [rows, setRows] = useState<ModReport[] | null>(null);
    const [failed, setFailed] = useState<'forbidden' | 'pending' | 'error' | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    const load = useCallback(async () => {
        if (!token) return;
        try {
            const res = await axios.get(apiUrl`/servers/${server.server_id}/reports`, {
                params: { status }, headers: { Authorization: `Bearer ${token}` },
            });
            setFailed(null);
            setRows(Array.isArray(res.data) ? res.data : []);
        } catch (e) {
            const code = (e as { response?: { status?: number; data?: { code?: string } } })?.response;
            setFailed(code?.status === 403 ? 'forbidden' : code?.data?.code === 'MIGRATION_PENDING' ? 'pending' : 'error');
            setRows([]);
        }
    }, [server.server_id, token, status]);

    const reload = () => { setFailed(null); setRows(null); void load(); };

    useEffect(() => { void load(); }, [load]);

    // A new report arrives as a poke (`server:mod_report`, only ever sent to moderators): refetch.
    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (d?.server_id === server.server_id) void load();
        };
        window.addEventListener(MOD_REPORT_EVENT, h);
        return () => window.removeEventListener(MOD_REPORT_EVENT, h);
    }, [server.server_id, load]);

    const act = async (r: ModReport, body: { status?: ReportStatus; claim?: boolean }, okMsg?: string) => {
        if (!token || busyId) return;
        setBusyId(r.id);
        try {
            await axios.patch(apiUrl`/servers/${server.server_id}/reports/${r.id}`, body, { headers: { Authorization: `Bearer ${token}` } });
            if (okMsg) toast.push({ kind: 'success', message: okMsg });
            await load();
        } catch (e) {
            toast.push({ kind: 'error', message: errMessage(e, t('Could not update that report.')) });
        } finally { setBusyId(null); }
    };

    return (
        <section className={CARD} aria-labelledby="mod-reports-h" data-testid="mod-reports">
            <div className="flex items-center gap-2">
                <Flag size={16} aria-hidden="true" />
                <h3 id="mod-reports-h" className="text-sm font-semibold text-cl-text flex-1">{t('Reports')}</h3>
                <ClButton size="sm" variant="ghost" onClick={reload} aria-label={t('Refresh reports')}>
                    <RefreshCw size={14} />
                </ClButton>
            </div>
            <p className="text-xs text-cl-faint">
                {t('Members can report a message to this server\'s moderators. You see which message and why, never who reported it. Open the channel to read the message.')}</p>
            <ClSegment<ReportStatus> options={STATUS_OPTIONS} value={status} onChange={v => { setFailed(null); setRows(null); setStatus(v); }} />

            {rows === null && <div className="flex justify-center py-6" role="status" aria-label={t('Loading reports')}><div className="w-5 h-5 border-2 border-cl-border border-t-cl-lume rounded-full animate-spin" /></div>}
            {failed === 'forbidden' && <p className="text-sm text-cl-faint text-center py-4" role="alert">{t('You do not have permission to read reports in this server.')}</p>}
            {failed === 'pending' && <p className="text-sm text-cl-faint text-center py-4" role="alert">{t('Reports are not available yet on this server. Try again later.')}</p>}
            {failed === 'error' && (
                <div className="text-center py-4 space-y-2" role="alert">
                    <p className="text-sm text-cl-faint">{t('Could not load reports.')}</p>
                    <ClButton size="sm" variant="ghost" onClick={reload}>{t('Try again')}</ClButton>
                </div>
            )}
            {rows !== null && !failed && rows.length === 0 && (
                <p className="text-sm text-cl-faint text-center py-4">{(status === 'open' ? t('No open reports. Nice and quiet.') : t('No {status} reports.', { status }))}</p>
            )}

            <ul className="space-y-2" aria-label={t('{status} reports', { status })}>
                {(rows ?? []).map(r => {
                    const busy = busyId === r.id;
                    return (
                        <li key={r.id} className="px-3 py-2.5 bg-cl-raise/20 border border-cl-border rounded-xl space-y-2" data-testid="mod-report-row">
                            <div className="flex items-start gap-2">
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm text-cl-text font-medium break-words">
                                        {categoryLabel(r.category)}
                                    </p>
                                    <p className="text-xs text-cl-faint break-words">
                                        {(r.message_id ? t('A message from') : t('A member from'))}{' '}<strong className="text-cl-text/90">{r.target_username ?? t('an unknown member')}</strong>
                                        {r.channel_name ? <> {' '}{t('in #{channel_name}', { channel_name: r.channel_name })}</> : null}
                                        {' '}{(r.other_reports > 0 ? t('{other_reports, plural, one {· {ageLabel} · # other report of this} other {· {ageLabel} · # other reports of this}}', { ageLabel: ageLabel(r.created_at), other_reports: r.other_reports }) : t('· {ageLabel}', { ageLabel: ageLabel(r.created_at) }))}
                                    </p>
                                    {r.claimed_by_username && r.status === 'open' && (
                                        <p className="text-xs text-cl-lume-text inline-flex items-center gap-1"><UserCheck size={12} aria-hidden="true" /> {t('{claimed_by_username} is on it', { claimed_by_username: r.claimed_by_username })}</p>
                                    )}
                                </div>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {r.status === 'open' ? (
                                    <>
                                        <ClButton size="sm" variant="ghost" disabled={busy} onClick={() => void act(r, { claim: !r.claimed_by })}>
                                            {(r.claimed_by ? t('Release') : t('I\'m on it'))}
                                        </ClButton>
                                        <ClButton size="sm" disabled={busy} onClick={() => void act(r, { status: 'resolved' }, 'Report resolved')}><Check size={13} /> {' '}{t('Resolve')}</ClButton>
                                        <ClButton size="sm" variant="ghost" disabled={busy} onClick={() => void act(r, { status: 'dismissed' }, 'Report dismissed')}><X size={13} /> {' '}{t('Dismiss')}</ClButton>
                                        {r.target_user_id && (
                                            <>
                                                <ClButton size="sm" variant="danger" disabled={busy} onClick={() => onAct('kick', r)}>{t('Kick…')}</ClButton>
                                                <ClButton size="sm" variant="danger" disabled={busy} onClick={() => onAct('ban', r)}>{t('Ban…')}</ClButton>
                                            </>
                                        )}
                                    </>
                                ) : (
                                    <ClButton size="sm" variant="ghost" disabled={busy} onClick={() => void act(r, { status: 'open' })}>{t('Reopen')}</ClButton>
                                )}
                            </div>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

// ── 2. Bulk ban ──────────────────────────────────────────────────────────────

const DURATION_OPTIONS: ClSelectOption<string>[] = [
    ...BAN_DURATION_PRESETS.map(p => ({ value: p.id, label: p.label })),
    { value: CUSTOM_DURATION_ID, get label() { return t('Custom…'); } },
];
const UNIT_OPTIONS: ClSelectOption<DurationUnit>[] = [
    { value: 'minutes', label: 'minutes' }, { value: 'hours', label: 'hours' }, { value: 'days', label: 'days' },
];
const CLEANUP_SELECT: ClSelectOption<string>[] = CLEANUP_OPTIONS.map(c => ({ value: c.id, label: c.label }));

function BulkBanSection({ server, token }: { server: ServerLike; token: string | null }) {
    const toast = useToast();
    const [text, setText] = useState('');
    const [reason, setReason] = useState('');
    const [durationId, setDurationId] = useState('perm');
    const [customAmount, setCustomAmount] = useState('1');
    const [customUnit, setCustomUnit] = useState<DurationUnit>('days');
    const [cleanupId, setCleanupId] = useState('none');
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ banned: number; total: number; refused: number } | null>(null);
    // Pick members by name (the everyday way); pasting ids is the fold for people who already left or a list from elsewhere.
    const [members, setMembers] = useState<MemberRow[]>([]);
    const [picked, setPicked] = useState<string[]>([]);
    const [pasteOpen, setPasteOpen] = useState(false);
    useEffect(() => {
        if (!token) return;
        axios.get(apiUrl`/servers/${server.server_id}/members`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => setMembers(Array.isArray(r.data) ? r.data as MemberRow[] : []))
            .catch(() => { /* pasting ids still works */ });
    }, [server.server_id, token]);
    const nameOf = (id: string) => { const m = members.find(x => x.user_id.toLowerCase() === id); return m ? (m.nickname || m.username || 'a member') : null; };

    const pastedOnly = useMemo(() => parseUserIdList(text), [text]);
    const parsed = useMemo(() => {
        const all = [...new Set([...picked.map(x => x.toLowerCase()), ...pastedOnly.ids])];
        return { ids: all.slice(0, 200), invalid: pastedOnly.invalid, overLimit: all.length > 200 };
    }, [picked, pastedOnly]);
    const custom = useMemo(() => customDurationSeconds(customAmount, customUnit), [customAmount, customUnit]);
    const isCustom = durationId === CUSTOM_DURATION_ID;
    const customError = isCustom && !custom.ok ? custom.error : null;

    const options = (): ModOptions => ({
        reason,
        durationSeconds: isCustom ? (custom.ok ? custom.seconds : undefined) : BAN_DURATION_PRESETS.find(p => p.id === durationId)?.seconds ?? undefined,
        deleteMessageSeconds: CLEANUP_OPTIONS.find(o => o.id === cleanupId)?.seconds ?? undefined,
    });

    const run = async () => {
        if (!token || busy) return;
        setBusy(true);
        try {
            const res = await axios.post(apiUrl`/servers/${server.server_id}/bans/bulk`, buildBulkBanBody(parsed.ids, options()), { headers: { Authorization: `Bearer ${token}` } });
            const results: Array<{ status: string }> = Array.isArray(res.data?.results) ? res.data.results : [];
            const banned = typeof res.data?.banned === 'number' ? res.data.banned : results.filter(r => r.status === 'banned').length;
            setResult({ banned, total: parsed.ids.length, refused: parsed.ids.length - banned });
            setText(''); setPicked([]);
            setConfirming(false);
            toast.push({ kind: 'success', message: t('{banned, plural, one {# member banned} other {# members banned}}', { banned }) });
        } catch (e) {
            const status = (e as { response?: { status?: number } })?.response?.status;
            toast.push({ kind: 'error', message: status === 429 ? t('Slow down: bulk actions are limited to 2 a minute.') : errMessage(e, t('Bulk ban failed.')) });
            setConfirming(false);
        } finally { setBusy(false); }
    };

    const canSubmit = parsed.ids.length > 0 && !customError && !busy;

    return (
        <section className={CARD} aria-labelledby="mod-bulk-h" data-testid="mod-bulk-ban">
            <div className="flex items-center gap-2"><Users size={16} aria-hidden="true" /><h3 id="mod-bulk-h" className="text-sm font-semibold text-cl-text">{t('Bulk ban')}</h3></div>
            <p className="text-xs text-cl-faint">{t('Ban up to 200 people in one go, for a raid. Members you cannot moderate (the owner, or an equal or higher role) are skipped.')}</p>
            <div>
                <span className="dlg-label">{t('Members to ban')}</span>
                <ClSelect<string>
                    value="" ariaLabel={t('Add a member to ban')} placeholder={members.length ? t('Find a member by name…') : t('Loading members…')} style={{ width: '100%' }}
                    options={members.filter(m => !picked.includes(m.user_id)).map(m => ({ value: m.user_id, label: m.nickname || m.username || t('a member') }))}
                    search={{ filter: (opts, q) => opts.filter(o => String(o.label).toLowerCase().includes(q.trim().toLowerCase())), placeholder: t('Find a member…') }}
                    onChange={id => { if (id && !picked.includes(id)) { setPicked(p => [...p, id]); setResult(null); } }}
                />
                {picked.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2" aria-label={t('Members picked to ban')} data-testid="bulk-picked">
                        {picked.map(id => (
                            <span key={id} className="mk-chip">
                                <span className="mk-chip-label">{nameOf(id.toLowerCase()) ?? t('a member')}</span>
                                <button type="button" className="mk-chip-btn" aria-label={t('Remove {value}', { value: nameOf(id.toLowerCase()) ?? 'this member' })} onClick={() => setPicked(p => p.filter(x => x !== id))}><X size={12} /></button>
                            </span>
                        ))}
                    </div>
                )}
            </div>
            <div>
                <button type="button" className="mk-link" aria-expanded={pasteOpen} onClick={() => setPasteOpen(o => !o)}>{(pasteOpen ? t('Hide pasted user IDs') : t('Paste user IDs instead (people who already left, or a list from elsewhere)'))}</button>
                {pasteOpen && (
                    <>
                        <ClTextarea
                            aria-label={t('User ids to ban')}
                            placeholder={t('One user ID per line (Copy user ID in a member\'s menu)')}
                            value={text}
                            onChange={e => { setText(e.target.value); setResult(null); }}
                            style={{ width: '100%', height: 90, resize: 'vertical', fontFamily: 'var(--cl-font-mono)', marginTop: 6 }}
                        />
                        {(pastedOnly.ids.length > 0 || pastedOnly.invalid.length > 0) && (
                            <p className="text-xs text-cl-faint" aria-live="polite">
                                {t('{count, plural, one {# valid ID} other {# valid IDs}}', { count: pastedOnly.ids.length })}
                                {pastedOnly.invalid.length > 0 && <span className="text-cl-flash-text"> {' '}{(pastedOnly.invalid.length > 2 ? t('· {count} not a user ID ({invalid}…) will be ignored', { count: pastedOnly.invalid.length, invalid: pastedOnly.invalid.slice(0, 2).join(', ') }) : t('· {count} not a user ID ({invalid}) will be ignored', { count: pastedOnly.invalid.length, invalid: pastedOnly.invalid.slice(0, 2).join(', ') }))}</span>}
                            </p>
                        )}
                    </>
                )}
            </div>
            {parsed.overLimit && <p className="text-xs text-cl-flash-text">{t('Only the first 200 will be banned.')}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
                <div>
                    <label className="dlg-label" htmlFor="bulk-reason">{t('Reason')}{' '}<small>{t('Optional · {count}/{MOD_REASON_MAX}', { count: reason.length, MOD_REASON_MAX })}</small></label>
                    <ClInput id="bulk-reason" value={reason} maxLength={MOD_REASON_MAX} onChange={e => setReason(e.target.value)} placeholder={t('Shown in the audit log')} style={{ width: '100%' }} />
                </div>
                <div>
                    <span className="dlg-label">{t('Ban length')}</span>
                    <ClSelect<string> value={durationId} onChange={setDurationId} options={DURATION_OPTIONS} ariaLabel={t('Ban length')} style={{ width: '100%' }} />
                    {isCustom && (
                        <div className="mact-custom">
                            <ClInput aria-label={t('Custom ban length')} inputMode="numeric" value={customAmount} error={!!customError} onChange={e => setCustomAmount(e.target.value)} style={{ width: 90 }} />
                            <ClSelect<DurationUnit> value={customUnit} onChange={setCustomUnit} options={UNIT_OPTIONS} ariaLabel={t('Unit')} style={{ width: 130 }} />
                        </div>
                    )}
                    {customError && <div className="dlg-field-error" role="alert">{customError}</div>}
                </div>
                <div>
                    <span className="dlg-label">{t('Delete their messages')}</span>
                    <ClSelect<string> value={cleanupId} onChange={setCleanupId} options={CLEANUP_SELECT} ariaLabel={t('Delete their messages')} style={{ width: '100%' }} />
                </div>
            </div>
            <div className="flex items-center gap-3">
                <ClButton variant="danger" size="sm" disabled={!canSubmit} onClick={() => setConfirming(true)}>
                    <ShieldAlert size={14} style={{ marginRight: 6 }} />{t('{count, plural, =0 {Ban members…} one {Ban # member…} other {Ban # members…}}', { count: parsed.ids.length })}</ClButton>
                {result && (
                    <span className="text-xs text-cl-faint" role="status">
                        {(result.refused > 0 ? t('{banned} of {total} banned, {refused} skipped (not permitted).', { banned: result.banned, total: result.total, refused: result.refused }) : t('{banned} of {total} banned.', { banned: result.banned, total: result.total }))}</span>
                )}
            </div>
            <ClConfirm
                open={confirming}
                onClose={() => { if (!busy) setConfirming(false); }}
                onConfirm={() => void run()}
                danger
                loading={busy}
                title={t('{count, plural, one {Ban # member from {serverName}?} other {Ban # members from {serverName}?}}', { serverName: server.name, count: parsed.ids.length })}
                message={t('They are removed right away and cannot rejoin until the ban ends. This is logged in the audit log as one bulk ban.')}
                confirmLabel={t('Ban {count}', { count: parsed.ids.length })}
                hint={t('Undo in Settings → Bans')}
            />
        </section>
    );
}

// ── 3. Purge ─────────────────────────────────────────────────────────────────

interface ChannelRow { channel_id: string; name: string; kind: string }
interface MemberRow { user_id: string; username?: string; nickname?: string | null }

function PurgeSection({ server, token }: { server: ServerLike; token: string | null }) {
    const toast = useToast();
    const [channels, setChannels] = useState<ChannelRow[]>([]);
    const [members, setMembers] = useState<MemberRow[]>([]);
    const [channelId, setChannelId] = useState('');
    const [fromId, setFromId] = useState('');
    const [count, setCount] = useState('50');
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState<number | null>(null);

    useEffect(() => {
        if (!token) return;
        const h = { Authorization: `Bearer ${token}` };
        axios.get(apiUrl`/servers/${server.server_id}/channels`, { headers: h })
            .then(r => setChannels((Array.isArray(r.data) ? r.data as ChannelRow[] : []).filter(c => c.kind === 'text')))
            .catch(() => { /* the picker stays empty; the section says so */ });
        axios.get(apiUrl`/servers/${server.server_id}/members`, { headers: h })
            .then(r => setMembers(Array.isArray(r.data) ? r.data as MemberRow[] : []))
            .catch(() => { /* "anyone" still works */ });
    }, [server.server_id, token]);

    const parsed = parsePurgeCount(count);
    const channelOptions: ClSelectOption<string>[] = [
        { value: '', label: channels.length ? t('Choose a channel…') : t('No text channels') },
        ...channels.map(c => ({ value: c.channel_id, label: `#${c.name}` })),
    ];
    const memberOptions: ClSelectOption<string>[] = [
        { value: '', label: t('Anyone') },
        ...members.map(m => ({ value: m.user_id, label: m.nickname || m.username || m.user_id.slice(0, 8) })),
    ];
    const channelName = channels.find(c => c.channel_id === channelId)?.name ?? '';
    const memberName = memberOptions.find(o => o.value === fromId)?.label;
    const canSubmit = !!channelId && parsed.ok && !busy;

    const run = async () => {
        if (!token || !parsed.ok || !channelId || busy) return;
        setBusy(true);
        try {
            const res = await axios.post(apiUrl`/servers/${server.server_id}/channels/${channelId}/purge`, buildPurgeBody(parsed.count, fromId || null), { headers: { Authorization: `Bearer ${token}` } });
            const n = typeof res.data?.deleted === 'number' ? res.data.deleted : 0;
            setDone(n);
            toast.push({ kind: 'success', message: t('{n, plural, one {# message deleted} other {# messages deleted}}', { n }) });
        } catch (e) {
            const status = (e as { response?: { status?: number } })?.response?.status;
            toast.push({ kind: 'error', message: status === 429 ? t('Slow down: bulk actions are limited to 2 a minute.') : errMessage(e, 'Purge failed.') });
        } finally { setBusy(false); setConfirming(false); }
    };

    return (
        <section className={CARD} aria-labelledby="mod-purge-h" data-testid="mod-purge">
            <div className="flex items-center gap-2"><Trash2 size={16} aria-hidden="true" /><h3 id="mod-purge-h" className="text-sm font-semibold text-cl-text">{t('Purge messages')}</h3></div>
            <p className="text-xs text-cl-faint">{t('Delete the latest messages in a channel for everyone. Needs Manage Messages in that channel. Cannot be undone.')}</p>
            <div className="grid gap-3 sm:grid-cols-3">
                <div>
                    <span className="dlg-label">{t('Channel')}</span>
                    <ClSelect<string> value={channelId} onChange={v => { setChannelId(v); setDone(null); }} options={channelOptions} ariaLabel={t('Channel to purge')} style={{ width: '100%' }} />
                </div>
                <div>
                    <span className="dlg-label">{t('How many (max 500)')}</span>
                    <ClInput aria-label={t('Number of messages')} inputMode="numeric" value={count} error={!parsed.ok} onChange={e => { setCount(e.target.value); setDone(null); }} style={{ width: '100%' }} />
                    {!parsed.ok && <div className="dlg-field-error" role="alert">{parsed.error}</div>}
                </div>
                <div>
                    <span className="dlg-label">{t('Only from')}</span>
                    <ClSelect<string>
                        value={fromId}
                        onChange={setFromId}
                        options={memberOptions}
                        ariaLabel={t('Only messages from')}
                        style={{ width: '100%' }}
                        search={{
                            filter: (opts, q) => opts.filter(o => String(o.label).toLowerCase().includes(q.toLowerCase())),
                            placeholder: t('Find a member…'),
                        }}
                    />
                </div>
            </div>
            <div className="flex items-center gap-3">
                <ClButton variant="danger" size="sm" disabled={!canSubmit} onClick={() => setConfirming(true)}>
                    <Trash2 size={14} style={{ marginRight: 6 }} />{t('Purge…')}</ClButton>
                {done !== null && <span className="text-xs text-cl-faint" role="status">{t('{done, plural, one {# message deleted.} other {# messages deleted.}}', { done })}</span>}
            </div>
            <ClConfirm
                open={confirming}
                onClose={() => { if (!busy) setConfirming(false); }}
                onConfirm={() => void run()}
                danger
                loading={busy}
                title={t('Delete the last {value} messages in #{channelName}?', { value: parsed.ok ? parsed.count : '', channelName })}
                message={(fromId ? tx('Only {memberName}\'s messages. They are removed for everyone and cannot be recovered. Anyone who already read them keeps what they saw.', { memberName }) : t('They are removed for everyone and cannot be recovered. Anyone who already read them keeps what they saw.'))}
                confirmLabel={t('Delete messages')}
            />
        </section>
    );
}

// ── The tab ──────────────────────────────────────────────────────────────────

/**
 * The Lockdown quick action (plan 2.4), at the top of the Moderation desk where a mod already is during
 * an incident. Same confirm sheet as Safety -> Lockdown. Shows "End lockdown" while one is on, kept live
 * by `server:lockdown`. A moderator without the right gets the API's 403 inside the dialog, not a hidden
 * button that would hide the feature from the people who need it.
 */
function QuickLockdown({ server, token }: { server: ServerLike; token: string | null }) {
    const [active, setActive] = useState<boolean | null>(null);
    const [start, setStart] = useState(false);
    const [end, setEnd] = useState(false);
    const load = useCallback(async () => {
        if (!token) return;
        try {
            const r = await axios.get(apiUrl`/servers/${server.server_id}/safety/status`, { headers: { Authorization: `Bearer ${token}` } });
            setActive(!!r.data?.lockdown?.active);
        } catch { setActive(null); }
    }, [server.server_id, token]);
    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
        const h = (ev: Event) => { const d = (ev as CustomEvent<LockdownDetail>).detail; if (d?.server_id === server.server_id) setActive(d.active); };
        window.addEventListener(LOCKDOWN_EVENT, h);
        return () => window.removeEventListener(LOCKDOWN_EVENT, h);
    }, [server.server_id]);
    if (active === null) return null; // an old server without safety: no button rather than a broken one
    return (
        <section className={`${CARD} flex items-center gap-3`} aria-label={t('Lockdown')} data-testid="mod-quick-lockdown">
            <div className="flex-1 min-w-0">
                <h3 className="text-sm font-semibold text-cl-text">{(active ? t('This server is in lockdown') : t('Raid? Lock the server down'))}</h3>
                <p className="text-xs text-cl-faint">{(active ? t('New joins wait, invites are paused. Ending it puts everything back.') : t('Pauses invites, holds new joins for approval and slows chat. One click, and you can end it any time.'))}</p>
            </div>
            {active
                ? <ClButton size="sm" onClick={() => setEnd(true)}>{t('End lockdown')}</ClButton>
                : <ClButton size="sm" variant="danger" onClick={() => setStart(true)}>{t('Lockdown…')}</ClButton>}
            <StartLockdownDialog open={start} onClose={() => setStart(false)} serverId={server.server_id} serverName={server.name} token={token} onChanged={() => void load()} />
            <EndLockdownDialog open={end} onClose={() => setEnd(false)} serverId={server.server_id} token={token} onChanged={() => void load()} />
        </section>
    );
}

type ModTab = 'cases' | 'tools';
const MOD_TABS: Array<{ value: ModTab; label: string }> = [{ value: 'cases', get label() { return t('Cases'); } }, { value: 'tools', get label() { return t('Reports & tools'); } }];

export function ServerModerationTab({ server, token, myPermissions, isOwner, initialCaseNumber = null, initialTab, headerActions }: {
    server: ServerLike; token: string | null; myPermissions: bigint; isOwner: boolean;
    /** The page header's right side (Mod inbox, help). */
    headerActions?: ReactNode;
    /** Deep link ("open case N"): shows the Cases tab with that case's detail open. */
    initialCaseNumber?: number | null;
    initialTab?: ModTab;
}) {
    const [tab, setTab] = useState<ModTab>(initialTab ?? 'cases');
    useEffect(() => { if (initialCaseNumber) setTab('cases'); }, [initialCaseNumber]);
    const [action, setAction] = useState<{ kind: MemberActionKind; report: ModReport } | null>(null);
    const [refresh, setRefresh] = useState(0);

    return (
        <div className="space-y-4">
            <PageHeader title={t('Moderation')} subtitle={t('Cases are the record of every warning, timeout, kick and ban. Reports and the bulk tools are one tab over.')} actions={headerActions} />
            <ClSegment<ModTab> options={MOD_TABS} value={tab} onChange={setTab} />
            {tab === 'cases' ? (
                <CasesTab serverId={server.server_id} token={token} myPermissions={myPermissions} isOwner={isOwner} initialCaseNumber={initialCaseNumber} />
            ) : (
                <div className="space-y-4" key={refresh}>
                    <QuickLockdown server={server} token={token} />
                    <ReportsSection server={server} token={token} onAct={(kind, report) => setAction({ kind, report })} />
                    <SafetyJoinRequests serverId={server.server_id} token={token} />
                    <NameFilterSection serverId={server.server_id} serverName={server.name} token={token} myPermissions={myPermissions} isOwner={isOwner} />
                    <BulkBanSection server={server} token={token} />
                    <PurgeSection server={server} token={token} />
                </div>
            )}
            {action && (
                <ModerateMemberDialog
                    action={action.kind}
                    serverId={server.server_id}
                    serverName={server.name}
                    memberId={action.report.target_user_id!}
                    memberName={action.report.target_username ?? 'this member'}
                    avatarUrl={null}
                    token={token}
                    myPermissions={myPermissions}
                    isOwner={isOwner}
                    reportId={action.report.id}
                    onDone={() => setRefresh(n => n + 1)}
                    onClose={() => setAction(null)}
                />
            )}
        </div>
    );
}

export default ServerModerationTab;
