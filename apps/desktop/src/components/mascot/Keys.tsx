import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { celebrationReducedNow } from '../../utils/a11y/motionPrefs';
import {
    INITIAL_BRAIN, onPoke, onWake, onRest, applySignal, shouldArmRest,
    nextBlinkDelay, pokeReaction, BROWS, REST_MS, heldBrows,
    type BrainState, type KeysMood, type KeysSignal, type PokeReaction, type KeysFace,
} from '../../utils/keysBrain';
import { useMascotCue } from '../../hooks/useMascotCue';
import { isMotionActive, onMotionChange } from '../../utils/idleMotion';
import { useEasterCostume } from '../../hooks/useEasterEggs';
import { COSTUME_LABEL, type Costume } from '../../utils/easterEggs';
import { KeysCostume } from './KeysCostume';
import '../../styles/keys.css';
import * as i18n from '../../i18n';

export type { KeysMood, KeysSignal, KeysFace, PokeReaction } from '../../utils/keysBrain';

/**
 * Keys 2.0 — the articulated mascot. Jointed 3-segment limbs with a
 * desynchronized living sway, mood machine (awake/happy/sleepy/asleep via
 * pokes, hover wakes), randomized blink, wave-on-mount, parametric brows,
 * zzz when napping. Ported from the website's 40-keys.js; pure-CSS rig
 * (keys.css) — React only toggles classes and brow path data.
 *
 * Built shareable: zero imports from any host screen. Consumers: the home
 * deck, MascotEmpty (empty states), DepthGauge's gauge footer, OfflineScreen,
 * the in-app checkout, TotpSetupModal, OnboardingChecklist, and the
 * registration wizard — the old per-site SVG copies are gone.
 */

// Wave-on-mount fires once per app session, not once per remount — the same
// pattern as emitMascotCue's session guard.
let wavedThisSession = false;
/** Test/dev escape hatch. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export function __resetWaveGuard() { wavedThisSession = false; }

/** The @mention badge is drawn for an 'alert' Keys who is awake and not sad
 *  (it unmounts the moment the mention is read: signal drops to pulse/idle).
 *  Whether it is VISIBLE is the theme's call (keys.css: Light only). */
export function showMentionBadge(signal: KeysSignal | undefined, sad?: boolean, asleep?: boolean): boolean {
    return signal === 'alert' && !sad && !asleep;
}

export interface KeysProps {
    /** Fixed pixel width. Height follows the 110:92 viewBox ratio. */
    size?: number;
    /** width:100%/height:auto — a container-sized slot scales Keys with zero JS. */
    fluid?: boolean;
    /** App-state channel: 'alert' (mentions — urgent cadence, wakes a
     *  sleeping Keys, and amber in Dark: --cl-keys-alert, which is teal in
     *  Light), 'pulse' (unreads — lively), 'idle'. */
    signal?: KeysSignal;
    /** Controlled speech line (the host owns WHICH line — quip pools live with
     *  the host per the personality doctrine). Hidden while asleep. */
    speech?: string | null;
    /** Clicking/hovering drives the mood machine. Default true. */
    interactive?: boolean;
    /** The excited hello on first mount this session. Default true. */
    waveOnMount?: boolean;
    /** Occasional autonomous micro-behaviors between interactions (a leg
     *  kick every ~14-26s). Host gates this with its ambience switch —
     *  continuous-ish decoration needs the off switch (rule 11). */
    lively?: boolean;
    /** Controlled one-shot celebration: a rising edge plays the arm-wave
     *  immediately, ignoring the once-per-session mount guard. */
    wave?: boolean;
    /** Downcast brows + a single tear, sway dragging at half speed —
     *  OfflineScreen's face. Overrides the mood-driven brows. */
    sad?: boolean;
    /** Overrides the default "Keys, the Cipherline mascot" label. */
    ariaLabel?: string;
    /** A face the host holds over the mood's brows (the Home spam egg):
     *  happy, or 'blank' (no brows: the host draws his eyes). Null = his own. */
    face?: KeysFace | null;
    /** Asked first on every poke. Return a reaction to play it INSTEAD of
     *  the poke ladder (the brain does not advance and onPoke is not
     *  called: the host owns that poke); null = the ladder as usual.
     *  `timeStamp` is the click event's own (when the press happened, not
     *  when this handler ran: see utils/keysBurst.ts inputTime). */
    interceptPoke?: (timeStamp: number | undefined) => PokeReaction | null;
    /** The twelve-segment leg sway (a main-thread SVG loop, see the note at
     *  the bottom of keys.css). Default true. A host that moves Keys with its
     *  own compositor-only swim turns it off; one-shots (wave, flail, perk)
     *  still play. */
    idleSway?: boolean;
    /** A hat for the day. Undefined (the default) = whatever today's calendar
     *  says (Halloween, New Year, the birthday); pass null to force none, or a
     *  costume to force one. */
    costume?: Costume | null;
    /** Render his root as a real <button> (focusable, Enter / Space poke
     *  him, named by `ariaLabel`) instead of a labelled image. The Home deck
     *  does: there clicking him is the point. Default false. */
    asButton?: boolean;
    onPoke?: (count: number) => void;
    onMoodChange?: (m: KeysMood) => void;
    className?: string;
}

// Mascot idle animation: reduced motion OR "Celebrations and effects" off.
const reducedMotion = () => typeof window !== 'undefined' && celebrationReducedNow();

export const Keys: React.FC<KeysProps> = ({
    size = 96, fluid, signal = 'idle', speech = null,
    interactive = true, waveOnMount = true, lively = false,
    wave: waveProp = false, sad = false,
    ariaLabel = 'Keys, the Cipherline mascot',
    face = null, interceptPoke, idleSway = true, costume: costumeProp, asButton = false,
    onPoke: onPokeCb, onMoodChange, className,
}) => {
    const [brain, setBrain] = useState<BrainState>(INITIAL_BRAIN);
    const calendarCostume = useEasterCostume();
    const costume = costumeProp === undefined ? calendarCostume : costumeProp;
    const [blink, setBlink] = useState(false);
    const [wave, setWave] = useState(false);
    const [wig, setWig] = useState(0);
    // Which one-shot the current wig plays — escalation ladder, not the same
    // wiggle every time (pokeReaction in keysBrain).
    const [reaction, setReaction] = useState<PokeReaction>('wiggle');
    const restTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // The one-shot wrapper (wiggle / hop / spin / squish / stir). It is NOT
    // keyed on `wig`: a key remounts the whole rig, and a remounted rig
    // restarts every leg animation in flight (a raised waving arm snapped
    // to 0 on the very next frame, measured; spam-clicking did it seven
    // times a second). Instead, replay the wrapper's own animation in place.
    const oneShotRef = useRef<HTMLSpanElement>(null);
    useLayoutEffect(() => {
        const el = oneShotRef.current;
        if (!el || wig === 0) return;
        el.style.animation = 'none';
        void el.offsetWidth; // flush, so clearing it below starts the class's animation afresh
        el.style.removeProperty('animation');
    }, [wig]);

    const mood = brain.mood;
    useEffect(() => { onMoodChange?.(mood); }, [mood, onMoodChange]);
    useEffect(() => () => { if (restTimer.current) clearTimeout(restTimer.current); }, []);

    // App state outranks the nap: a mention wakes him.
    useEffect(() => {
        setBrain(s => applySignal(s, signal));
    }, [signal]);

    const settle = useCallback((next: BrainState) => {
        setBrain(next);
        if (restTimer.current) clearTimeout(restTimer.current);
        if (shouldArmRest(next)) {
            restTimer.current = setTimeout(() => setBrain(s => onRest(s)), REST_MS);
        }
    }, []);

    const interceptRef = useRef(interceptPoke);
    useEffect(() => { interceptRef.current = interceptPoke; });

    const poke = useCallback((e?: React.MouseEvent) => {
        if (!interactive) return;
        const forced = interceptRef.current?.(e?.timeStamp) ?? null;
        if (forced) {
            setReaction(forced);
            setWig(w => w + 1);
            return;
        }
        // Side effects OUTSIDE the state updater (StrictMode double-invokes
        // updaters); brainRef is advanced eagerly so rapid pokes never read a
        // stale count.
        const next = onPoke(brainRef.current);
        brainRef.current = next;
        setBrain(next);
        const r = pokeReaction(next.pokes);
        setReaction(r);
        if (r !== 'none') setWig(w => w + 1);
        if (restTimer.current) clearTimeout(restTimer.current);
        if (shouldArmRest(next)) {
            restTimer.current = setTimeout(() => setBrain(s => onRest(s)), REST_MS);
        }
        onPokeCb?.(next.pokes);
    }, [interactive, onPokeCb]);

    // Flail and squish put classes on the SVG (limb kicks / the ink cloud),
    // which REPLACE or overlay the idle rig while set — drop them once the
    // one-shot finishes so the sway resumes and the ink can replay next time.
    useEffect(() => {
        if (reaction !== 'flail' && reaction !== 'squish') return;
        const t = setTimeout(() => setReaction('none'), reaction === 'squish' ? 1500 : 650);
        return () => clearTimeout(t);
    }, [reaction, wig]);

    const hoverWake = useCallback(() => {
        if (!interactive) return;
        settle(onWake(brainRef.current));
    }, [interactive, settle]);
    // Latest-brain ref so hoverWake doesn't need brain in deps (which would
    // re-create the handler every poke).
    const brainRef = useRef(brain);
    useEffect(() => { brainRef.current = brain; }, [brain]);

    // The wave sequence — arm raise, mid-wave blink, settle back. Shared by
    // the once-per-session mount hello (450ms lead-in) and the controlled
    // `wave` prop (immediate — celebrations react to a state change).
    const wavingRef = useRef(false);
    const waveTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
    useEffect(() => () => waveTimers.current.forEach(clearTimeout), []);
    const playWave = useCallback((lead: number) => {
        if (wavingRef.current || reducedMotion()) return;
        wavingRef.current = true;
        const timers = waveTimers.current;
        timers.push(setTimeout(() => {
            setWave(true);
            setBrain(s => (s.mood === 'awake' ? { ...s, mood: 'happy' } : s));
            timers.push(setTimeout(() => {
                setBlink(true);
                timers.push(setTimeout(() => setBlink(false), 150));
            }, 2450));
            timers.push(setTimeout(() => {
                setWave(false);
                wavingRef.current = false;
                setBrain(s => (s.mood === 'happy' ? { mood: 'awake', pokes: s.pokes } : s));
            }, 3300));
        }, lead));
    }, []);

    // Wave once per session — the excited hello. Skipped under reduced motion.
    useEffect(() => {
        if (!waveOnMount || wavedThisSession || reducedMotion()) return;
        wavedThisSession = true;
        playWave(450);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Controlled celebration wave — plays on mount-with-true and on every
    // false→true edge, session guard not consulted.
    useEffect(() => {
        if (waveProp) playWave(0);
    }, [waveProp, playWave]);

    // Randomized blink loop — reduced-motion checked at schedule time so an
    // OS toggle mid-session takes effect at the next beat.
    useEffect(() => {
        let t: ReturnType<typeof setTimeout> | undefined;
        let closeT: ReturnType<typeof setTimeout> | undefined;
        // No timer at all while the idle-motion gate is resting: it restarts when the gate wakes.
        const loop = () => {
            if (t !== undefined || !isMotionActive()) return;
            t = setTimeout(() => {
                t = undefined;
                if (!reducedMotion() && isMotionActive()) {
                    setBlink(true);
                    closeT = setTimeout(() => setBlink(false), 130);
                }
                loop();
            }, nextBlinkDelay(Math.random()));
        };
        loop();
        const off = onMotionChange(active => {
            if (active) loop();
            else if (t !== undefined) { clearTimeout(t); t = undefined; }
        });
        return () => { off(); clearTimeout(t); clearTimeout(closeT); };
    }, []);

    // Idle perk loop — an occasional flicker of autonomous life. Randomized
    // 14-26s cadence, skipped while asleep/waving/reduced-motion, and only
    // when the host says lively (its ambience switch).
    const [perk, setPerk] = useState(false);
    useEffect(() => {
        if (!lively) return;
        let t: ReturnType<typeof setTimeout> | undefined;
        let clearT: ReturnType<typeof setTimeout> | undefined;
        const loop = () => {
            if (t !== undefined || !isMotionActive()) return;
            t = setTimeout(() => {
                t = undefined;
                if (!reducedMotion() && isMotionActive() && brainRef.current.mood !== 'asleep') {
                    setPerk(true);
                    clearT = setTimeout(() => setPerk(false), 750);
                }
                loop();
            }, 14_000 + Math.random() * 12_000);
        };
        loop();
        const off = onMotionChange(active => {
            if (active) loop();
            else if (t !== undefined) { clearTimeout(t); t = undefined; }
        });
        return () => { off(); clearTimeout(t); clearTimeout(clearT); };
    }, [lively]);

    // App-wide mascot cue (the `cuttlefish` egg, etc.) → wiggle.
    useMascotCue(useCallback(() => { setReaction('wiggle'); setWig(w => w + 1); }, []));

    const asleep = mood === 'asleep';
    const happy = mood === 'happy';
    const closed = asleep || mood === 'sleepy' || blink;

    // A held face outranks the mood (and the blink: you can't blink at
    // someone you're cross with), but never sadness or sleep.
    const held = sad || asleep ? null : face;
    // A held face's brows (keysBrain heldBrows); 'blank' draws none, and a
    // held 'focus' / 'wide' still blinks (a blink is a beat, not a mood).
    const heldPair = heldBrows(held);
    const blinkThrough = blink && (held === 'focus' || held === 'wide');
    const browL = sad ? BROWS.sadL : blinkThrough ? BROWS.closedL : heldPair ? heldPair.l
        : closed ? BROWS.closedL : happy ? BROWS.happyL : BROWS.awakeL;
    const browR = sad ? BROWS.sadR : blinkThrough ? BROWS.closedR : heldPair ? heldPair.r
        : closed ? BROWS.closedR : happy ? BROWS.happyR : BROWS.awakeR;

    const svgCls = [
        'k2-svg',
        wave ? 'k2-wave' : '',
        reaction === 'flail' ? 'k2-flail' : '',
        perk && !wave ? 'k2-perk' : '',
        idleSway ? '' : 'k2-still',
        sad ? 'k2-sad' : asleep ? 'k2-asleep' : signal === 'alert' ? 'k2-alert' : signal === 'pulse' ? 'k2-pulse' : '',
        className ?? '',
    ].filter(Boolean).join(' ');

    // The root: a labelled image, or (asButton) a real button with the same
    // name. `k2-root` is the hook hosts style and query it by either way.
    const Root = asButton ? 'button' : 'span';
    const name = costume ? `${ariaLabel} ${COSTUME_LABEL[costume]}` : ariaLabel;
    return (
        <Root
            className={asButton ? 'k2-root k2-btn' : 'k2-root'}
            style={{ position: 'relative', display: 'inline-flex', width: fluid ? '100%' : undefined, cursor: interactive ? 'pointer' : undefined }}
            onClick={interactive ? poke : undefined}
            onMouseEnter={interactive ? hoverWake : undefined}
            {...(asButton ? { type: 'button' as const } : { role: 'img' })}
            aria-label={name}
        >
            {speech && !asleep && <span className="k2-speech">{speech}</span>}
            {/* The one-shot wrapper: its animation is replayed by the layout
                effect above (not by remounting: see there). */}
            <span
                ref={oneShotRef}
                className={wig && reaction !== 'none' && reaction !== 'flail' ? `k2-${reaction}` : ''}
                style={{ display: 'inline-block', width: fluid ? '100%' : undefined }}
            >
                <svg
                    className={svgCls}
                    width={fluid ? undefined : size}
                    height={fluid ? undefined : size * (92 / 110)}
                    style={fluid ? { width: '100%', height: 'auto', overflow: 'visible', color: signal === 'alert' ? 'var(--cl-keys-alert)' : 'var(--cl-lume)' } : { overflow: 'visible', color: signal === 'alert' ? 'var(--cl-keys-alert)' : 'var(--cl-lume)' }}
                    viewBox="0 0 110 92"
                    fill="none"
                >
                    <g className="k2-tilt">
                        {/* Four 3-segment limbs as single round-capped strokes —
                            joints are perfect circles, seamless at any bend. */}
                        <g fill="none" stroke="currentColor" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round">
                            <g className="k2-leg k2-leg-1"><line x1="29" y1="54" x2="29" y2="63" /><g className="k2-fore k2-fore-1"><line x1="29" y1="63" x2="29" y2="70" /><g className="k2-foot k2-foot-1"><line x1="29" y1="70" x2="29" y2="74" /></g></g></g>
                            <g className="k2-leg k2-leg-2"><line x1="46.3" y1="54" x2="46.3" y2="63" /><g className="k2-fore k2-fore-2"><line x1="46.3" y1="63" x2="46.3" y2="70" /><g className="k2-foot k2-foot-2"><line x1="46.3" y1="70" x2="46.3" y2="74" /></g></g></g>
                            <g className="k2-leg k2-leg-3"><line x1="63.6" y1="54" x2="63.6" y2="63" /><g className="k2-fore k2-fore-3"><line x1="63.6" y1="63" x2="63.6" y2="70" /><g className="k2-foot k2-foot-3"><line x1="63.6" y1="70" x2="63.6" y2="74" /></g></g></g>
                            <g className="k2-leg k2-leg-4"><line x1="80.9" y1="54" x2="80.9" y2="63" /><g className="k2-fore k2-fore-4"><line x1="80.9" y1="63" x2="80.9" y2="70" /><g className="k2-foot k2-foot-4"><line x1="80.9" y1="70" x2="80.9" y2="74" /></g></g></g>
                        </g>
                        {/* The dome — his head. */}
                        <path d="M21 48 A34 34 0 0 1 89 48 L89 53 L21 53 Z" fill="currentColor" />
                        {/* The W-brows — his eyes, the only face he has.
                            k2-eyes is the hook a host moves them by (the Home
                            deck's glance and look-at-the-pointer). */}
                        <g className="k2-eyes" stroke="var(--cl-keys-ink)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" fill="none">
                            {held !== 'blank' && (
                                <>
                                    <path className="k2-brow" d={browL} />
                                    <path className="k2-brow" d={browR} />
                                </>
                            )}
                        </g>
                        {/* A single small tear — understated, not overdone
                            (carried over from OfflineScreen's sad face). */}
                        {sad && <path d="M40 45 q-2 5 0 7.5 q2 -2.5 0 -7.5" fill="var(--cl-lume-hi)" opacity="0.85" />}
                        {/* The day's hat (Halloween, New Year, the birthday). */}
                        {costume && <KeysCostume costume={costume} />}
                    </g>
                    {reaction === 'squish' && (
                        <g className="k2-ink" fill="var(--cl-keys-ink)">
                            <circle cx="38" cy="80" r="6" />
                            <circle cx="58" cy="84" r="8" />
                            <circle cx="74" cy="79" r="5" />
                        </g>
                    )}
                    {showMentionBadge(signal, sad, asleep) && (
                        // The @mention cue (Light theme only, shown by keys.css):
                        // a coral badge at his shoulder, shape + colour, so he
                        // stays teal. Static unless motion is allowed.
                        <g className="k2-badge" aria-hidden="true">
                            <circle cx="89" cy="17" r="12.5" fill="var(--cl-danger-text)" stroke="var(--cl-pure-white)" strokeWidth="2.5" />
                            <text x="89" y="22.6" textAnchor="middle" fontFamily="var(--cl-font-display)" fontWeight="700" fontSize="16" fill="var(--cl-pure-white)">@</text>
                        </g>
                    )}
                    {asleep && (
                        <g className="k2-zzz" fontFamily="var(--cl-font-display)" fontWeight="600" fill="currentColor">
                            <text x="90" y="20" fontSize="13">{i18n.t('z')}</text>
                            <text x="95" y="9" fontSize="17" style={{ animationDelay: '.8s' }}>{i18n.t('z')}</text>
                        </g>
                    )}
                </svg>
            </span>
        </Root>
    );
};

export default Keys;
