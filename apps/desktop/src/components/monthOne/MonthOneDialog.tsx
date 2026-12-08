/**
 * "Cipherline is 1 month old!": the one-day claim for the Month One profile
 * effect. When it opens and why: MonthOneHost.tsx; the rules: utils/monthOne.ts.
 *
 * The reveal (transform / opacity only, styles/month-one.css):
 *   0.0-0.8 s  a wall of little Keys pops up over the preview, in a ripple from
 *              the centre, while Keys (party hat) rises on the left;
 *   0.5-1.2    the headline punches in, then the text;
 *   1.0-1.7    the wall flips away tile by tile, from the middle out, and your
 *              own profile card is underneath, already wearing Month One
 *              (move the mouse: it leans);
 *   1.6        the Claim button arrives and breathes once.
 * Claim: confetti from the button, Keys jumps for joy (and keeps hopping now and
 *   then), the copy turns to "It's yours!".
 * Reduced motion: the card is simply there, nothing flips, no confetti.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { PartyPopper } from 'lucide-react';
import { ClButton, ClModal } from '../cl';
import { DialogBody, DialogError, DialogFooter } from '../dialog/DialogFrame';
import { Keys } from '../mascot/Keys';
import { ProfilePopoutCard } from '../profile/ProfilePopoutCard';
import { buildProfileCardData } from '../profile/buildProfileCardData';
import type { ProfileCardData } from '../profile/profileCardData';
import { useModalExit } from '../../hooks/useModalExit';
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion';
import { API_BASE } from '../../constants';
import { fetchProfileForDisplay, invalidateProfile, type PublicProfile } from '../../utils/profileCache';
import {
    MONTH_ONE_COPY as COPY, MONTH_ONE_EFFECT, MONTH_ONE_SEASON, claimStillOpen, claimDeadline,
} from '../../utils/monthOne';
import { burstConfetti } from './monthOneConfetti';
import '../../styles/month-one.css';
import * as i18n from '../../i18n';

/** The brand mark (assets/cipherline-mark.svg) as a small inline SVG. */
const Mark: React.FC<{ className?: string }> = ({ className }) => (
    <svg className={className} viewBox="18 12 74 70" aria-hidden="true" focusable="false">
        {[22.5, 39.8, 57.1, 74.4].map(x => <rect key={x} x={x} y="44" width="13" height="34" rx="6.5" />)}
        <path d="M21 48 A34 34 0 0 1 89 48 L89 53 L21 53 Z" />
        <path className="mo1-eye" d="M33.5 40 l3.75 -5 l3.75 5 l3.75 -5 l3.75 5 M61.5 40 l3.75 -5 l3.75 5 l3.75 -5 l3.75 5" />
    </svg>
);

const COLS = 6;
const ROWS = 8;
/** The curtain of Keys over the preview: each tile's ripple delay is its distance from the middle. */
const Curtain: React.FC = () => {
    const tiles = useMemo(() => {
        const out: Array<{ k: string; d: number; r: number }> = [];
        for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
            const dx = c - (COLS - 1) / 2, dy = (r - (ROWS - 1) / 2) * 0.8;
            out.push({ k: `${r}-${c}`, d: Math.hypot(dx, dy), r: ((r * 7 + c * 3) % 5) - 2 });
        }
        return out;
    }, []);
    return (
        <div className="mo1-curtain" aria-hidden="true">
            {tiles.map(t => (
                <span key={t.k} className="mo1-tile" style={{ '--d': t.d.toFixed(2), '--r': t.r } as React.CSSProperties}>
                    <Mark />
                </span>
            ))}
        </div>
    );
};

export interface MonthOneDialogProps {
    userId: string;
    token: string;
    /** Your effect before this one (for "Keep my old effect"), null = none. */
    previousEffect: string | null;
    onClaimed: () => void;
    /** "Not now" / Esc before claiming. */
    onLater: () => void;
    /** Closed after claiming (Done / Keep my old effect). */
    onClose: () => void;
}

type Phase = 'offer' | 'claiming' | 'claimed' | 'reverting';

export const MonthOneDialog: React.FC<MonthOneDialogProps> = ({ userId, token, previousEffect, onClaimed, onLater, onClose }) => {
    const reduced = usePrefersReducedMotion();
    const [phase, setPhase] = useState<Phase>('offer');
    const [error, setError] = useState<string | null>(null);
    const claimed = phase === 'claimed' || phase === 'reverting';
    const { closing, handleClose } = useModalExit(claimed ? onClose : onLater, 200);
    const [profile, setProfile] = useState<PublicProfile | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const cardRef = useRef<HTMLDivElement>(null);
    const confettiRef = useRef<HTMLCanvasElement>(null);
    const claimSlot = useRef<HTMLSpanElement>(null);
    const stopConfetti = useRef<() => void>(() => {});
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);

    // Your own card, as people see it (the server's view of you).
    useEffect(() => {
        let live = true;
        fetchProfileForDisplay(userId, token).then(p => { if (live) setProfile(p); }).catch(() => { if (live) setLoadFailed(true); });
        return () => { live = false; };
    }, [userId, token]);
    useEffect(() => () => stopConfetti.current(), []);

    const cardData: ProfileCardData | null = useMemo(() => {
        if (!profile) return null;
        const d = buildProfileCardData(profile, { isOwn: true, anniversary: 0, myInterests: null, mostPlayed: [], verified: false });
        return { ...d, effect: MONTH_ONE_EFFECT, effectOptions: {} };
    }, [profile]);

    const fire = useCallback(() => {
        if (reduced) return;
        const canvas = confettiRef.current, slot = claimSlot.current;
        if (!canvas || !slot) return;
        const c = canvas.getBoundingClientRect(), b = slot.getBoundingClientRect();
        stopConfetti.current();
        stopConfetti.current = burstConfetti(canvas, b.left + b.width / 2 - c.left, b.top + b.height / 2 - c.top);
    }, [reduced]);

    const claim = useCallback(async () => {
        if (phase !== 'offer') return;
        setError(null);
        if (!claimStillOpen(Date.now())) { setError(COPY.over); return; }
        setPhase('claiming');
        try {
            // Claim the season (idempotent, server-checked), then wear it.
            await axios.post(`${API_BASE}/auth/cosmetics/claim`, { season: MONTH_ONE_SEASON }, auth);
            await axios.patch(`${API_BASE}/auth/profile`, { profile_effect: MONTH_ONE_EFFECT }, auth);
            invalidateProfile(userId);
            setPhase('claimed');
            fire();
            onClaimed();
        } catch (e) {
            const status = axios.isAxiosError(e) ? e.response?.status : undefined;
            setError(status === 403 ? COPY.over : COPY.failed);
            setPhase('offer');
        }
    }, [phase, auth, userId, fire, onClaimed]);

    const keepOld = useCallback(async () => {
        setPhase('reverting');
        try {
            await axios.patch(`${API_BASE}/auth/profile`, { profile_effect: previousEffect }, auth);
            invalidateProfile(userId);
            onClaimed();
            handleClose();
        } catch {
            setError(COPY.failed);
            setPhase('claimed');
        }
    }, [auth, previousEffect, userId, onClaimed, handleClose]);

    const [deadline] = useState(() => claimDeadline(Date.now()));
    const hint = claimed
        ? COPY.claimedHint
        : <span>{deadline.tonight
            ? i18n.tx('Free, and only until <b>{lastClaimMinuteLabel}</b> tonight.', { lastClaimMinuteLabel: deadline.until }, { b: (chunks) => <b>{chunks}</b> })
            : i18n.tx('Free, and only until <b>{lastClaimMinuteLabel}</b>.', { lastClaimMinuteLabel: deadline.until }, { b: (chunks) => <b>{chunks}</b> })}</span>;

    return (
        <ClModal
            open={!closing}
            onClose={handleClose}
            width={760}
            label={COPY.title}
            cardClassName={`dlg-card mo1-card${reduced ? ' is-still' : ''}${claimed ? ' is-claimed' : ''}`}
            overlayStyle={{ zIndex: 10001 }}
        >
            <canvas ref={confettiRef} className="mo1-confetti" aria-hidden="true" />
            <DialogBody className="mo1-body">
                <div className="mo1-hero">
                    <div className="mo1-keys" aria-hidden="true">
                        <span className="mo1-balloon">1</span>
                        <span className="mo1-jumper"><Keys size={92} costume="party" interactive={false} waveOnMount={false} wave={false} idleSway={!reduced} ariaLabel={i18n.t('Keys, in a party hat')} /></span>
                    </div>
                    <div className="mo1-eyebrow"><PartyPopper size={14} strokeWidth={2.4} aria-hidden="true" /> {COPY.eyebrow}</div>
                    <h2 className="mo1-title" aria-live="polite">{claimed ? COPY.claimedTitle : COPY.title}</h2>
                    <div className="mo1-sub">{claimed ? COPY.claimedSub : COPY.sub}</div>
                    {!claimed && <div className="mo1-text">{COPY.body}</div>}
                </div>
                <div className="mo1-stage">
                    <div className="mo1-preview" ref={cardRef}>
                        {cardData || !loadFailed ? (
                            <ProfilePopoutCard
                                userId={userId}
                                token={token}
                                isSelf
                                className="ppo--panel mo1-ppo"
                                testId="mo1-preview"
                                label={i18n.t('Your profile, wearing Month One')}
                                enter={false}
                                actionsInert
                                data={cardData}
                                avatarId={profile?.avatar_url ?? null}
                                bannerId={profile?.banner_url ?? null}
                                loading={!cardData}
                                brief
                            />
                        ) : (
                            <div className="mo1-fallback"><Mark className="mo1-fallback-mark" /></div>
                        )}
                        {!reduced && <Curtain />}
                    </div>
                    <div className="mo1-hover" aria-hidden="true">{COPY.hover}</div>
                </div>
            </DialogBody>
            {error && <DialogError>{error}</DialogError>}
            <DialogFooter hint={hint}>
                {claimed ? (
                    <>
                        {previousEffect && previousEffect !== MONTH_ONE_EFFECT && (
                            <ClButton variant="ghost" size="sm" onClick={() => void keepOld()} loading={phase === 'reverting'}>{COPY.keepOld}</ClButton>
                        )}
                        <ClButton size="sm" onClick={handleClose} disabled={phase === 'reverting'}>{COPY.done}</ClButton>
                    </>
                ) : (
                    <>
                        <ClButton variant="ghost" size="sm" onClick={handleClose} disabled={phase === 'claiming'}>{COPY.later}</ClButton>
                        <span ref={claimSlot} className="mo1-claim">
                            <ClButton size="sm" onClick={() => void claim()} loading={phase === 'claiming'}>{COPY.claim}</ClButton>
                        </span>
                    </>
                )}
            </DialogFooter>
        </ClModal>
    );
};

export default MonthOneDialog;
