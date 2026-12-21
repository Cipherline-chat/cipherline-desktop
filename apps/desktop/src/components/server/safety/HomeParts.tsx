import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, Camera, Check, ChevronRight, Filter, History, Lock, MessageSquareWarning, Plus, RotateCcw, ShieldAlert, UserRoundX, UsersRound, Wand2 } from 'lucide-react';
import { ClButton, ClMenu, ClMenuItem } from '../../cl';
import { LEVEL_COPY, type ProtectionLevel } from '../../../utils/safety';
import { formatClock } from '../../../utils/a11y/timeFormat';
import { KitNote } from '../kit/ModKit';
import { apiUrl } from '../../../utils/apiPath';
import { AppealsSettingCard } from '../AppealsSettingCard';
import {
    changedCount, checklistProgress, levelCards, levelHeading, modConfigOf, moderatorRoles, moduleStatuses,
    type AttentionRow, type ChecklistItem, type GoTo, type ModRoleRow, type ModeratorRole, type ModuleStatus,
} from './safetyLogic';
import { InlineError, RadioCards, RowCard, Skeleton, type SafetyCtx } from './parts';
import { useTextChannels } from './useSafety';
import { RETENTION_DAYS } from '../audit/auditModel';
import * as i18n from '../../../i18n';

/** The Safety home's cards, top to bottom (SPEC 5.1). Presentational: every action is a callback the root wires. */

// ── Lockdown banner ─────────────────────────────────────────────────────────────────────────────

export const EXTEND_OPTIONS: Array<{ minutes: number; label: string }> = [
    { minutes: 30, get label() { return i18n.t('30 more minutes'); } }, { minutes: 60, get label() { return i18n.t('1 more hour'); } }, { minutes: 360, get label() { return i18n.t('6 more hours'); } },
];

export function LockdownBanner({ until, auto, staffOnly, onEnd, onExtend }: {
    until: string | null; auto: boolean; staffOnly?: boolean; onEnd?: () => void; onExtend?: (minutes: number) => void | Promise<void>;
}) {
    const t = until ? Date.parse(until) : NaN;
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const ref = useRef<HTMLButtonElement>(null);
    // A lockdown with no end ("until I end it") has nothing to extend.
    const canExtend = !!onExtend && !Number.isNaN(t);
    const extend = async (minutes: number) => {
        setOpen(false); setBusy(true);
        try { await onExtend?.(minutes); } finally { setBusy(false); }
    };
    const actions = (onEnd || canExtend) ? (
        <>
            {canExtend && (
                <>
                    <button ref={ref} type="button" className="ms-btn is-sm" disabled={busy} onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open} data-testid="extend-lockdown">{(busy ? i18n.t('Extending…') : i18n.t('Extend…'))}</button>
                    <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={ref} align="end" label={i18n.t('Extend the lockdown')} focusFirst contentWidth={200}>
                        {EXTEND_OPTIONS.map(o => <ClMenuItem key={o.minutes} role="menuitem" onSelect={() => void extend(o.minutes)}>{o.label}</ClMenuItem>)}
                    </ClMenu>
                </>
            )}
            {onEnd && <ClButton size="sm" variant="danger" onClick={onEnd}>{i18n.t('End lockdown')}</ClButton>}
        </>
    ) : undefined;
    return (
        <KitNote tone="blocked" action={actions}>
            <span role="status" data-testid="lockdown-banner">
                <strong><Lock size={13} aria-hidden="true" className="ms-inline-ico" /> {' '}{i18n.t('This server is in lockdown.')}</strong>{' '}{i18n.t('{value}{value2}{value3}', { value: Number.isNaN(t) ? 'It lasts until a moderator ends it.' : `It ends at ${formatClock(t)}.`, value2: staffOnly ? ' Only staff can chat.' : '', value3: auto ? ' Raid protection started it automatically.' : '' })}
            </span>
        </KitNote>
    );
}

// ── Finish setting up ───────────────────────────────────────────────────────────────────────────

export function ChecklistCard({ items, onGo, onHide }: { items: ChecklistItem[]; onGo: (g: GoTo) => void; onHide: () => void }) {
    const p = checklistProgress(items);
    return (
        <section className="ms-card ms-check" aria-labelledby="ms-check-h" data-testid="safety-checklist">
            <div className="ms-card-head">
                <h3 id="ms-check-h" className="ms-card-h">{i18n.t('Finish setting up')}</h3>
                <span className="ms-muted">{i18n.t('{done} of {total} done', { done: p.done, total: p.total })}</span>
                <button type="button" className="mk-link ms-push" onClick={onHide}>{i18n.t('Hide')}</button>
            </div>
            <div className="ms-meter" role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-label={i18n.t('Setup progress')}><span style={{ width: `${p.pct}%` }} /></div>
            <ul className="ms-pills">
                {items.map(i => (
                    <li key={i.id}>
                        <button type="button" className={`ms-pill${i.done ? ' is-done' : ''}`} onClick={() => onGo(i.go)} aria-label={(i.done ? i18n.t('{iLabel}, done', { iLabel: i.label }) : i18n.t('{iLabel}', { iLabel: i.label }))}>
                            {i.done ? <Check size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}{i.label}
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function SetupCard({ onStart, onSkip, busy }: { onStart: () => void; onSkip: () => void; busy: boolean }) {
    return (
        <section className="ms-card ms-setup" data-testid="safety-setup-card" aria-label={i18n.t('Set up safety')}>
            <div className="ms-card-head"><Wand2 size={16} aria-hidden="true" /><h3 className="ms-card-h">{i18n.t('Set up safety in 30 seconds')}</h3></div>
            <p className="ms-muted">{i18n.t('Answer a few plain questions and we’ll pick sensible protection. Until then your server keeps its current level.')}</p>
            <div className="ms-actions"><button type="button" className="ms-btn" onClick={onSkip} disabled={busy}>{i18n.t('Not now')}</button><button type="button" className="ms-btn is-primary" onClick={onStart} disabled={busy}>{i18n.t('Start')}</button></div>
        </section>
    );
}

// ── Needs attention ─────────────────────────────────────────────────────────────────────────────

export function NeedsAttentionCard({ rows, loading, error, onRetry, onGo, onDismiss }: {
    rows: AttentionRow[]; loading: boolean; error: boolean; onRetry: () => void; onGo: (g: GoTo) => void; onDismiss?: (id: string) => void;
}) {
    if (loading && rows.length === 0) return <section className="ms-card" aria-label={i18n.t('Needs attention')}><Skeleton rows={2} label={i18n.t('Checking what needs attention')} /></section>;
    if (error && rows.length === 0) {
        return <section className="ms-card is-attention" aria-label={i18n.t('Needs attention')}><p className="ms-muted" role="alert">{i18n.t('Could not check what needs attention.')}{' '}<button type="button" className="mk-link is-strong" onClick={onRetry}>{i18n.t('Retry')}</button></p></section>;
    }
    if (rows.length === 0) return null;
    return (
        <section className="ms-card is-attention" aria-labelledby="ms-na-h" data-testid="safety-attention">
            <div className="ms-card-head">
                <AlertTriangle size={16} aria-hidden="true" className="ms-glow" />
                <h3 id="ms-na-h" className="ms-card-h">{i18n.t('Needs attention')}</h3>
                <span className="mk-tag is-attention">{rows.length}</span>
            </div>
            <ul className="ms-na">
                {rows.map(r => (
                    <li key={r.id} className="ms-na-row" data-testid="attention-row">
                        <div className="ms-na-text"><strong>{r.title}</strong><span>{r.cause}</span></div>
                        {r.dismissible && onDismiss && <button type="button" className="ms-btn is-quiet is-sm" data-testid="attention-dismiss" onClick={() => onDismiss(r.id)}>{i18n.t('Not now')}</button>}
                        {r.fix && r.go && <button type="button" className="ms-btn is-sm" onClick={() => onGo(r.go!)}>{r.fix}</button>}
                    </li>
                ))}
            </ul>
        </section>
    );
}

// ── Protection level ────────────────────────────────────────────────────────────────────────────

export function LevelSection({ ctx, onChoose, onRunSetup, onReset }: {
    ctx: SafetyCtx; onChoose: (l: ProtectionLevel) => void; onRunSetup: () => void; onReset: () => void;
}) {
    const v = ctx.view;
    const copy = LEVEL_COPY[v.level];
    const cards = levelCards();
    const changed = changedCount(v.settings, v.presets[v.level]);
    return (
        <section className="ms-card" aria-labelledby="ms-level-h" data-testid="safety-level">
            <div className="ms-card-head">
                <h3 id="ms-level-h" className="ms-card-h">{i18n.t('Protection level')}</h3>
                <button type="button" className="ms-btn is-quiet is-sm ms-push" onClick={onRunSetup}><Wand2 size={13} aria-hidden="true" /> {' '}{i18n.t('Run safety setup')}</button>
            </div>
            <RadioCards<ProtectionLevel> label={i18n.t('Protection level')} value={v.level} onChange={onChoose} disabled={ctx.saving}
                options={cards.map(c => ({ value: c.level, title: c.label, body: c.blurb, tag: c.recommended ? 'Recommended' : undefined }))} />
            <div className="ms-ticks" aria-live="polite">
                <div className="ms-ticks-head">
                    <strong data-testid="level-heading">{levelHeading(v.level, v.custom)}</strong>
                    {v.custom && <button type="button" className="mk-link" onClick={onReset}><RotateCcw size={12} aria-hidden="true" /> {' '}{i18n.t('Reset to {copyLabel}', { copyLabel: copy.label })}</button>}
                </div>
                {v.custom && <p className="ms-muted" data-testid="level-changed">{(changed > 0 ? i18n.t('{changed, plural, one {One setting on the pages below differs from {copyLabel} (marked with a dot). {copyLabel} normally does this:} other {# settings on the pages below differ from {copyLabel} (marked with a dot). {copyLabel} normally does this:}}', { copyLabel: copy.label, changed }) : i18n.t('{copyLabel} normally does this:', { copyLabel: copy.label }))}</p>}
                <ul>{copy.bullets.map(b => <li key={b}><Check size={14} aria-hidden="true" />{b}</li>)}</ul>
            </div>
        </section>
    );
}

// ── Protections, grouped by the question they answer ────────────────────────────────────────────

const MODULE_ICON: Record<ModuleStatus['id'], React.ReactNode> = {
    join: <UsersRound size={16} />, spam: <MessageSquareWarning size={16} />, rogue: <ShieldAlert size={16} />, dm: <UserRoundX size={16} />,
};

function ModuleCardView({ m, onOpen }: { m: ModuleStatus; onOpen: (id: ModuleStatus['id']) => void }) {
    return (
        <section className={`mk-card is-${m.tone}`} aria-label={m.title} data-testid={`module-${m.id}`}>
            <header className="mk-card-head"><span className="mk-card-ico" aria-hidden="true">{MODULE_ICON[m.id]}</span><h4 className="mk-card-title">{m.title}</h4><span className={`mk-tag is-${m.tone}`}>{m.statusLabel}</span></header>
            <div className="mk-card-sum">{m.summary}</div>
            <button type="button" className="mk-link" onClick={() => onOpen(m.id)}>{(m.tone === 'off' ? i18n.t('Set up') : i18n.t('Change'))}<ChevronRight size={13} aria-hidden="true" /></button>
        </section>
    );
}

/** One home section: an eyebrow that names the question, then its cards. */
export function HomeSection({ id, title, hint, children, testId }: { id: string; title: string; hint?: string; children: React.ReactNode; testId?: string }) {
    return (
        <section aria-labelledby={id} className="ms-home-sec" data-testid={testId}>
            <div className="ms-home-sec-head">
                <h3 id={id} className="ms-eyebrow">{title}</h3>
                {hint && <p className="ms-home-sec-hint">{hint}</p>}
            </div>
            {children}
        </section>
    );
}

export function ModuleCards({ ctx, ids, onOpen, extra }: { ctx: SafetyCtx; ids: Array<ModuleStatus['id']>; onOpen: (m: ModuleStatus['id']) => void; extra?: React.ReactNode }) {
    const mods = moduleStatuses(ctx.view).filter(m => ids.includes(m.id));
    return <div className="ms-grid">{mods.map(m => <ModuleCardView key={m.id} m={m} onOpen={onOpen} />)}{extra}</div>;
}

/** "What gets filtered": message filters are not a server setting (they run on members' devices), so this card points at them honestly. */
export const FiltersLinkCard = ({ onGo }: { onGo: (g: GoTo) => void }) => (
    <section className="mk-card is-on" aria-label={i18n.t('Message filters')} data-testid="module-filters">
        <header className="mk-card-head"><span className="mk-card-ico" aria-hidden="true"><Filter size={16} /></span><h4 className="mk-card-title">{i18n.t('Words, links and files')}</h4><span className="mk-tag is-off">{i18n.t('On devices')}</span></header>
        <div className="mk-card-sum">{i18n.t('Slurs, invite links, risky files and your own word lists are checked on each member’s device, before sending and on arrival. Cipherline never reads messages.')}</div>
        <button type="button" className="mk-link" onClick={() => onGo({ kind: 'tab', tab: 'rules' })}>{i18n.t('Open Rules & filters')}<ChevronRight size={13} aria-hidden="true" /></button>
    </section>
);

// ── Undo and recovery ───────────────────────────────────────────────────────────────────────────

export function RecoveryRows({ onOpen }: { onOpen: (focus: 'channels' | 'snapshots') => void }) {
    return (
        <div className="ms-group ms-list">
            <div className="ms-list-row" data-testid="recover-channels">
                <div className="ms-list-text"><strong>{i18n.t('Recently deleted channels')}</strong><span>{i18n.t('Kept for 7 days, with their messages.')}</span></div>
                <button type="button" className="ms-btn is-sm" onClick={() => onOpen('channels')}><History size={14} aria-hidden="true" /> {' '}{i18n.t('Restore a channel…')}</button>
            </div>
            <div className="ms-list-row" data-testid="recover-snapshots">
                <div className="ms-list-text"><strong>{i18n.t('Server snapshots')}</strong><span>{i18n.t('The shape of your server (roles, channels, permissions), never messages.')}</span></div>
                <button type="button" className="ms-btn is-sm" onClick={() => onOpen('snapshots')}><Camera size={14} aria-hidden="true" /> {' '}{i18n.t('View snapshots…')}</button>
            </div>
        </div>
    );
}

// ── Who moderates ───────────────────────────────────────────────────────────────────────────────

/**
 * The roles that can moderate, with what each can do in words, so an owner sees at a glance that "Moderator" can (or cannot) act on a
 * call. Read-only: roles are edited in Roles. Loads the role list itself; a failed load says so and offers a retry.
 */
export function WhoModeratesCard({ ctx, onRoles, onCreateRole }: { ctx: SafetyCtx; onRoles?: () => void; onCreateRole: () => void }) {
    const [rows, setRows] = useState<ModeratorRole[] | null>(null);
    const [failed, setFailed] = useState(false);
    const load = useCallback(async () => {
        if (!ctx.token) return;
        setFailed(false);
        try {
            const r = await axios.get(apiUrl`/servers/${ctx.serverId}/roles`, { headers: { Authorization: `Bearer ${ctx.token}` } });
            setRows(moderatorRoles(Array.isArray(r.data) ? r.data as ModRoleRow[] : []));
        } catch { setFailed(true); }
    }, [ctx.serverId, ctx.token]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once per server
    useEffect(() => { void load(); }, [load]);
    const noCalls = (rows ?? []).filter(r => !r.calls && !r.everyone);
    return (
        <div className="ms-group ms-list" data-testid="safety-who-moderates">
            {failed ? <InlineError message={i18n.t('Could not load the roles.')} onRetry={() => void load()} />
                : rows === null ? <Skeleton rows={2} label={i18n.t('Loading moderator roles')} />
                    : rows.length === 0 ? (
                        <div className="ms-list-row">
                            <div className="ms-list-text"><strong>{i18n.t('No moderator role yet')}</strong><span>{i18n.t('Right now only you can moderate. A Moderator role can kick, time out, delete messages and handle calls, never change the server itself.')}</span></div>
                            <button type="button" className="ms-btn is-sm" onClick={onCreateRole}><Plus size={14} aria-hidden="true" /> {' '}{i18n.t('Make a Moderator role…')}</button>
                        </div>
                    ) : rows.map(r => (
                        <div key={r.id} className="ms-list-row" data-testid="who-moderates-row">
                            <div className="ms-list-text">
                                <strong>{r.everyone ? i18n.t('Everyone (@everyone)') : r.name}</strong>
                                <span className="ms-abilities">{r.abilities.map(a => <span key={a} className="mk-tag is-off">{a}</span>)}</span>
                                {r.everyone && <span className="ms-warn-text">{i18n.t('Every member can moderate. Take these permissions off @everyone in Roles.')}</span>}
                            </div>
                            {!r.admin && !r.calls && <span className="mk-tag is-attention" title={i18n.t('Cannot mute, move or disconnect people in calls')}>{i18n.t('No call controls')}</span>}
                        </div>
                    ))}
            {(rows?.length ?? 0) > 0 && (
                <div className="ms-list-foot">
                    <span className="ms-muted">{(noCalls.length ? i18n.t('{count, plural, one {One role can’t moderate calls. Give them “Moderate call media” and “Manage call members” in Roles.} other {# roles can’t moderate calls. Give them “Moderate call media” and “Manage call members” in Roles.}}', { count: noCalls.length }) : i18n.t('You give these roles to people yourself, in Roles.'))}</span>
                    {onRoles && <button type="button" className="mk-link" onClick={onRoles}>{i18n.t('Open Roles')}<ChevronRight size={13} aria-hidden="true" /></button>}
                </div>
            )}
        </div>
    );
}

// ── Logs & appeals ──────────────────────────────────────────────────────────────────────────────

/** Where moderation is written down, and whether members can appeal. The log channel is set up in Audit log -> Log channels. */
export function LogsAppealsCard({ ctx, myPermissions, onLogs }: { ctx: SafetyCtx; myPermissions?: bigint; onLogs?: () => void }) {
    const { channels } = useTextChannels(ctx.serverId, ctx.token);
    const logs = modConfigOf(ctx.view).logs;
    const ch = logs.mod_log_channel_id ? channels?.find(c => c.channel_id === logs.mod_log_channel_id) ?? null : null;
    const status = !logs.mod_log_channel_id ? i18n.t('Not set up. Moderation is still in the Audit log, kept for {RETENTION_DAYS} days.', { RETENTION_DAYS })
        : channels === null ? i18n.t('Loading…') : ch ? i18n.t('Written to #{chName}, a channel only moderators should see.', { chName: ch.name }) : i18n.t('The log channel was deleted. Pick another.');
    return (
        <div className="ms-group" data-testid="safety-logs-appeals">
            <div className="ms-group-rows">
                <div className="mk-row" data-testid="logs-row">
                    <div className="mk-row-text"><span className="mk-row-label">{i18n.t('Moderation log channel')}</span><div className="mk-row-hint">{status}</div></div>
                    <div className="mk-row-ctl">{onLogs && <button type="button" className="ms-btn is-sm" onClick={onLogs}>{(logs.mod_log_channel_id ? i18n.t('Change…') : i18n.t('Set up…'))}</button>}</div>
                </div>
                <AppealsSettingCard serverId={ctx.serverId} token={ctx.token} myPermissions={myPermissions ?? 0n} isOwner={ctx.isOwner} embedded />
            </div>
        </div>
    );
}

export { RowCard };
