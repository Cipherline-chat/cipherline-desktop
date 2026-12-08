import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Hand, Trash2, Check, X, Undo2 } from 'lucide-react';
import { ClMenu, ClMenuItem, ClMenuSeparator, ClConfirm } from '../cl';
import { ageLabel } from '../../utils/modReports';
import { useModHistory } from '../server/moderate/useModHistory';
import { ACTION_LABEL } from '../server/moderate/moderateModel';
import { ItemAvatar } from './ModInboxParts';
import { actionsFor, automationLabel, automodStateCopy, automodStateOf, canDecideJoins, canViewAudit, type DetailAction, type InboxItem, type Names, type Viewer } from './modInboxModel';
import { trashHint } from './modInboxRows';
import type { JoinRequestRow } from '../../utils/safety';
import { AppealPane } from './AppealPane';
import { t } from '../../i18n';

const JOIN_REASON: Record<string, string> = {
    approval_required: 'The server asks every new member to be approved',
    lockdown: 'The server is in lockdown',
    gate_age: 'Account is newer than the server allows',
    gate_email: 'Email address not verified',
    join_check: 'A join check held them',
};

export interface DetailProps {
    item: InboxItem;
    viewer: Viewer;
    serverId: string;
    token: string | null;
    userId: string | null;
    narrow: boolean;
    busy: boolean;
    caseTick: number;
    avatarOf: (id: string | null) => string | null;
    onAct: (a: DetailAction) => void;
    onReopen: () => void;
    onResolve: () => void;
    onJump?: () => void;
    onOpenHistory?: (memberId: string) => void;
    onDecide: (id: string, d: 'approve' | 'deny') => void;
    onDecideAll: (d: 'approve' | 'deny') => Promise<void>;
    /** Appeals: who may lift what is decided by the API; these only decide which buttons to offer. */
    myPermissions?: bigint;
    isOwner?: boolean;
    onAppealDecided?: () => void;
    /** Names for the alert body (which automation sent it), and the way to open the report that started it. */
    names?: Names;
    onOpenReport?: (reportId: string) => void;
}

function headerOf(item: InboxItem): { title: string; meta: React.ReactNode } {
    const when = ageLabel(new Date(item.at).toISOString());
    switch (item.src.kind) {
        case 'report':
            return { title: item.sub.split(' · ')[0], meta: <><strong>{item.memberName ?? 'A member'}</strong>{item.channelName ? <> {' '}{t('in #{channelName}', { channelName: item.channelName })}</> : null} {' '}{t('{count, plural, one {· {when}} other {· {when} · # reports}}', { when, count: item.count })}</> };
        case 'automod':
            return { title: 'A server rule hid a message', meta: <>{item.channelName ? <>{t('in #{channelName} ·', { channelName: item.channelName })}{' '}</> : null}{when}</> };
        case 'join':
            return { title: item.title, meta: <>{t('Waiting since {ageLabel}', { ageLabel: ageLabel(new Date(Math.min(...item.src.requests.map(r => Date.parse(r.created_at) || item.at))).toISOString()) })}</> };
        case 'appeal':
            return { title: item.title, meta: <>{item.sub} · {when}</> };
        default:
            return { title: item.title, meta: <>{item.sub} · {when}</> };
    }
}

/** The member's recent moderation history (cases API, or the audit log): warnings, case links. */
const MemberCard: React.FC<{ item: InboxItem; serverId: string; token: string | null; viewer: Viewer; caseTick: number; avatarOf: (id: string | null) => string | null; onOpenHistory?: (id: string) => void }> = ({ item, serverId, token, viewer, caseTick, avatarOf, onOpenHistory }) => {
    const memberId = item.memberId as string;
    const hist = useModHistory(serverId, memberId, token, canViewAudit(viewer));
    // A case poke (`server:case`) means the list may have changed: refetch once per tick.
    const last = useRef(caseTick);
    const { retry } = hist;
    useEffect(() => { if (last.current !== caseTick) { last.current = caseTick; retry(); } }, [caseTick, retry]);
    const cases = hist.items.filter(i => i.caseNumber !== null).slice(0, 5);
    const warns = hist.items.filter(i => /warn/i.test(i.label)).length;
    return (
        <section className="mi-card" aria-label={t('About this member')}>
            <div className="mi-prof">
                <ItemAvatar item={item} token={token} avatarOf={avatarOf} large />
                <div>
                    <div className="mi-prof-name">{item.memberName ?? t('This member')}</div>
                    <div className="mi-prof-sub">
                        {hist.phase === 'loading' ? t('Loading their history…') : hist.phase === 'error' ? t('Could not load their history.') : hist.phase === 'unavailable' ? t('History is not available to you.') : hist.items.length ? t('{count, plural, one {# past moderation entry} other {# past moderation entries}}', { count: hist.items.length }) : t('No moderation history here.')}
                    </div>
                </div>
            </div>
            {hist.phase === 'error' && <button type="button" className="mi-link" onClick={hist.retry}>{t('Try again')}</button>}
            {hist.phase === 'ready' && hist.items.length > 0 && (
                <>
                    <div className="mi-chips">
                        {warns > 0 && <span className="mi-chip is-warn">{t('{warns, plural, one {# warning} other {# warnings}}', { warns })}</span>}
                        {cases.map(c => <span key={c.id} className="mi-chip"><span className="mi-case">{t('Case #{caseNumber}', { caseNumber: c.caseNumber })}</span></span>)}
                    </div>
                    <ul className="mi-hist">
                        {hist.items.slice(0, 4).map(h => <li key={h.id}><strong>{h.label}</strong><span>{h.by ?? t('A moderator')}</span></li>)}
                    </ul>
                </>
            )}
            {onOpenHistory && <button type="button" className="mi-link" onClick={() => onOpenHistory(memberId)}>{t('Full history')}{' '}<ChevronRight size={13} aria-hidden="true" /></button>}
        </section>
    );
};

const JoinPane: React.FC<{ requests: JoinRequestRow[]; canDecide: boolean; busy: boolean; onDecide: DetailProps['onDecide']; onDecideAll: DetailProps['onDecideAll'] }> = ({ requests, canDecide, busy, onDecide, onDecideAll }) => {
    const [bulk, setBulk] = useState<'approve' | 'deny' | null>(null);
    const [bulkBusy, setBulkBusy] = useState(false);
    return (
        <section className="mi-card" aria-label={t('People waiting to join')}>
            <p className="mi-card-k">{t('Waiting to join')}</p>
            <p className="is-muted">{t('They are not members yet and can see nothing in the server. You see their name and how old their account is, nothing more.')}</p>
            {canDecide && requests.length > 1 && (
                <div className="mi-bulk">
                    <button type="button" className="mi-btn is-primary is-sm" disabled={busy} onClick={() => setBulk('approve')}><Check size={14} aria-hidden="true" /> {' '}{t('Let all {count} in', { count: requests.length })}</button>
                    <button type="button" className="mi-btn is-quiet is-sm" disabled={busy} onClick={() => setBulk('deny')}>{t('Turn all down')}</button>
                </div>
            )}
            <ul className="mi-people">
                {requests.map(r => (
                    <li key={r.id} className="mi-person" data-testid="join-request-row">
                        <div className="mi-person-text">
                            <div className="mi-person-name">{r.username ?? t('Someone')}{r.discriminator ? <span className="mi-prof-sub"> #{String(r.discriminator).padStart(4, '0')}</span> : null}</div>
                            <div className="mi-person-why">
                                {JOIN_REASON[r.reason] ?? t('Waiting for approval')} {' '}{(r.email_verified ? t('· account made {ageLabel}', { ageLabel: ageLabel(r.account_created_at) }) : t('· account made {ageLabel} · email not verified', { ageLabel: ageLabel(r.account_created_at) }))}
                            </div>
                        </div>
                        {canDecide && (
                            <div className="mi-person-actions">
                                <button type="button" className="mi-btn is-primary is-sm" disabled={busy} onClick={() => onDecide(r.id, 'approve')}><Check size={14} aria-hidden="true" /> {' '}{t('Let in')}</button>
                                <button type="button" className="mi-btn is-sm" disabled={busy} onClick={() => onDecide(r.id, 'deny')}><X size={14} aria-hidden="true" /> {' '}{t('Turn down')}</button>
                            </div>
                        )}
                    </li>
                ))}
            </ul>
            <ClConfirm
                open={bulk !== null}
                onClose={() => { if (!bulkBusy) setBulk(null); }}
                onConfirm={() => { if (!bulk) return; setBulkBusy(true); void onDecideAll(bulk).finally(() => { setBulkBusy(false); setBulk(null); }); }}
                danger={bulk === 'deny'}
                loading={bulkBusy}
                title={bulk === 'approve' ? t('Let all {count} in?', { count: requests.length }) : t('Turn all {count} down?', { count: requests.length })}
                message={bulk === 'approve' ? t('Everyone in this list joins the server now.') : t('None of them will be let in. They can ask again with a new invite.')}
                confirmLabel={bulk === 'approve' ? t('Let all in') : t('Turn all down')}
            />
        </section>
    );
};

const BODY_COPY: Record<string, string> = {
    get honeypot_trip() { return t('Someone posted in the trap channel. The automatic action you set up already ran; this is here so you can review it.'); },
    get join_check() { return t('A join check held this person for review before they could join. They are waiting in Join requests.'); },
    get raid_detected() { return t('Lots of accounts joined within a minute. If this looks like a raid, lock the server down from the left.'); },
    get antinuke() { return t('A moderator went over one of the limits on risky actions. Protection responded as you configured it.'); },
    get automation_alert() { return t('An automation asked to tell moderators about this.'); },
    get lockdown_started() { return t('The server went into lockdown. Joins and chat are restricted as you set up. End it or extend it from Safety.'); },
    get flood() { return t('A member sent more messages in a short time than your flood rule allows. The server counts how often, never what was written.'); },
    get reaction_spam() { return t('A member reacted more often in a short time than your reaction rule allows. The server counts how often, never which reaction.'); },
};

const NO_NAMES: Names = { channel: () => null, member: () => null };

export const ModInboxDetail: React.FC<DetailProps> = (p) => {
    const { item, viewer } = p;
    const moreRef = useRef<HTMLSpanElement>(null);
    const [moreOpen, setMoreOpen] = useState(false);
    const { title, meta } = headerOf(item);
    const acts = actionsFor(item, viewer);
    const has = (a: DetailAction) => acts.includes(a);
    const rep = item.src.kind === 'report' ? item.src.report : null;
    const mine = !!rep && !!p.userId && rep.claimed_by === p.userId;
    const moreHasMod = has('kick') || has('ban') || has('case') || (item.kind === 'report' && !item.done);

    return (
        <div className="mi-detail" aria-label={t('Details')}>
            <header className="mi-d-head">
                <ItemAvatar item={item} token={p.token} avatarOf={p.avatarOf} large />
                <div className="mi-d-head-text">
                    <h3 className="mi-d-title">{title}</h3>
                    <p className="mi-d-meta">{meta}</p>
                </div>
                {rep && !item.done && has('claim') && (
                    mine
                        ? <button type="button" className="mi-btn is-sm" disabled={p.busy} onClick={() => p.onAct('claim')}><Undo2 size={14} aria-hidden="true" /> {' '}{t('Release')}</button>
                        : <button type="button" className="mi-btn is-sm" disabled={p.busy} onClick={() => p.onAct('claim')} title={t('Tell other moderators you are handling this')}><Hand size={14} aria-hidden="true" /> {(rep.claimed_by ? t('Take over') : t('I\'m on it'))}</button>
                )}
                {rep && item.done && <button type="button" className="mi-btn is-sm" disabled={p.busy} onClick={p.onReopen}>{t('Reopen')}</button>}
            </header>

            <div className="mi-d-scroll">
                <div className="mi-d-inner">
                    {item.src.kind === 'report' && (
                        <section className="mi-card" aria-label={t('The report')}>
                            <p className="mi-card-k">{t('What was reported')}</p>
                            <p>{t('{count, plural, one {{value1}.} other {{value1}, reported by # people.}}', { value1: item.sub.split(' · ')[0], count: item.count })}</p>
                            {item.messageId
                                ? <p className="is-muted">{t('You see which message and why, never who reported it. The message text is not stored on Cipherline\'s servers: read it in the channel.')}</p>
                                : <p className="is-muted">{t('A report about this member, not one message. You see who and why, never who reported it.')}</p>}
                            {p.onJump && item.channelId && <button type="button" className="mi-link" onClick={p.onJump}>{t('Open #')}{item.channelName ?? t('the channel')} <ChevronRight size={13} aria-hidden="true" /></button>}
                        </section>
                    )}
                    {item.src.kind === 'automod' && (
                        <section className="mi-card" aria-label={t('The filter alert')}>
                            <p className="mi-card-k">{t('Hidden by a server rule')}</p>
                            <p>{t('{flags, plural, one {A member\'s app hid a message in this channel under one of your rules.} other {# members\' apps hid a message in this channel under one of your rules.}}', { flags: item.src.alert.flags })}</p>
                            {automodStateOf(item.src.alert) && <p data-automod-state={automodStateOf(item.src.alert)!}>{automodStateCopy(automodStateOf(item.src.alert)!).line}</p>}
                            <p className="is-muted">{t('Rules run on members\' devices, so Cipherline never sees the rule or the text. Read the message in the channel before you act.')}</p>
                            {p.onJump && item.channelId && <button type="button" className="mi-link" onClick={p.onJump}>{t('Open #')}{item.channelName ?? t('the channel')} <ChevronRight size={13} aria-hidden="true" /></button>}
                        </section>
                    )}
                    {item.src.kind === 'safety' && (
                        <section className="mi-card" aria-label={t('The alert')}>
                            <p className="mi-card-k">{t('Safety alert')}</p>
                            <p>{item.src.alert.kind === 'automation_alert'
                                ? (item.src.alert.reportId ? t('{automationLabel} asked to tell moderators about this, after a report was filed.', { automationLabel: automationLabel(item.src.alert, p.names ?? NO_NAMES) }) : t('{automationLabel} asked to tell moderators about this.', { automationLabel: automationLabel(item.src.alert, p.names ?? NO_NAMES) }))
                                : BODY_COPY[item.src.alert.kind] ?? t('Something needs a look.')}</p>
                            {item.src.alert.kind === 'automation_alert' && item.src.alert.reportId && p.onOpenReport && (
                                <button type="button" className="mi-link" onClick={() => p.onOpenReport?.((item.src as { alert: { reportId: string } }).alert.reportId)}>{t('Open that report')}{' '}<ChevronRight size={13} aria-hidden="true" /></button>
                            )}
                            <p className="is-muted">{t('Safety alerts are kept for 30 days, so they are still here after a restart. Mark one done when you have dealt with it.')}</p>
                        </section>
                    )}
                    {item.src.kind === 'appeal' && (
                        <AppealPane row={item.src.appeal} serverId={p.serverId} token={p.token} perms={p.myPermissions ?? 0n} isOwner={p.isOwner === true} onDecided={() => p.onAppealDecided?.()} />
                    )}
                    {item.src.kind === 'join' && <JoinPane requests={item.src.requests} canDecide={canDecideJoins(viewer)} busy={p.busy} onDecide={p.onDecide} onDecideAll={p.onDecideAll} />}
                    {item.memberId && <MemberCard item={item} serverId={p.serverId} token={p.token} viewer={viewer} caseTick={p.caseTick} avatarOf={p.avatarOf} onOpenHistory={p.onOpenHistory} />}
                </div>
            </div>

            {item.kind !== 'join' && !item.done && acts.length > 0 && (
                <div className="mi-bar" role="toolbar" aria-label={t('Actions')}>
                    {has('dismiss') && <button type="button" className="mi-btn is-quiet" disabled={p.busy} onClick={() => p.onAct('dismiss')} title={t('Dismiss: {item} (E)', { item: trashHint(item).toLowerCase() })}>{t('Dismiss')}</button>}
                    {/* The REPORTED MESSAGE, for every member, behind a confirm. Worded so it cannot be mistaken for the row's Delete (= Done). */}
                    {has('delete') && <button type="button" className="mi-btn is-danger" disabled={p.busy} onClick={() => p.onAct('delete')} title={t('Delete the reported message for every member (D)')}><Trash2 size={14} aria-hidden="true" /> {' '}{t('Delete message for everyone')}</button>}
                    <span className="mi-bar-spacer" />
                    {!p.narrow && has('warn') && <button type="button" className="mi-btn" disabled={p.busy} onClick={() => p.onAct('warn')} title={t('Warn (W)')}>{t('Warn')}</button>}
                    {!p.narrow && has('timeout') && <button type="button" className="mi-btn" disabled={p.busy} onClick={() => p.onAct('timeout')} title={t('Time out (T)')}>{t('Time out')}</button>}
                    {moreHasMod || (p.narrow && (has('warn') || has('timeout'))) ? (
                        <span ref={moreRef} style={{ display: 'inline-flex' }}>
                            <button type="button" className="mi-btn" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)}>
                                {(p.narrow ? t('Moderate') : t('More'))} <ChevronDown size={14} aria-hidden="true" />
                            </button>
                        </span>
                    ) : null}
                    <ClMenu open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreRef} align="end" label={t('More actions')} focusFirst contentWidth={236}>
                        {p.narrow && has('warn') && <ClMenuItem trailing="W" onSelect={() => { setMoreOpen(false); p.onAct('warn'); }}>{t('Warn…')}</ClMenuItem>}
                        {p.narrow && has('timeout') && <ClMenuItem trailing="T" onSelect={() => { setMoreOpen(false); p.onAct('timeout'); }}>{t('Time out…')}</ClMenuItem>}
                        {has('kick') && <ClMenuItem danger onSelect={() => { setMoreOpen(false); p.onAct('kick'); }}>{ACTION_LABEL.kick} {item.memberName ?? 'member'}…</ClMenuItem>}
                        {has('ban') && <ClMenuItem danger trailing="B" onSelect={() => { setMoreOpen(false); p.onAct('ban'); }}>{ACTION_LABEL.ban} {item.memberName ?? 'member'}…</ClMenuItem>}
                        {(has('kick') || has('ban') || (p.narrow && (has('warn') || has('timeout')))) && (has('case') || (item.kind === 'report' && !item.done)) && <ClMenuSeparator />}
                        {item.kind === 'report' && !item.done && <ClMenuItem onSelect={() => { setMoreOpen(false); p.onResolve(); }}>{t('Mark resolved')}</ClMenuItem>}
                        {has('case') && p.onOpenHistory && <ClMenuItem trailing="C" onSelect={() => { setMoreOpen(false); p.onAct('case'); }}>{t('Open their history')}</ClMenuItem>}
                    </ClMenu>
                </div>
            )}
        </div>
    );
};
