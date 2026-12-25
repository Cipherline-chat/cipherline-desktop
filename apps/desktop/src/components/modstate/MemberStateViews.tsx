/**
 * The member-facing states built from the ModState primitives (SPEC section 9.3). Each is a small presentational component fed by
 * the pure decision in utils/modState/composerState.ts and the words in utils/modState/copy.ts: one family, three tones, never red.
 *
 *   ComposerStateBar    timeout / hold / paused / update: takes the composer's place
 *   SlowmodeHint        a live composer's hint with the Send ring (slowmode)
 *   BlockedHint         a live composer's hint when a server rule stops the draft
 *   RulesGateCard       "Before you chat in X": the rules with the agree button (join flow)
 *   RulesGateLine       one line where the composer goes, opening the Server guide's rules
 *   TimelineNotices     private cards: timeout start / end, hold, warning
 *   LockdownBanner      the lockdown strip
 *   RemovedServerPage   kicked / banned: replaces the server pane
 *   RulesDialog         the server's rules, from the "Rules" button
 *
 * UX only. The server is the gate for everything; none of these grants or refuses anything.
 */
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen, Check, Clock, DoorClosed, DoorOpen, Download, Ban, Home as HomeIcon, Hourglass, Lock, Shield, Timer, Bell, MailCheck, Users, Link2, ShieldCheck, Trash2 } from 'lucide-react';
import { ClModal } from '../cl';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../dialog/DialogFrame';
import { useCountdown } from '../../hooks/useCountdown';
import { formatLeft, formatWhen, formatDayTime, ringElapsed } from '../../utils/modState/formatUntil';
import * as copy from '../../utils/modState/copy';
import { banAppealStillApplies } from '../../utils/modState/memberState';
import type { ComposerState } from '../../utils/modState/composerState';
import type { TimelineNotice } from '../../utils/modState/memberStateStore';
import type { RemovedInfo } from '../../utils/modState/memberStateStore';
import type { JoinView } from '../../utils/modState/joinStates';
import { AppealSheet } from './AppealSheet';
import {
    ModStateBanner, ModStateBar, ModStateButton, ModStateFacts, ModStateHint, ModStateLeft, ModStateNotice, ModStatePage, ModStateQuote,
    ModStateRules, ModStateSeal, ModStateSteps,
} from './ModState';
import * as i18n from '../../i18n';

const ICON = 18;

/** Renders **bold** segments (the copy marks emphasis with double asterisks; never raw HTML). */
export function Strong({ text }: { text: string }) {
    return <>{text.split('**').map((seg, i) => (i % 2 ? <strong key={i}>{seg}</strong> : <span key={i}>{seg}</span>))}</>;
}

export interface BarActions { onRules?: () => void; onUpdate?: () => void }

/** Timeout / hold / paused / update, in the composer's place. `total` drains the ring (the length of this pause, when known). */
export function ComposerStateBar({ state, channelName, appChat, totalMs, actions, onTimerDone, serverId, serverName }: {
    state: Extract<ComposerState, { kind: 'timeout' | 'hold' | 'lockdown' | 'paused' | 'update' }>;
    channelName: string;
    /** The channel is an app's own chat: it is named "X chat", never "#X". */
    appChat?: boolean;
    /** Which server this bar is for, so "Appeal…" on a timeout can name the case. */
    serverId?: string | null;
    serverName?: string;
    totalMs?: number;
    actions: BarActions;
    onTimerDone?: () => void;
}) {
    const until = state.kind === 'timeout' ? state.until : state.kind === 'paused' ? state.until : state.kind === 'hold' ? state.until : state.kind === 'lockdown' ? state.until : null;
    const c = useCountdown(until, onTimerDone);
    const rules = actions.onRules ? <ModStateButton onClick={actions.onRules}><BookOpen size={14} aria-hidden="true" /> {' '}{i18n.t('Rules')}</ModStateButton> : null;

    if (state.kind === 'update') {
        return (
            <ModStateBar tone="info" icon={<Download size={ICON} />} title={copy.UPDATE_TITLE} testId="ms-bar-update"
                actions={<ModStateButton primary onClick={actions.onUpdate}><Download size={14} aria-hidden="true" /> {' '}{i18n.t('Update now')}</ModStateButton>}>
                {copy.updateLead(channelName, appChat)}
            </ModStateBar>
        );
    }
    if (state.kind === 'hold') {
        const lockdown = state.hold === 'quarantine';
        return (
            <ModStateBar icon={<Hourglass size={ICON} />} title={lockdown ? copy.QUARANTINE_TITLE : copy.HOLD_TITLE} testId="ms-bar-hold" actions={rules}>
                {lockdown ? copy.quarantineLead(state.until, c.now) : copy.HOLD_LEAD}
            </ModStateBar>
        );
    }
    if (state.kind === 'lockdown') {
        return (
            <ModStateBar tone="lockdown" icon={<Lock size={ICON} />} title={copy.LOCKDOWN_STAFF_ONLY_TITLE} testId="ms-bar-lockdown" actions={rules}>
                {copy.lockdownStaffOnlyLead(serverName ?? 'This server', state.until, c.now)}
            </ModStateBar>
        );
    }
    if (state.kind === 'paused' && state.lockdown) {
        return (
            <ModStateBar tone="lockdown" icon={<Lock size={ICON} />} title={copy.lockdownChatTitle(serverName ?? 'This server')} testId="ms-bar-paused" actions={rules}>
                {copy.lockdownChatLead(state.until, c.now)}
            </ModStateBar>
        );
    }
    if (state.kind === 'paused') {
        return (
            <ModStateBar icon={<Lock size={ICON} />} title={copy.pausedTitle(channelName, appChat)} testId="ms-bar-paused" actions={rules}>
                {copy.pausedLead(state.until, c.now, state.note, state.by)}
            </ModStateBar>
        );
    }
    // timeout: the ONE place a timeout is said in the chat (owner's UX round 2026-12-02, mark 25), so it carries the moderators' reason
    // that the in-chat card used to show.
    const ring = totalMs ? { leftMs: c.leftMs, totalMs } : undefined;
    return (
        <ModStateBar icon={<Clock size={ICON} />} title={copy.TIMEOUT_TITLE} testId="ms-bar-timeout" ring={ring} actions={<>{rules}<AppealButton appealable={state.appealable} serverId={serverId} serverName={serverName} caseNumber={state.caseNumber} /></>}>
            {i18n.tx('Until <span>{until}</span> ·', { until: formatWhen(state.until, c.now) }, { span: (chunks) => <span className="ms-when">{chunks}</span> })}{' '}<ModStateLeft leftMs={c.leftMs} /> {' '}{i18n.t('left. {TIMEOUT_LEAD}', { TIMEOUT_LEAD: copy.TIMEOUT_LEAD })}
            {state.reasonPublic && <span className="ms-bar__why" title={state.reasonPublic} data-testid="ms-bar-reason">{copy.REASON_LABEL}: {state.reasonPublic}</span>}
        </ModStateBar>
    );
}

/**
 * "Appeal…": opens the appeal sheet (components/modstate/AppealSheet.tsx) for ONE case. Shown only when the server says the case is appealable
 * and we know which server and case it is. The sheet itself loads the live state (already sent, decided, cooling down), so the button can stay
 * simple. Works for a banned member too: the sheet needs the case, never the server's channels.
 */
export function AppealButton({ appealable, serverId, serverName, caseNumber }: { appealable: boolean; serverId?: string | null; serverName?: string; caseNumber?: number | null }) {
    const [open, setOpen] = useState(false);
    if (!appealable || !serverId || caseNumber == null) return null;
    return (
        <>
            <ModStateButton onClick={() => setOpen(true)} tooltip={copy.APPEAL_BUTTON_TIP}>{copy.APPEAL_BUTTON}</ModStateButton>
            {open && <AppealSheet open onClose={() => setOpen(false)} serverId={serverId} serverName={serverName ?? 'this server'} caseNumber={caseNumber} />}
        </>
    );
}

/**
 * "See their answer" on an appeal decision in Home: opens the same appeal sheet, which shows the decision and the moderators' private answer
 * (opened on this device). The decision row used to have only "Got it", and the only way to the answer was the old timeout row's "Appeal…".
 */
export function AppealDecisionButton({ serverId, serverName, caseNumber }: { serverId?: string | null; serverName?: string; caseNumber?: number | null }) {
    const [open, setOpen] = useState(false);
    if (!serverId || caseNumber == null) return null;
    return (
        <>
            <ModStateButton onClick={() => setOpen(true)}>{copy.APPEAL_SEE_ANSWER}</ModStateButton>
            {open && <AppealSheet open onClose={() => setOpen(false)} serverId={serverId} serverName={serverName ?? 'this server'} caseNumber={caseNumber} />}
        </>
    );
}

/** The live composer's hint for slowmode: "Slowmode is on in #general. You can send again in 12 s. Your message stays here." */
export function SlowmodeHint({ channelName, appChat, leftMs }: { channelName: string; appChat?: boolean; leftMs: number }) {
    const t = copy.slowmodeHint(channelName, formatLeft(leftMs), appChat); // the lead sentence; the live figure below ticks silently
    return (
        <ModStateHint icon={<Timer size={16} aria-hidden="true" />} testId="ms-hint-slowmode">
            <b>{t.lead}</b> <span className="ms-hint__tail">{i18n.t('You can send again in')}{' '}<ModStateLeft leftMs={leftMs} />{i18n.t('. Your message stays here.')}</span>
        </ModStateHint>
    );
}

/** The Send button's slowmode ring: drains over the slowmode window and shows the seconds left. Decorative ring, the number is text. */
export function SendRing({ leftMs, totalMs }: { leftMs: number; totalMs: number }) {
    const C = 2 * Math.PI * 12;
    return (
        <span className="ms ms-send-ring" role="timer" aria-live="off" aria-label={i18n.t('Send available in {ceil} seconds', { ceil: Math.ceil(leftMs / 1000) })} data-testid="ms-send-ring">
            <svg viewBox="0 0 30 30" aria-hidden="true" focusable="false">
                <circle className="trk" cx="15" cy="15" r="12" />
                <circle className="val" cx="15" cy="15" r="12" strokeDasharray={C} strokeDashoffset={C * ringElapsed(leftMs, totalMs)} />
            </svg>
            <b>{Math.ceil(leftMs / 1000)}</b>
        </span>
    );
}

/** A server rule stops the draft: the sentence, the moderators' own note (already in `text`), and "Your message stays here". */
export function BlockedHint({ text, onWhy }: { text: string; onWhy?: () => void }) {
    return (
        <ModStateHint icon={<Shield size={16} aria-hidden="true" />} testId="ms-hint-blocked"
            aside={onWhy ? <button type="button" onClick={onWhy} style={{ background: 'none', border: 0, color: 'var(--cl-lume-text)', fontWeight: 800, cursor: 'pointer' }}>{i18n.t('Why?')}</button> : undefined}>
            <b>{text}</b> <span className="ms-hint__tail">{copy.blockedHintTail}</span>
        </ModStateHint>
    );
}

/** "Before you chat in X": the rules and the agree button, as one card. No longer docked under a channel (RulesGateLine is); kept for the join flow. */
export function RulesGateCard({ serverName, rules, changed, busy, error, onAccept }: {
    serverName: string; rules: Array<{ title: string; detail?: string }>; changed: boolean; busy: boolean; error: string | null; onAccept: () => void;
}) {
    return (
        <div className="ms ms-gate" data-tone="info" role="region" aria-label={i18n.t('Server rules')} data-testid="ms-rules-gate">
            <div className="ms-gate__h">
                <ModStateSeal icon={<BookOpen size={ICON} />} />
                <div><h3>{copy.rulesGateTitle(serverName, changed)}</h3><p>{copy.rulesGateLead(changed)}</p></div>
            </div>
            <div className="ms-gate__b">
                {rules.length > 0 ? <ModStateRules rules={rules} /> : <p style={{ color: 'var(--cl-muted)', fontSize: 13, margin: '0 0 8px' }}>{i18n.t('The moderators haven’t written any rules yet.')}</p>}
            </div>
            <div className="ms-gate__f">
                <span className="grow">{error ?? copy.RULES_GATE_FOOT}</span>
                <ModStateButton primary onClick={onAccept} disabled={busy}>{busy ? i18n.t('Saving…') : changed ? copy.RULES_ACCEPT_CHANGED : copy.RULES_ACCEPT}</ModStateButton>
            </div>
        </div>
    );
}

/**
 * The rules wait, said in ONE line where the composer goes (UX round 2026-12-02, screen 08): the rules themselves and the agree
 * button live on the Server guide page, which the button opens. The channel stays readable above it.
 *
 * Shaped like the message box it replaces (owner 2026-12-08, "why so much dead space"): the composer's pill, radius and height, a small
 * inline icon instead of the 38px tile, and the sentence and the button kept together in the middle instead of pushed to opposite
 * ends of a wide pane. A long translation wraps: the sentence centred over the button, never a squeezed column. The whole pill opens the guide on click; the button is the one
 * keyboard stop, so there is no nested button and screen readers hear one action.
 */
export function RulesGateLine({ changed, onOpen }: { changed: boolean; onOpen: () => void }) {
    return (
        <div className="ms-barwrap" data-testid="ms-rules-gate-line">
            <div className="ms ms-rulesline" data-tone="info" role="status" onClick={(e) => { if (!(e.target as HTMLElement).closest('button')) onOpen(); }}>
                <span className="ms-rulesline__msg"><BookOpen size={16} aria-hidden="true" /><span>{copy.rulesLineTitle(changed)}</span></span>
                <ModStateButton primary onClick={onOpen}>{copy.RULES_LINE_OPEN}</ModStateButton>
            </div>
        </div>
    );
}

/** The server's rules, from a "Rules" button: the standard Cipherline pop-up (owner's UX round 2026-12-02, mark 27). The list scrolls, the footer stays. */
export function RulesDialog({ open, onClose, serverName, rules }: { open: boolean; onClose: () => void; serverName: string; rules: Array<{ title: string; detail?: string }> }) {
    return (
        <ClModal open={open} onClose={onClose} width={520} label={i18n.t('{serverName} rules', { serverName })} cardClassName="dlg-card">
            <DialogHeader icon={<BookOpen size={ICON} />} title={i18n.t('{serverName} rules', { serverName })} />
            <DialogBody>
                {rules.length ? <ModStateRules rules={rules} /> : <DialogText>{i18n.t('The moderators haven’t written any rules yet.')}</DialogText>}
            </DialogBody>
            <DialogFooter hint={rules.length ? i18n.t('{count, plural, one {# rule} other {# rules}}', { count: rules.length }) : null}>
                <ModStateButton primary onClick={onClose}>{i18n.t('Close')}</ModStateButton>
            </DialogFooter>
        </ClModal>
    );
}

/** The lockdown strip: Wait tone (not Flash), the end time on the right. */
export function LockdownBanner({ serverName, until, now }: { serverName: string; until: number | null; now: number }) {
    return (
        <ModStateBanner icon={<Lock size={16} aria-hidden="true" />} right={copy.lockdownEnds(until, now)} testId="lockdown-banner">
            {copy.lockdownBanner(serverName)}
        </ModStateBanner>
    );
}

/** Private notices for the server on screen. "Dismiss" keeps the copy in Home. Newest at the bottom, nearest the composer. */
export function TimelineNotices({ notices, onDismiss, onRules }: { notices: readonly TimelineNotice[]; onDismiss: (id: string) => void; onRules?: () => void }) {
    const box = useRef<HTMLDivElement | null>(null);
    const newest = notices.length ? notices[notices.length - 1].id : '';
    // Stacked cards must never push the first one under the header: the stack takes at most ~40% of the window height and scrolls inside,
    // kept on the newest card (nearest the composer). flexShrink 0 so the chat column cannot squeeze the cards instead.
    useEffect(() => { const el = box.current; if (el) el.scrollTop = el.scrollHeight; }, [newest, notices.length]);
    if (!notices.length) return null;
    // Several warnings in a row: only the newest is drawn in full (its count and "what happens next" are the current ones); the earlier
    // ones fold into one line above it. Four full cards used to fill the chat, each still saying "2 more mean a timeout" after the
    // timeout had started. "Got it" on the newest card clears the earlier ones too. Every warning stays listed in Home.
    const warns = notices.filter(n => n.kind === 'warn');
    const lastWarn = warns.length ? warns[warns.length - 1] : null;
    const earlier = warns.slice(0, -1);
    const dismissWarns = () => { for (const w of warns) onDismiss(w.id); };
    return (
        <div ref={box} style={{ padding: '0 8px', display: 'grid', gap: 4, flexShrink: 0, maxHeight: 'min(40vh, 320px)', overflowY: 'auto', overscrollBehavior: 'contain' }} data-testid="ms-timeline">
            {notices.map(n => {
                if (n.kind === 'warn' && n !== lastWarn) return null;
                if (n === lastWarn && earlier.length) {
                    return (
                        <div key={n.id} style={{ display: 'grid', gap: 4 }}>
                            <div className="ms ms-tomb" role="status" data-testid="ms-notice-warn-earlier" style={{ padding: '2px 4px' }}>
                                <AlertCircle size={14} aria-hidden="true" />
                                {copy.earlierWarnings(earlier.length, earlier.map(w => w.caseNumber).filter((c): c is number => typeof c === 'number'))}
                            </div>
                            <TimelineCard n={n} onDismiss={dismissWarns} onRules={onRules} />
                        </div>
                    );
                }
                return <TimelineCard key={n.id} n={n} onDismiss={() => onDismiss(n.id)} onRules={onRules} />;
            })}
        </div>
    );
}

function TimelineCard({ n, onDismiss, onRules }: { n: TimelineNotice; onDismiss: () => void; onRules?: () => void }) {
    const now = n.at;
    const rulesBtn = onRules ? <ModStateButton onClick={onRules}><BookOpen size={14} aria-hidden="true" /> {' '}{i18n.t('Read the rules')}</ModStateButton> : null;
    if (n.kind === 'timeout_start' && n.until !== null) {
        return (
            <ModStateNotice icon={<Clock size={16} />} title={copy.timeoutNoticeTitle(n.until, now)} onDismiss={onDismiss} testId="ms-notice-timeout" actions={rulesBtn}>
                <div>{copy.TIMEOUT_NOTICE_BODY}</div>
                <ModStateQuote text={n.reasonPublic} />
            </ModStateNotice>
        );
    }
    if (n.kind === 'timeout_end') {
        return (
            <ModStateNotice tone="info" icon={<Check size={16} />} title={copy.TIMEOUT_END_TITLE} onDismiss={onDismiss} testId="ms-notice-timeout-end">
                <div>{copy.timeoutEndBody(n.serverName, n.at, n.at)}</div>
            </ModStateNotice>
        );
    }
    if (n.kind === 'hold') {
        return (
            <ModStateNotice icon={<Hourglass size={16} />} title={copy.holdNoticeTitle(n.serverName)} onDismiss={onDismiss} testId="ms-notice-hold" actions={rulesBtn}>
                <div>{copy.HOLD_NOTICE_BODY}</div>
            </ModStateNotice>
        );
    }
    if (n.kind === 'removed' && n.removed) {
        return (
            <div className="ms ms-tomb" role="status" data-testid="ms-notice-removed" style={{ padding: '2px 4px' }}>
                <Trash2 size={14} aria-hidden="true" />
                {n.removed.count === 1 ? copy.REMOVED_ONE : copy.removedMany(n.removed.count, n.removed.channelName, n.at, n.at, n.removed.appChat)}
                <span className="ms-tomb__only">{i18n.t('Only you see this')}</span>
                <button type="button" onClick={onDismiss} aria-label={i18n.t('Dismiss')} style={{ background: 'none', border: 0, color: 'var(--cl-faint)', cursor: 'pointer' }}>×</button>
            </div>
        );
    }
    const w = n.warn;
    const total = w ? w.open + (w.nextRemaining ?? 0) : 0;
    return (
        <ModStateNotice icon={<AlertCircle size={16} />} title={copy.warnTitle(n.serverName)} onDismiss={onDismiss} testId="ms-notice-warn"
            actions={<><ModStateButton primary onClick={onDismiss}>{copy.WARN_ACK}</ModStateButton>{rulesBtn}</>}>
            <ModStateQuote text={n.reasonPublic} />
            {w && (
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    {w.nextRemaining !== null && <ModStateSteps open={w.open} total={total} />}
                    <span><Strong text={copy.warnLadderLine(w.open, w.nextRemaining === null ? null : { remaining: w.nextRemaining, action: w.nextAction ?? '', count: total, withinDays: w.withinDays })} /></span>
                </div>
            )}
            <div className="ms-faint">{copy.warnExpiresLine(w?.expiresAt ?? null, n.caseNumber)}</div>
        </ModStateNotice>
    );
}

/** Kicked / banned: the page that replaces the server pane. Always says what happened, what still works, and what you can do. */
export function RemovedServerPage({ info, onHome, now: nowProp }: { info: RemovedInfo; onHome: () => void; now?: number }) {
    const [now] = useState(() => nowProp ?? Date.now());
    const ban = info.action === 'ban';
    const temp = ban && info.expiresAt !== null && info.expiresAt > now;
    const c = useCountdown(temp ? info.expiresAt : null);
    const rows: Array<[string, React.ReactNode]> = [
        ['Reason', info.reasonPublic ?? copy.NO_REASON_GIVEN.replace(/\.$/, '')],
        ...(ban ? [['Ends', info.expiresAt === null ? 'Doesn’t end on its own' : <>{formatDayTime(info.expiresAt, c.now)}<span className="sub">{i18n.t('in')}{' '}<ModStateLeft leftMs={c.leftMs} className="" /></span></>] as [string, React.ReactNode]] : []),
        ...(!ban ? [['When', formatDayTime(info.at, c.now)] as [string, React.ReactNode], ['If you rejoin', copy.REJOIN_FRESH] as [string, React.ReactNode]] : []),
        ...(info.caseNumber !== null ? [['Case', `#${info.caseNumber}`] as [string, React.ReactNode]] : []),
    ];
    return (
        <ModStatePage tone="closed" dim serverName={info.serverName} icon={ban ? <Ban size={24} /> : <DoorOpen size={24} />} testId="ms-removed-page"
            title={ban ? copy.bannedTitle(info.serverName, info.expiresAt, info.at) : copy.removedTitle(info.serverName)}
            lead={ban ? copy.bannedLead(info.expiresAt, c.now, banAppealStillApplies(info.appealable, info.expiresAt, c.now)) : copy.REMOVED_LEAD}
            facts={<ModStateFacts rows={rows} />}
            actions={<>
                {ban && <AppealButton appealable={banAppealStillApplies(info.appealable, info.expiresAt, c.now)} serverId={info.serverId} serverName={info.serverName} caseNumber={info.caseNumber} />}
                <ModStateButton primary onClick={onHome}><HomeIcon size={14} aria-hidden="true" /> {' '}{i18n.t('Go to Home')}</ModStateButton>
            </>}
            foot={copy.PRIVATE_PAGE_FOOT} />
    );
}

/** The reminder the "too new" / "paused" join states offer ("Remind me then"): a local, private to-do; no server involved. */
export function RemindButton({ label, onRemind }: { label: string; onRemind: () => void }) {
    const [done, setDone] = useState(false);
    return (
        <ModStateButton primary disabled={done} onClick={() => { setDone(true); onRemind(); }}>
            <Bell size={14} aria-hidden="true" /> {done ? i18n.t('We’ll remind you') : label}
        </ModStateButton>
    );
}

const JOIN_ICON: Record<JoinView['icon'], React.ReactNode> = {
    ban: <Ban size={ICON} />, clock: <Clock size={ICON} />, mail: <MailCheck size={ICON} />, shield: <Shield size={ICON} />, users: <Users size={ICON} />, link: <Link2 size={ICON} />,
    door: <DoorClosed size={ICON} />,
};

/** The invite dialog's state row: a seal and one calm sentence (SPEC 9.3 rows 4c, 5a-5h, 7a). The caller renders the server card and the buttons. */
export function JoinStateCard({ view, testId = 'ms-join-state' }: { view: JoinView; testId?: string }) {
    return (
        <div className="ms ms-jstate" data-tone={view.tone === 'wait' ? '' : view.tone} role="status" data-testid={testId} data-code={view.code}>
            <ModStateSeal icon={JOIN_ICON[view.icon]} />
            <div><h3>{view.title}</h3><p>{view.body}</p></div>
        </div>
    );
}

/** "Checking you're human…": the puzzle is solved off the UI thread by the desktop app, so there is nothing to click. */
export function JoinPowCard({ slow }: { slow: boolean }) {
    return (
        <div className="ms ms-jstate" data-tone="info" role="status" data-testid="ms-join-pow">
            <ModStateSeal icon={<ShieldCheck size={ICON} />} spin />
            <div>
                <h3>{copy.JOIN_POW_TITLE}</h3>
                <p>{copy.JOIN_POW_BODY}</p>
                <div className="ms-pow" role="progressbar" aria-label={i18n.t('Checking')} aria-valuetext={i18n.t('Working')}><i /></div>
                <div className="ms-faint" style={{ marginTop: 6 }}>{slow ? copy.JOIN_POW_SLOW : i18n.t('Usually a few seconds.')}</div>
            </div>
        </div>
    );
}
