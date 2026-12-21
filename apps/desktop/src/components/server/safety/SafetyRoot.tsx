import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Inbox, Lock, Unlock } from 'lucide-react';
import { Permissions } from '@cipherline/shared';
import { ClConfirm } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import secureLocalStore from '../../../utils/secureLocalStore';
import { apiUrl } from '../../../utils/apiPath';
import { LEVEL_COPY, type ProtectionLevel, type SafetyView } from '../../../utils/safety';
import { KitNote, PageHeader } from '../kit/ModKit';
import { undoToast } from '../kit/sentence';
import { StartLockdownDialog, EndLockdownDialog } from '../LockdownDialog';
import { SafetyWizard } from '../SafetyWizard';
import {
    ChecklistCard, FiltersLinkCard, HomeSection, LevelSection, LockdownBanner, LogsAppealsCard, ModuleCards, NeedsAttentionCard, RecoveryRows, SetupCard, WhoModeratesCard,
} from './HomeParts';
import { JoinChecksPage } from './JoinChecksPage';
import { SpamRaidsPage } from './SpamRaidsPage';
import { DmPage, RecoveryPage, RoguePage } from './SmallPages';
import { BanSyncEntry, BanSyncPage } from './BanSyncPage';
import { HelpButton, Skeleton, InlineError, type SafetyCtx } from './parts';
import { SAFETY_HELP } from './safetyHelp';
import {
    PAGE_TITLE, SAFETY_SECTION_HEADING, attentionRows, checklistHiddenKey, checklistItems, checklistVisible, getPath, ladderNoteLines, levelChangeNeedsConfirm, modWarnings, nestPath,
    type GoTo, type SafetyPage, type SafetyTabId, type SafetyTarget, type WizardStepId,
} from './safetyLogic';
import { errText, useSafety } from './useSafety';
import { useLockdownShortcut } from './useLockdownShortcut';
import { WarningsCard } from './WarningsCard';
import { ProtectedRolesCard, ReasonsCard } from './ModToolsCards';
import { t } from '../../../i18n';

/**
 * Server Settings -> Safety (SPEC 5.1 to 5.3). The home is one screen, top to bottom: header (Lock down / End lockdown, Mod inbox, help),
 * lockdown banner, Finish setting up, Needs attention, Protection level, then one section per question (Who can join, What gets filtered,
 * If something goes wrong, Who moderates, Logs & appeals; owner's order, 2026-11-28). There is no Advanced fold any more: each
 * setting lives on exactly one sub-page, which opens with a back chevron; the sidebar keeps Safety highlighted because the page state lives here.
 *
 * Every save shows what the SERVER answered (the response replaces the view; the toast quotes it) and offers Undo for 10 seconds,
 * except turning protection Off, which asks first. UX only: the API enforces every permission. A moderator without Manage Server
 * gets the header, Needs attention and the lockdown (the settings read answers 403 for them).
 */
export interface SafetyTabProps {
    server: { server_id: string; name: string; owner_user_id?: string };
    token: string | null;
    userId?: string | null;
    isAdmin?: boolean;
    myPermissions?: bigint;
    modInboxCount?: number;
    onOpenModInbox?: () => void;
    onGoToTab?: (tab: SafetyTabId) => void;
    /** "Recommended: turn on the slur filter": whether to show the row (the host owns the state: it also drives the nav badge), what "Not now" does, and the one-click way to Rules & filters. */
    slurPrompt?: { show: boolean; dismiss: () => void; open: () => void };
    /** Settings search: open this sub-page, or scroll this home section into view. A new `nonce` asks again. */
    target?: { to: SafetyTarget; nonce: number };
}

const LOCKDOWN_BITS = Permissions.MANAGE_SERVER | Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.ADMINISTRATOR;

export function SafetyRoot({ server, token, userId = null, myPermissions, modInboxCount = 0, onOpenModInbox, onGoToTab, slurPrompt, target }: SafetyTabProps) {
    const toast = useToast();
    const s = useSafety(server.server_id, token);
    const { view, mode } = s;
    const [page, setPage] = useState<SafetyPage>(target && !(target.to in SAFETY_SECTION_HEADING) ? (target.to as SafetyPage) : 'home');
    // A section target waits here until the home page has drawn it (the settings may still be loading when the request arrives).
    const settleTimer = useRef<number | undefined>(undefined);
    const [scrollTo, setScrollTo] = useState<string | null>(target && target.to in SAFETY_SECTION_HEADING ? SAFETY_SECTION_HEADING[target.to as keyof typeof SAFETY_SECTION_HEADING] : null);
    useEffect(() => {
        if (!target) return;
        const heading = target.to in SAFETY_SECTION_HEADING ? SAFETY_SECTION_HEADING[target.to as keyof typeof SAFETY_SECTION_HEADING] : null;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- follows an explicit request from settings search
        setPage(heading ? 'home' : (target.to as SafetyPage));
        setScrollTo(heading);
    }, [target]);
    const [startOpen, setStartOpen] = useState(false);
    const [endOpen, setEndOpen] = useState(false);
    const [wizard, setWizard] = useState<{ startAt?: WizardStepId } | null>(null);
    const [pendingLevel, setPendingLevel] = useState<ProtectionLevel | null>(null);
    const [keepOverrides, setKeepOverrides] = useState(false);
    const [hidden, setHidden] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const isOwner = !!userId && (view?.owner_user_id ?? server.owner_user_id) === userId;
    const hiddenKey = userId ? checklistHiddenKey(userId, server.server_id) : null;

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the flag lives in the encrypted store, read once per account and server
        if (!hiddenKey) { setHidden(false); return; }
        try { setHidden(secureLocalStore.getItem(hiddenKey) === '1'); } catch { setHidden(false); }
    }, [hiddenKey]);
    const hideChecklist = () => {
        setHidden(true);
        if (userId) { try { secureLocalStore.setItem(`cipherline_safety_checklist_hidden_${userId}_${server.server_id}`, '1'); } catch { /* not hydrated: hidden for this session only */ } }
    };

    // A new page starts at its top: the pane keeps its scroll position when only the content swaps.
    useEffect(() => {
        for (let el: HTMLElement | null = rootRef.current; el; el = el.parentElement) {
            if (el.scrollHeight > el.clientHeight && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) { el.scrollTop = 0; break; }
        }
    }, [page]);
    // A search target's section, AFTER the reset above (effects run in order; before it, the reset would undo the jump).
    useEffect(() => {
        if (!scrollTo || mode === 'loading' || page !== 'home') return;
        const el = document.getElementById(scrollTo);
        if (!el) return;
        // Instant, not smooth: the jump comes right after a click in the search list, and a focus move or a card finishing
        // loading would cut a smooth scroll short halfway down the page.
        el.scrollIntoView?.({ block: 'start' });
        // Cards above it (needs attention, ban sync) can finish loading a moment later and push it down: look once more.
        settleTimer.current = window.setTimeout(() => document.getElementById(scrollTo)?.scrollIntoView?.({ block: 'start' }), 700);
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot: the section is on screen now
        setScrollTo(null);
    }, [scrollTo, mode, page]);
    useEffect(() => () => window.clearTimeout(settleTimer.current), []);

    const lockdownActive = mode === 'full' ? !!view?.lockdown.active : s.limited.active;
    const lockdownUntil = mode === 'full' ? view?.lockdown.until ?? null : s.limited.until;
    const canLock = mode === 'full' || myPermissions === undefined || (myPermissions & LOCKDOWN_BITS) !== 0n;
    // Ban sync is for people who can ban (the API re-checks it in both servers on every request).
    const canBan = isOwner || myPermissions === undefined || (myPermissions & (Permissions.BAN_MEMBERS | Permissions.ADMINISTRATOR)) !== 0n;
    useLockdownShortcut(() => setStartOpen(true), canLock && !lockdownActive && !startOpen && mode !== 'loading' && mode !== 'error');

    const say = (message: string, undo?: () => void) => toast.push(undo ? undoToast({ message, onUndo: undo }) : { kind: 'success', message });

    // ── saves: the server's answer is the truth; every one is undoable ─────────────────────────────
    const setKnob = useCallback<SafetyCtx['setKnob']>(async (path, value, label, fmt) => {
        if (!view) return false;
        const old = getPath(view.settings, path);
        const r = await s.put({ settings: nestPath(path, value) });
        if (!r.ok || !r.view) return false;
        const now = getPath(r.view.settings, path);
        say(`${label}: ${fmt ? fmt(now) : String(now)}`, () => void s.put({ settings: nestPath(path, old) }).then(u => { if (u.ok) toast.push({ kind: 'success', message: t('{label} is back to {value}', { label, value: fmt ? fmt(old) : String(old) }) }); }));
        return true;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- toast/s.put are stable enough per render
    }, [view, s.put]);

    const saveMod = useCallback<SafetyCtx['saveMod']>(async (body, message, undoBody) => {
        const r = await s.put(body);
        if (!r.ok || !r.view) return false;
        const text = typeof message === 'function' ? message(r.view) : message;
        say(text, undoBody ? () => void s.put(undoBody).then(u => { if (u.ok) toast.push({ kind: 'success', message: t('Change undone') }); }) : undefined);
        return true;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [s.put]);

    const chooseLevel = async (lvl: ProtectionLevel) => {
        if (!view || lvl === view.level || s.saving) return;
        if (levelChangeNeedsConfirm(lvl, view.custom)) { setKeepOverrides(false); setPendingLevel(lvl); return; }
        const prev = view.level;
        const r = await s.put({ level: lvl });
        if (r.ok && r.view) say(t('Protection set to {label}', { label: LEVEL_COPY[r.view.level].label }), () => void s.put({ level: prev }).then(u => { if (u.ok) toast.push({ kind: 'success', message: t('Back to {label}', { label: LEVEL_COPY[prev].label }) }); }));
    };
    const confirmLevel = async () => {
        const lvl = pendingLevel;
        if (!lvl) return;
        const r = await s.put({ level: lvl, keep_overrides: keepOverrides });
        if (r.ok && r.view) { say(t('Protection set to {label}', { label: LEVEL_COPY[r.view.level].label })); setPendingLevel(null); }
    };
    const resetLevel = async () => {
        if (!view) return;
        const r = await s.put({ level: view.level });
        if (r.ok && r.view) say(t('Back to {label}', { label: LEVEL_COPY[r.view.level].label }));
    };
    const skipSetup = () => {
        axios.post(apiUrl`/servers/${server.server_id}/safety/setup`, { skipped: true }, s.auth)
            .then(r => s.setView(r.data as SafetyView))
            .catch(e => toast.push({ kind: 'error', message: errText(e, t('Could not dismiss.')) }));
    };

    const extendLockdown = useCallback(async (minutes: number) => {
        try {
            await axios.post(apiUrl`/servers/${server.server_id}/lockdown/extend`, { minutes }, s.auth);
            say((minutes >= 60 ? (minutes === 60 ? t('Lockdown extended by {count} hour', { count: minutes / 60 }) : t('Lockdown extended by {count} hours', { count: minutes / 60 })) : t('Lockdown extended by {minutes} minutes', { minutes })));
            s.reload();
        } catch (e) { toast.push({ kind: 'error', message: errText(e, t('Could not extend the lockdown.')) }); }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- say/toast are stable enough per render
    }, [server.server_id, s.auth, s.reload]);

    const goTo = useCallback((g: GoTo) => {
        if (g.kind === 'page') {
            if (g.page === 'home') document.getElementById('ms-level-h')?.scrollIntoView?.({ block: 'center' });
            setPage(g.page);
        } else if (g.kind === 'tab') onGoToTab?.(g.tab);
        else if (g.kind === 'wizard') setWizard({ startAt: g.step });
        else if (g.kind === 'inbox') onOpenModInbox?.();
        else if (g.kind === 'endLockdown') setEndOpen(true);
        else if (g.kind === 'slurFilter') slurPrompt?.open();
    }, [onGoToTab, onOpenModInbox, slurPrompt]);

    const ctx: SafetyCtx | null = useMemo(() => (view ? {
        serverId: server.server_id, token, userId, view, isOwner, saving: s.saving, put: s.put, setKnob, saveMod, toast, reload: s.reload, goTo,
    } : null), [server.server_id, token, userId, view, isOwner, s.saving, s.put, setKnob, saveMod, toast, s.reload, goTo]);

    // ── header ────────────────────────────────────────────────────────────────────────────────────
    const inbox = onOpenModInbox && (
        <button type="button" className="ms-btn" onClick={onOpenModInbox} data-testid="open-mod-inbox"><Inbox size={15} aria-hidden="true" /> {' '}{t('Moderation')}{modInboxCount > 0 && <span className="ms-count" aria-label={t('{modInboxCount} waiting', { modInboxCount })}>{modInboxCount}</span>}</button>
    );
    const lockBtn = canLock && mode !== 'loading' && mode !== 'error' && (lockdownActive
        ? <button type="button" className="ms-btn is-danger-fill" onClick={() => setEndOpen(true)} data-testid="end-lockdown"><Unlock size={14} aria-hidden="true" /> {' '}{t('End lockdown')}</button>
        : <button type="button" className="ms-btn is-danger" onClick={() => setStartOpen(true)} data-testid="start-lockdown"><Lock size={14} aria-hidden="true" /> {' '}{t('Lock down…')}</button>);
    const help = SAFETY_HELP[page];
    const header = (
        <PageHeader
            title={PAGE_TITLE[page]}
            subtitle={page === 'home' ? t('Who can join, raids, spam and rogue moderators. Start here.') : undefined}
            onBack={page === 'home' ? undefined : () => setPage('home')}
            backLabel="Back to Safety"
            actions={<>{page === 'home' && inbox}{page === 'home' && lockBtn}<HelpButton title={help.title} lines={help.lines} /></>}
        />
    );

    const dialogs = (
        <>
            <StartLockdownDialog open={startOpen} onClose={() => setStartOpen(false)} serverId={server.server_id} serverName={server.name} token={token} settings={view?.settings ?? null} onChanged={s.reload} />
            <EndLockdownDialog open={endOpen} onClose={() => setEndOpen(false)} serverId={server.server_id} token={token} onChanged={s.reload} />
        </>
    );

    // ── states ────────────────────────────────────────────────────────────────────────────────────
    if (mode === 'loading') return <div className="ms-root" data-testid="safety-loading">{header}<div className="ms-stack"><Skeleton rows={3} label={t('Loading safety settings')} /><Skeleton rows={4} label={t('Loading protection level')} /></div></div>;
    if (mode === 'error') return <div className="ms-root" data-testid="safety-error">{header}<div className="ms-stack"><InlineError message={t('Could not load safety settings.')} onRetry={s.retry} /></div></div>;

    const rows = attentionRows(s.attention, modWarnings(view), { canOpenInbox: !!onOpenModInbox, fullAccess: mode === 'full', slurPrompt: !!slurPrompt?.show })
        .map(r => (r.go?.kind === 'tab' && !onGoToTab ? { ...r, fix: null, go: null } : r));

    if (mode === 'limited') {
        return (
            <div className="ms-root" data-testid="safety-limited">
                {header}
                <div className="ms-stack">
                    {lockdownActive && <LockdownBanner until={lockdownUntil} auto={false} onEnd={canLock ? () => setEndOpen(true) : undefined} onExtend={canLock ? extendLockdown : undefined} />}
                    <NeedsAttentionCard rows={rows} loading={false} error={s.attentionError} onRetry={s.reload} onGo={goTo} onDismiss={id => { if (id === 'slur-filter') slurPrompt?.dismiss(); }} />
                    {page === 'bansync'
                        ? <BanSyncPage serverId={server.server_id} token={token} />
                        : <>
                            {rows.length === 0 && !s.attentionError && <p className="ms-muted" data-testid="all-clear">{t('All clear. Nothing needs you right now.')}</p>}
                            <BanSyncEntry serverId={server.server_id} token={token} canBan={canBan} onOpen={() => setPage('bansync')} />
                            <KitNote>{t('You can run a lockdown and review who is waiting. Changing safety settings needs the Manage Server permission.')}</KitNote>
                        </>}
                </div>
                {dialogs}
            </div>
        );
    }

    const v = view!;
    const c = ctx!;
    const items = checklistItems(v);
    return (
        <div ref={rootRef} className="ms-root" data-testid="server-safety-tab">
            {header}
            <div className="ms-stack">
                {s.saveError && <InlineError message={s.saveError} />}
                {v.pending_migration && <KitNote tone="caution"><span role="alert">{t('Safety is not switched on for this server yet. You can look around, but changes will not save until it is.')}</span></KitNote>}

                {page === 'home' && (
                    <>
                        {lockdownActive && <LockdownBanner until={lockdownUntil} auto={v.lockdown.auto} staffOnly={v.lockdown.opts?.staff_only === true} onEnd={canLock ? () => setEndOpen(true) : undefined} onExtend={canLock ? extendLockdown : undefined} />}
                        {!v.wizard_completed && !v.pending_migration && <SetupCard busy={s.saving} onStart={() => setWizard({})} onSkip={skipSetup} />}
                        {checklistVisible(items, hidden) && <ChecklistCard items={items} onGo={goTo} onHide={hideChecklist} />}
                        <NeedsAttentionCard rows={rows} loading={false} error={s.attentionError} onRetry={s.reload} onGo={goTo} onDismiss={id => { if (id === 'slur-filter') slurPrompt?.dismiss(); }} />
                        <LevelSection ctx={c} onChoose={lvl => void chooseLevel(lvl)} onRunSetup={() => setWizard({})} onReset={() => void resetLevel()} />
                        <HomeSection id="ms-sec-join" title={t('Who can join')} hint={t('Who gets in, and when newcomers can send friend requests to members.')} testId="safety-sec-join">
                            <ModuleCards ctx={c} ids={['join', 'dm']} onOpen={m => setPage(m)} />
                        </HomeSection>
                        <BanSyncEntry serverId={server.server_id} token={token} canBan={canBan} onOpen={() => setPage('bansync')} />
                        <HomeSection id="ms-sec-filter" title={t('What gets filtered')} hint={t('Raids and spam are counted on our servers; message content is only ever checked on members’ devices.')} testId="safety-sec-filter">
                            <ModuleCards ctx={c} ids={['spam']} onOpen={m => setPage(m)} extra={<FiltersLinkCard onGo={goTo} />} />
                        </HomeSection>
                        <HomeSection id="ms-sec-wrong" title={t('If something goes wrong')} hint={t('Stop a moderator who goes too far, and undo what was deleted.')} testId="safety-sec-wrong">
                            <ModuleCards ctx={c} ids={['rogue']} onOpen={m => setPage(m)} />
                            <RecoveryRows onOpen={() => setPage('recovery')} />
                        </HomeSection>
                        <HomeSection id="ms-sec-mods" title={t('Who moderates')} hint={t('Who can moderate, and what happens when someone keeps getting warned. Each case is in Moderation.')} testId="safety-sec-mods">
                            <WhoModeratesCard ctx={c} onRoles={onGoToTab ? () => onGoToTab('roles') : undefined} onCreateRole={() => setWizard({ startAt: 'mods' })} />
                            <WarningsCard ctx={c} />
                            <ReasonsCard ctx={c} />
                            <ProtectedRolesCard ctx={c} />
                            {ladderNoteLines(c.view).map(line => <KitNote key={line}>{line}</KitNote>)}
                        </HomeSection>
                        <HomeSection id="ms-sec-logs" title={t('Logs & appeals')} testId="safety-sec-logs">
                            <LogsAppealsCard ctx={c} myPermissions={myPermissions} onLogs={onGoToTab ? () => onGoToTab('audit') : undefined} />
                        </HomeSection>
                    </>
                )}
                {page === 'join' && <JoinChecksPage ctx={c} />}
                {page === 'spam' && <SpamRaidsPage ctx={c} />}
                {page === 'rogue' && <RoguePage ctx={c} />}
                {page === 'dm' && <DmPage ctx={c} />}
                {page === 'recovery' && <RecoveryPage ctx={c} />}
                {page === 'bansync' && <BanSyncPage serverId={server.server_id} token={token} />}
            </div>

            {dialogs}
            {wizard && <SafetyWizard serverId={server.server_id} serverName={server.name} token={token} initial={v} startAt={wizard.startAt} onClose={() => setWizard(null)} onDone={nv => { if (nv) s.setView(nv); s.reload(); }} />}

            <ClConfirm
                open={pendingLevel !== null}
                onClose={() => { if (!s.saving) setPendingLevel(null); }}
                onConfirm={() => void confirmLevel()}
                danger={pendingLevel === 'off'}
                loading={s.saving}
                title={pendingLevel === 'off' ? t('Turn protection off?') : t('Switch to {value}?', { value: pendingLevel ? LEVEL_COPY[pendingLevel].label : '' })}
                message={pendingLevel === 'off'
                    ? t('Nothing will stop a raid or a rogue moderator. Mass deletions are only reported to you. You can switch it back on any time.')
                    : t('This replaces the settings you customised with the new level’s settings.')}
                confirmLabel={pendingLevel === 'off' ? t('Turn protection off') : t('Switch')}
            >
                {v.custom && pendingLevel && (
                    <label className="flex items-center gap-2 text-sm text-cl-text"><input type="checkbox" style={{ color: 'var(--cl-lume)' }} checked={keepOverrides} onChange={e => setKeepOverrides(e.target.checked)} /> {' '}{t('Keep my customised settings')}</label>
                )}
            </ClConfirm>
        </div>
    );
}
