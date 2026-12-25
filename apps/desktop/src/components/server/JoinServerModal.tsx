import { openInviteKeysAfterJoin, parseInviteSecret, rememberInviteSecret } from '../../utils/inviteKeySecret';
import React, { useEffect, useId, useRef, useState } from 'react';
import { Link, MailOpen, Users, ServerCrash, Hourglass, BookOpen, DoorClosed } from 'lucide-react';
import { ClModal, ClButton, ClInput } from '../cl';
import { useModalExit } from '../../hooks/useModalExit';
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { ServerIcon } from './ServerIcon';
import { motion, useReducedMotion } from 'framer-motion';
import { useImageMode } from '../../utils/a11y/motionPrefs';
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion';
import { useInvitePreview } from '../../hooks/useInvitePreview';
import { useEncryptedAvatar, avatarUrlMime } from '../../hooks/useEncryptedAvatar';
import { useWaitingFor } from '../../hooks/useWaiting';
import type { ServerInfo } from '../../hooks/useServers';
import { DialogHeader, DialogBody, DialogFooter, DialogError, DialogText, useInitialFocus } from '../dialog/DialogFrame';
import { DialogForm, DialogField, DialogStack, DialogNote } from '../dialog/DialogExtras';
import { BusyLabel } from '../dialog/BusyLabel';
import { acceptWithGates, JOIN_DECISION_EVENT, type JoinDecisionDetail } from '../../utils/safety';
import * as copy from '../../utils/modState/copy';
import { joinView, reminderDelayMs, type JoinView } from '../../utils/modState/joinStates';
import { isDenied, waitingStore } from '../../utils/modState/waitingStore';
import { JoinStateCard, JoinPowCard, AppealButton } from '../modstate/MemberStateViews';
import { ModStateRules } from '../modstate/ModState';
import { parseInviteInput } from '../../utils/inviteInput';
import { rulesToAgree, type JoinRule } from '../../utils/joinRulesStep';
import { RULES_ACCEPTED_EVENT } from '../../hooks/useRulesAcceptance';
import { safeImageSrc } from '../../utils/safeMediaUrl';
import { useStillGate } from '../../utils/animatedImage';
import { BANNER_OUTPUT, cssAspectRatio } from '../../utils/imageCrop';
import { useToast } from '../../contexts/ToastContext';
import '../../styles/dialog-server.css';
import { t } from '../../i18n';

// ── InvitePreviewModal: THE join dialog ──────────────────────────────────────
//
// One dialog for every way into a server (owner 2026-12-02, screens 02/03/31/33): an invite link (cipherline://invite/<CODE>, a
// link clicked in chat, an invite card's Join) and the rail's + → "Join Server", which first asks for the link and then shows the
// very same preview. The old plain "paste a code and join blind" dialog is retired: it showed a waiting-for-approval or
// account-too-new answer as a red error and left Join pressable.

/**
 * Staggered entrance for the pieces of the join prompt when it is an ARRIVAL
 * (the invite was carried through signup): the server block settles in, then
 * the Join button. Renders its children untouched when `on` is false, so the
 * everyday "someone sent me a link" prompt is exactly what it always was.
 */
const Arrive: React.FC<{ on: boolean; delay: number; children: React.ReactNode; style?: React.CSSProperties }> = ({ on, delay, children, style }) => {
    const reduce = useReducedMotion();
    if (!on) return <>{children}</>;
    return (
        <motion.div
            style={style}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.94 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            transition={{ type: 'spring', stiffness: 300, damping: 26, delay: reduce ? 0 : delay }}
        >
            {children}
        </motion.div>
    );
};

const BANNER_ASPECT = cssAspectRatio(BANNER_OUTPUT);
const BANNER_KIND = { kind: 'banner' } as const;

/**
 * The server's banner on the invite (screen 03). Server banners are public by design, the same trade as the icon: the preview
 * answer carries the attachment's key + nonce and a non-member may download it (attachments-server-icon.service.spec.ts), so this
 * decrypts on the device exactly like the icon beside it. Shown in the crop's own 2.5:1 shape over a calm placeholder, so the
 * dialog does not jump when the image arrives; a banner that cannot be decoded just leaves the placeholder.
 */
const InviteBanner: React.FC<{ attachmentId: string; keyB64: string; nonceB64: string; token: string | null }> = ({ attachmentId, keyB64, nonceB64, token }) => {
    const full = safeImageSrc(useEncryptedAvatar(attachmentId, token, { keyB64, nonceB64 }, BANNER_KIND)) ?? null;
    const url = useStillGate(full, avatarUrlMime(full), !usePrefersReducedMotion());
    const [broken, setBroken] = useState<string | null>(null);
    return (
        <div className="dlg-srv-banner" style={{ aspectRatio: BANNER_ASPECT }} data-testid="invite-banner">
            {url && broken !== url && <img src={url} alt="" onError={() => setBroken(url)} />}
        </div>
    );
};

/** How long the rules lookup right after a join may take before we stop waiting and let the person in (the channel still asks). */
const RULES_LOOKUP_TIMEOUT_MS = 8_000;

interface InvitePreviewModalProps {
    /** The invite. Omitted (or null) when opened from the rail's + → "Join Server": the dialog asks for the link first. */
    code?: string | null;
    token: string | null;
    servers: ServerInfo[];
    /** The invite was carried through signup: play the welcome entrance and use
     *  welcome copy. Never changes what Join does — it is still the person's click. */
    arrival?: boolean;
    onJoin: (serverId: string, serverName: string) => void;
    onClose: () => void;
}

interface Pending { requestId: string; serverId: string; serverName: string; declined?: boolean; /** When it was turned down (epoch ms): "ask again after" counts from it, as the API does. */ decidedAt?: number | null }

/**
 * The join dialog, in the house dialog pattern (components/dialog/DialogFrame). Stages, all in one ClModal card:
 *   link       (+ only) paste a link or code, then Continue
 *   preview    banner, icon, name, description, member count, then Join. Checking / already a member / expired / could-not-load
 *              (with a retry), and the server's calm refusals (too new, verify email, paused, banned...) in place of the Join button
 *   waiting    the join was queued for a moderator: no Join; withdraw or close. Also shown when the invite is for a server you are
 *              already waiting on, so Join is never pressable while a request is pending
 *   rules      the join worked and the server asks members to agree to its rules: they come first, then the join questions
 * The primary takes focus when it can act, so Enter acts; Escape / Cancel never join.
 */
export const InvitePreviewModal: React.FC<InvitePreviewModalProps> = ({
    code: givenCode = null, token, servers, arrival = false, onJoin, onClose,
}) => {
    const { closing, handleClose } = useModalExit(onClose, 260);
    // Opened from +: what the person typed, and the code once they pressed Continue.
    const pasted = !givenCode;
    const linkId = useId();
    const linkErrId = useId();
    const [draft, setDraft] = useState('');
    const [draftError, setDraftError] = useState<string | null>(null);
    const [enteredCode, setEnteredCode] = useState<string | null>(null);
    const code = givenCode || enteredCode;

    const { preview, state, reload } = useInvitePreview(code ?? '', token, servers, { enabled: !!code });
    const reducedMotion = usePrefersReducedMotion();
    const imageMode = useImageMode('avatar');
    const iconMoves = { animate: !reducedMotion && imageMode === 'always', still: reducedMotion };
    const [joining, setJoining]     = useState(false);
    const [joinError, setJoinError] = useState<string | null>(null);
    /** A refusal the API explained with a code: shown as a calm state (SPEC 9.3), never a bare error. */
    const [refusal, setRefusal] = useState<JoinView | null>(null);
    const [powSlow, setPowSlow] = useState(false);
    /** The puzzle card appears only if the join is still working after a beat, so an instant join never flickers one. */
    const [powShown, setPowShown] = useState(false);
    const toast = useToast();
    const primaryRef = useRef<HTMLSpanElement>(null);
    const waitRef = useRef<HTMLSpanElement>(null);
    const rulesRef = useRef<HTMLSpanElement>(null);

    /** A join the server queued for a moderator's approval: the waiting screen. */
    const [pending, setPending] = useState<Pending | null>(null);
    const [cancelling, setCancelling] = useState(false);
    /** "Now" for the turned-down footer's day/time wording (only decides "4:40 PM" vs "Tue 8 Dec at 4:40 PM"), captured once. */
    const [shownAt] = useState(() => Date.now());
    // A request already waiting for this server (sent earlier, from here or elsewhere): the waiting screen, never a second Join.
    const waitingHere = useWaitingFor(preview?.server_id ?? null);
    // A request they were turned down on (the API keeps it a day) shows the turned-down screen, not Join again.
    const live: Pending | null = pending
        ?? (waitingHere && state === 'valid' ? { requestId: waitingHere.id, serverId: waitingHere.serverId, serverName: waitingHere.serverName, ...(isDenied(waitingHere) ? { declined: true, decidedAt: waitingHere.decidedAt ?? null } : {}) } : null);

    /** The join worked and this server asks members to agree to its rules first (screen 08). */
    const [rulesStep, setRulesStep] = useState<{ serverId: string; serverName: string; rules: JoinRule[] } | null>(null);
    const [accepting, setAccepting] = useState(false);
    const [acceptError, setAcceptError] = useState<string | null>(null);

    /**
     * The join went through. A server that asks members to agree to its rules shows them as the next step of this dialog, BEFORE
     * onJoin opens the server (which is what brings up its join questions). Any failure lets the person straight in: the server is
     * the gate for chatting, and the channel still asks.
     */
    const afterJoined = async (serverId: string, serverName: string): Promise<'rules' | 'in'> => {
        if (token) {
            try {
                const r = await axios.get(apiUrl`/servers/${serverId}/rules`, { headers: { Authorization: `Bearer ${token}` }, timeout: RULES_LOOKUP_TIMEOUT_MS });
                const rules = rulesToAgree(r?.data);
                if (rules) { setPending(null); setRulesStep({ serverId, serverName, rules }); return 'rules'; }
            } catch { /* fail open, see above */ }
        }
        onJoin(serverId, serverName);
        return 'in';
    };

    const handleJoin = async () => {
        if (!token || !preview || joining || live) return;
        setJoining(true);
        setJoinError(null);
        setRefusal(null);
        setPowSlow(false);
        setPowShown(false);
        const shownTimer = setTimeout(() => setPowShown(true), 700);
        const slowTimer = setTimeout(() => setPowSlow(true), 8000);
        try {
            // The server may ask for a puzzle (solved off-thread in the Electron main process) or queue the
            // join for a moderator (a normal outcome, shown as a waiting screen, not an error).
            const outcome = await acceptWithGates(
                (body) => axios.post(apiUrl`/invites/${code}/accept`, body, { headers: { Authorization: `Bearer ${token}` } }),
                window.electronAPI?.solvePow,
            );
            // The puzzle (if any) is done: the rules lookup below must not bring up "Checking you're human…".
            clearTimeout(shownTimer);
            clearTimeout(slowTimer);
            setPowShown(false);
            if (outcome.kind === 'pending') {
                const p = { requestId: outcome.requestId, serverId: outcome.serverId || preview.server_id, serverName: outcome.serverName ?? preview.server_name };
                setPending(p);
                // The rail's dashed "waiting" tile reads this store: it appears now, not after the next restart.
                if (p.requestId) waitingStore.set([...waitingStore.get().filter(e => e.id !== p.requestId), { id: p.requestId, serverId: p.serverId, serverName: p.serverName, since: Date.now() }]);
                return;
            }
            if (outcome.kind === 'error') {
                const v = joinView({ code: outcome.code, data: outcome.data }, preview.server_name, Date.now());
                if (v) setRefusal(v); else setJoinError(outcome.message);
                return;
            }
            // No setState('joined') here: `state` is owned by useInvitePreview, which reconciles it to
            // 'joined' by itself once `servers` contains this server (which onJoin's loadServers() brings
            // about). A setter call here once threw a ReferenceError that was reported as "Failed to join"
            // on a join that had in fact worked.
            await openInviteKeysAfterJoin(token, preview.server_id, code);
            await afterJoined(preview.server_id, preview.server_name);
        } catch (e: unknown) {
            // Anything that is not an HTTP failure is a bug on our side: surface it, do not disguise it.
            console.error('[JoinServer] join threw:', e);
            setJoinError(t('Failed to join'));
        } finally {
            clearTimeout(slowTimer);
            clearTimeout(shownTimer);
            setPowShown(false);
            setJoining(false);
        }
    };

    // While waiting, the server tells us the decision (server:join_decision). Approved -> we are in (rules first, if it asks).
    useEffect(() => {
        if (!live || live.declined) return;
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<JoinDecisionDetail>).detail;
            if (!d || d.request_id !== live.requestId) return;
            if (d.decision === 'approved') {
                // Pin the waiting screen (SafetyHost drops the store entry on this same event) until we know whether rules come next.
                setPending(live);
                void afterJoined(live.serverId, live.serverName).then(r => { if (r === 'in') handleClose(); });
            }
            else setPending({ ...live, declined: true, decidedAt: Date.now() }); // the event arrives as the moderator decides
        };
        window.addEventListener(JOIN_DECISION_EVENT, h);
        return () => window.removeEventListener(JOIN_DECISION_EVENT, h);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [live?.requestId, live?.declined]);

    const cancelRequest = async () => {
        if (!live || !token || cancelling) return;
        setCancelling(true);
        try { await axios.delete(apiUrl`/join-requests/${live.requestId}`, { headers: { Authorization: `Bearer ${token}` } }); } catch { /* it may already be decided */ }
        waitingStore.remove(live.requestId);
        setCancelling(false);
        handleClose();
    };

    const acceptRules = async () => {
        if (!rulesStep || !token || accepting) return;
        setAccepting(true);
        setAcceptError(null);
        try {
            await axios.post(apiUrl`/servers/${rulesStep.serverId}/rules/accept`, {}, { headers: { Authorization: `Bearer ${token}` } });
            // Every open copy of the rules hook (the channel's "Agree to the rules" line, the Server guide) stops asking at once. Without
            // this, a channel of this server that was already on screen kept its stale "not agreed" card until it was reopened.
            window.dispatchEvent(new CustomEvent(RULES_ACCEPTED_EVENT, { detail: { serverId: rulesStep.serverId } }));
            onJoin(rulesStep.serverId, rulesStep.serverName);
        } catch {
            setAcceptError(t('Couldn’t record that. Try again.'));
        } finally {
            setAccepting(false);
        }
    };
    /** "Not now" / Escape on the rules step: they are a member already, and reading never needs the rules. */
    const skipRules = () => { if (rulesStep && !accepting) onJoin(rulesStep.serverId, rulesStep.serverName); };

    const submitDraft = () => {
        const c = parseInviteInput(draft);
        if (!c) { setDraftError(t('That doesn’t look like an invite link or code.')); return; }
        rememberInviteSecret(c, parseInviteSecret(draft));
        setDraftError(null);
        setJoinError(null);
        setRefusal(null);
        setEnteredCode(c);
    };
    /** Back to the link (+ only), keeping what was typed. */
    const backToLink = () => { setEnteredCode(null); setJoinError(null); setRefusal(null); };

    const dead = state === 'invalid' || state === 'error' || (state !== 'loading' && !preview);
    const ready = !!preview && !dead && state !== 'loading';
    const joined = ready && state === 'joined';
    // Initial focus goes to the primary once it can act (a join is not destructive, so Enter confirms).
    useInitialFocus(primaryRef, !!code && ((ready && (joined || !!token)) || state === 'error' || state === 'invalid'));
    useInitialFocus(waitRef, !!live && !rulesStep);
    useInitialFocus(rulesRef, !!rulesStep);

    // Every stage is the same ClModal card (same size, same layer), so moving between them never re-opens the dialog.
    const OVERLAY = { zIndex: 1200 };

    // ── rules (the join worked) ──
    if (rulesStep) {
        return (
            <ClModal open={!closing} onClose={skipRules} width={420} overlayStyle={OVERLAY} label={t('{serverName} rules', { serverName: rulesStep.serverName })} cardClassName="dlg-card dlg-card--srv">
                <DialogHeader icon={<BookOpen size={18} strokeWidth={2.2} />} title={copy.rulesGateTitle(rulesStep.serverName, false)} />
                <DialogForm onSubmit={() => { void acceptRules(); }}>
                    <DialogBody>
                        <DialogStack tight>
                            <DialogText>{copy.rulesGateLead(false)}</DialogText>
                            <div className="ms" data-tone="info" data-testid="join-rules">
                                {rulesStep.rules.length > 0
                                    ? <ModStateRules rules={rulesStep.rules} />
                                    : <DialogText>{t('The moderators haven’t written any rules yet.')}</DialogText>}
                            </div>
                            {/* Under the list, not as the footer hint: beside two buttons the hint would wrap to four lines. */}
                            <div className="dlg-help">{copy.RULES_GATE_FOOT}</div>
                        </DialogStack>
                    </DialogBody>
                    {acceptError && <DialogError>{acceptError}</DialogError>}
                    <DialogFooter>
                        <ClButton type="button" variant="ghost" size="sm" onClick={skipRules} disabled={accepting}>{t('Not now')}</ClButton>
                        <span className="dlg-focus-slot" ref={rulesRef}>
                            <ClButton type="submit" size="sm" className={accepting ? 'dlg-busy' : undefined}>
                                <BusyLabel busy={accepting}>{copy.RULES_ACCEPT}</BusyLabel>
                            </ClButton>
                        </span>
                    </DialogFooter>
                </DialogForm>
            </ClModal>
        );
    }

    // ── waiting for a moderator (or their answer) ──
    if (live) {
        return (
            <ClModal open={!closing} onClose={handleClose} width={420} overlayStyle={OVERLAY} label={live.declined ? t('Request declined') : t('Waiting for approval')} cardClassName="dlg-card dlg-card--srv">
                <DialogHeader
                    icon={live.declined ? <DoorClosed size={18} strokeWidth={2.2} /> : <Hourglass size={18} strokeWidth={2.2} />}
                    title={live.declined ? copy.deniedTitle(live.serverName) : copy.waitingTitle}
                />
                <DialogBody>
                    <div role="status" aria-live="polite" data-testid="join-waiting">
                        <DialogStack tight>
                            <DialogText>{live.declined ? copy.DENIED_LEAD : copy.waitingLead(live.serverName)}</DialogText>
                            <div className="dlg-help">{live.declined ? copy.deniedFoot(live.decidedAt, shownAt) : copy.WAITING_FOOT}</div>
                        </DialogStack>
                    </div>
                </DialogBody>
                <DialogFooter>
                    {live.declined
                        ? <span className="dlg-focus-slot" ref={waitRef}><ClButton type="button" size="sm" onClick={handleClose}>{t('Close')}</ClButton></span>
                        : <>
                            <ClButton type="button" variant="ghost" size="sm" onClick={() => void cancelRequest()} disabled={cancelling}>{t('Cancel my request')}</ClButton>
                            <span className="dlg-focus-slot" ref={waitRef}><ClButton type="button" size="sm" onClick={handleClose}>{t('Close')}</ClButton></span>
                        </>}
                </DialogFooter>
            </ClModal>
        );
    }

    // ── the link (+ only) ──
    if (!code) {
        return (
            <ClModal open={!closing} onClose={handleClose} width={420} overlayStyle={OVERLAY} label={t('Join a Server')} cardClassName="dlg-card dlg-card--srv">
                <DialogHeader icon={<Link size={18} strokeWidth={2.2} />} title={t('Join a Server')} subtitle={t('Paste an invite link or code')} />
                <DialogForm onSubmit={submitDraft}>
                    <DialogBody>
                        <DialogField label={t('Invite link or code')} htmlFor={linkId} error={draftError} errorId={linkErrId}>
                            <ClInput
                                id={linkId}
                                autoFocus
                                autoComplete="off"
                                spellCheck={false}
                                value={draft}
                                onChange={e => { setDraft(e.target.value); if (draftError) setDraftError(null); }}
                                placeholder="https://cipherline.chat/invite/AbCd1234"
                                aria-invalid={draftError ? true : undefined}
                                aria-describedby={draftError ? linkErrId : undefined}
                            />
                        </DialogField>
                    </DialogBody>
                    <DialogFooter hint={t('A full link or just the code')}>
                        <ClButton type="button" variant="ghost" size="sm" onClick={handleClose}>{t('Cancel')}</ClButton>
                        <ClButton type="submit" size="sm" disabled={!draft.trim()}>{t('Continue')}</ClButton>
                    </DialogFooter>
                </DialogForm>
            </ClModal>
        );
    }

    // ── the preview ──
    const title = arrival ? t('Welcome — you\'ve been invited') : t('You\'ve been invited');
    const subtitle = state === 'loading' ? t('Checking the invite…')
        : state === 'invalid' ? t('This invite is no longer valid.')
        : dead ? t('We couldn\'t load this invite.')
        : joined ? t('It’s already in your server list.')
        : t('Review the server, then join.');
    // From +, the way out of the preview is back to the link (Escape still closes); from a link it is Cancel.
    const leave = pasted
        ? <ClButton type="button" variant="ghost" size="sm" onClick={backToLink} disabled={joining}>{t('Back')}</ClButton>
        : <ClButton type="button" variant="ghost" size="sm" onClick={handleClose} disabled={joining}>{(arrival ? t('Not now') : t('Cancel'))}</ClButton>;

    let footer: React.ReactNode;
    if (state === 'invalid') {
        footer = pasted
            ? <>
                <ClButton type="button" variant="ghost" size="sm" onClick={handleClose}>{t('Close')}</ClButton>
                <span className="dlg-focus-slot" ref={primaryRef}><ClButton type="button" size="sm" onClick={backToLink}>{t('Use a different link')}</ClButton></span>
            </>
            : (
                <span className="dlg-focus-slot" ref={primaryRef}>
                    <ClButton type="button" size="sm" onClick={handleClose}>{t('Close')}</ClButton>
                </span>
            );
    } else if (dead) {
        // useInvitePreview already retried with backoff before landing in 'error' —
        // this is very likely still transient, so offer a manual retry rather than
        // a dead end. Not offered for 'invalid': that's a real 404/400.
        footer = (
            <>
                {pasted ? leave : <ClButton type="button" variant="ghost" size="sm" onClick={handleClose}>{t('Close')}</ClButton>}
                <span className="dlg-focus-slot" ref={primaryRef}>
                    <ClButton type="button" size="sm" onClick={reload}>{t('Try again')}</ClButton>
                </span>
            </>
        );
    } else if (joined && preview) {
        footer = (
            <>
                {pasted ? leave : <ClButton type="button" variant="ghost" size="sm" onClick={handleClose}>{t('Cancel')}</ClButton>}
                <span className="dlg-focus-slot" ref={primaryRef}>
                    <ClButton type="button" size="sm" onClick={() => { onJoin(preview.server_id, preview.server_name); handleClose(); }}>{t('Go to server')}</ClButton>
                </span>
            </>
        );
    } else {
        footer = (
            <Arrive on={arrival && ready} delay={0.35} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {leave}
                <span className="dlg-focus-slot" ref={primaryRef}>
                    <ClButton type="submit" size="sm" disabled={!ready || !token} className={joining ? 'dlg-busy' : undefined}>
                        <BusyLabel busy={joining}>{t('Join server')}</BusyLabel>
                    </ClButton>
                </span>
            </Arrive>
        );
    }

    // A refusal the API explained: a calm state with exactly the actions that make sense (Close; Remind me; "I've verified it").
    if (refusal) {
        const remind = () => {
            const delay = reminderDelayMs(refusal.remindAt, Date.now());
            // A LOCAL reminder (no server involved): it lasts while the app is open, and the invite stays in the person's own hands.
            setTimeout(() => toast.push({ kind: 'info', title: t('Your invite'), message: t('You can try the invite to {count} again now.', { count: preview?.server_name ?? 'this server' }), durationMs: 0 }), delay);
            toast.push({ kind: 'info', message: t('We’ll remind you.') });
            handleClose();
        };
        footer = (
            <>
                <ClButton type="button" variant={refusal.actions.length === 1 ? undefined : 'ghost'} size="sm" onClick={handleClose}>{t('Close')}</ClButton>
                {refusal.actions.includes('remind') && (
                    <span className="dlg-focus-slot" ref={primaryRef}><ClButton type="button" size="sm" onClick={remind}>{(refusal.code === 'JOIN_PAUSED' ? t('Remind me in an hour') : t('Remind me then'))}</ClButton></span>
                )}
                {refusal.actions.includes('retry') && (
                    <span className="dlg-focus-slot" ref={primaryRef}><ClButton type="button" size="sm" onClick={() => void handleJoin()}>{t('I’ve verified it')}</ClButton></span>
                )}
                {refusal.actions.includes('appeal') && preview && refusal.caseNumber != null && (
                    <AppealButton appealable serverId={preview.server_id} serverName={preview.server_name} caseNumber={refusal.caseNumber} />
                )}
            </>
        );
    }

    const banner = preview?.server_banner && preview.server_banner_key_b64 && preview.server_banner_nonce_b64
        ? { id: preview.server_banner, key: preview.server_banner_key_b64, nonce: preview.server_banner_nonce_b64 }
        : null;

    return (
        <ClModal open={!closing} onClose={handleClose} width={420} overlayStyle={OVERLAY} label={t('Server invite')} cardClassName="dlg-card dlg-card--srv">
            <DialogHeader icon={<MailOpen size={18} strokeWidth={2.2} />} title={title} subtitle={subtitle} />
            <DialogForm onSubmit={() => { if (ready && !joined) void handleJoin(); }}>
                <DialogBody>
                    {state === 'loading' ? (
                        <div className="dlg-srv" aria-busy="true" aria-label={t('Checking the invite')}>
                            <div className="dlg-skel" style={{ width: 64, height: 64, borderRadius: 16, flex: 'none' }} />
                            <div className="dlg-srv-text" style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8 }}>
                                <div className="dlg-skel" style={{ height: 16, width: '70%' }} />
                                <div className="dlg-skel" style={{ height: 12, width: '45%' }} />
                            </div>
                        </div>
                    ) : dead || !preview ? (
                        <div className="dlg-srv">
                            <span className="dlg-srv-badge" aria-hidden="true">
                                <ServerCrash size={26} />
                            </span>
                            <div className="dlg-srv-text">
                                <div className="dlg-srv-name">{(state === 'invalid' ? t('Invite expired') : t('Invite unavailable'))}</div>
                                <div className="dlg-srv-desc">
                                    {state === 'invalid'
                                        ? (pasted ? t('Check the link, or ask the person who sent it for a new one.') : t('Ask the person who sent it for a new link.'))
                                        : t('Could not load invite info. Check your connection and try again.')}
                                </div>
                            </div>
                        </div>
                    ) : (
                        <DialogStack>
                            <Arrive on={arrival} delay={0.12}>
                                <DialogStack tight>
                                    {banner && <InviteBanner attachmentId={banner.id} keyB64={banner.key} nonceB64={banner.nonce} token={token} />}
                                    <div className="dlg-srv">
                                        <ServerIcon
                                            serverId={preview.server_id}
                                            name={preview.server_name}
                                            attachmentId={preview.server_icon}
                                            keyB64={preview.server_icon_key_b64}
                                            nonceB64={preview.server_icon_nonce_b64}
                                            token={token}
                                            // The icon moves here as it does on the invite in chat; the dialog is the thing on screen.
                                            animate={iconMoves.animate}
                                            still={iconMoves.still}
                                            className="w-16 h-16 rounded-2xl text-[22px] shrink-0"
                                        />
                                        <div className="dlg-srv-text">
                                            <div className="dlg-srv-name" title={preview.server_name}>{preview.server_name}</div>
                                            {preview.server_description && (
                                                <div className="dlg-srv-desc">{preview.server_description}</div>
                                            )}
                                            <div className="dlg-srv-meta">
                                                <Users size={13} />
                                                <span>{t('{member_count2, plural, one {{member_count} member} other {{member_count} members}}', { member_count: preview.member_count.toLocaleString(), member_count2: preview.member_count })}</span>
                                            </div>
                                        </div>
                                    </div>
                                </DialogStack>
                            </Arrive>
                            {joined && (
                                <DialogNote tone="ok" role="status">{t('You’re already a member of this server.')}</DialogNote>
                            )}
                            {refusal ? <JoinStateCard view={refusal} /> : powShown ? <JoinPowCard slow={powSlow} /> : null}
                        </DialogStack>
                    )}
                </DialogBody>
                {joinError && <DialogError>{joinError}</DialogError>}
                <DialogFooter hint={joining ? t('Joining…') : undefined}>{footer}</DialogFooter>
            </DialogForm>
        </ClModal>
    );
};

export default InvitePreviewModal;
