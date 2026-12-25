/**
 * "Merry Christmas!": the claim card for the Christmas set, offered until New
 * Year's. When it opens: ChristmasHost.tsx; rules and wording:
 * utils/christmas.ts. It is the one-month card's reveal (styles/month-one.css)
 * gift wrapped: the preview starts as a wall of wrapping paper that flips away
 * to show your own card wearing the hat and the sleigh.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Gift } from 'lucide-react';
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
    CHRISTMAS_COPY as COPY, CHRISTMAS_DECORATION, CHRISTMAS_EFFECT, CHRISTMAS_SEASON,
} from '../../utils/christmas';
import { burstConfetti } from '../monthOne/monthOneConfetti';
import '../../styles/month-one.css';
import '../../styles/christmas-card.css';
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
/** The wrapping over the preview: each tile's ripple delay is its distance from the middle. */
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
                    <Gift size={22} strokeWidth={2.2} />
                </span>
            ))}
        </div>
    );
};

export interface ChristmasDialogProps {
    userId: string;
    token: string;
    /** What you wore before (for "Keep my old look"), null = none. */
    previousEffect: string | null;
    previousDecoration: string | null;
    onClaimed: () => void;
    /** "Not now" / Esc before claiming. */
    onLater: () => void;
    /** Closed after claiming (Done / Keep my old effect). */
    onClose: () => void;
    /** The server does not know this season yet (it is older than this app): do not offer again this session. */
    onUnavailable: () => void;
}

type Phase = 'offer' | 'claiming' | 'claimed' | 'reverting' | 'unavailable';

export const ChristmasDialog: React.FC<ChristmasDialogProps> = ({ userId, token, previousEffect, previousDecoration, onClaimed, onLater, onClose, onUnavailable }) => {
    const reduced = usePrefersReducedMotion();
    const [phase, setPhase] = useState<Phase>('offer');
    const [error, setError] = useState<string | null>(null);
    const claimed = phase === 'claimed' || phase === 'reverting';
    const { closing, handleClose } = useModalExit(claimed || phase === 'unavailable' ? onClose : onLater, 200);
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
        return { ...d, effect: CHRISTMAS_EFFECT, effectOptions: {}, decoration: CHRISTMAS_DECORATION, decorationOptions: {} };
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
        setPhase('claiming');
        try {
            // Claim the season (idempotent, server-checked), then wear it.
            await axios.post(`${API_BASE}/auth/cosmetics/claim`, { season: CHRISTMAS_SEASON }, auth);
            await axios.patch(`${API_BASE}/auth/profile`, { profile_effect: CHRISTMAS_EFFECT, avatar_decoration: CHRISTMAS_DECORATION }, auth);
            invalidateProfile(userId);
            setPhase('claimed');
            fire();
            onClaimed();
        } catch (e) {
            const status = axios.isAxiosError(e) ? e.response?.status : undefined;
            // 400 = a server that has not learned this season yet. Not the connection, and
            // trying again cannot help: say so calmly and leave it for later.
            if (status === 400) {
                onUnavailable();
                setPhase('unavailable');
                return;
            }
            setError(status === 403 ? COPY.over : COPY.failed);
            setPhase('offer');
        }
    }, [phase, auth, userId, fire, onClaimed, onUnavailable]);

    const keepOld = useCallback(async () => {
        setPhase('reverting');
        try {
            await axios.patch(`${API_BASE}/auth/profile`, { profile_effect: previousEffect, avatar_decoration: previousDecoration }, auth);
            invalidateProfile(userId);
            onClaimed();
            handleClose();
        } catch {
            setError(COPY.failed);
            setPhase('claimed');
        }
    }, [auth, previousEffect, previousDecoration, userId, onClaimed, handleClose]);

    const hint = claimed ? COPY.claimedHint : COPY.hint;

    return (
        <ClModal
            open={!closing}
            onClose={handleClose}
            width={760}
            label={COPY.title}
            cardClassName={`dlg-card mo1-card xmas-card${reduced ? ' is-still' : ''}${claimed ? ' is-claimed' : ''}`}
            overlayStyle={{ zIndex: 10001 }}
        >
            <canvas ref={confettiRef} className="mo1-confetti" aria-hidden="true" />
            <DialogBody className="mo1-body">
                <div className="mo1-hero">
                    <div className="mo1-keys" aria-hidden="true">
                        <span className="mo1-jumper"><Keys size={92} costume="santa" interactive={false} waveOnMount={false} wave={false} idleSway={!reduced} ariaLabel={i18n.t('Keys')} /></span>
                    </div>
                    <div className="mo1-eyebrow"><Gift size={14} strokeWidth={2.4} aria-hidden="true" /> {COPY.eyebrow}</div>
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
                                testId="xmas-preview"
                                label={i18n.t('Your profile, wearing the Christmas set')}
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
            {phase === 'unavailable' && <div className="mo1-text" role="status" style={{ padding: '0 24px 12px' }}>{COPY.notYet}</div>}
            {error && <DialogError>{error}</DialogError>}
            <DialogFooter hint={hint}>
                {claimed ? (
                    <>
                        {(previousEffect !== CHRISTMAS_EFFECT || previousDecoration !== CHRISTMAS_DECORATION) && (
                            <ClButton variant="ghost" size="sm" onClick={() => void keepOld()} loading={phase === 'reverting'}>{COPY.keepOld}</ClButton>
                        )}
                        <ClButton size="sm" onClick={handleClose} disabled={phase === 'reverting'}>{COPY.done}</ClButton>
                    </>
                ) : phase === 'unavailable' ? (
                    <ClButton size="sm" onClick={handleClose}>{COPY.close}</ClButton>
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

export default ChristmasDialog;
