/**
 * §39 the sound side of proximity: per person, how much of MY volume for them I hear (`v`, 0 to 1) and where (`pan`, -1 to 1).
 * hooks/useParticipantAudio reads it; no app code and no React in here.
 *
 *  - A person on the plain <audio> element keeps that path: the factor goes into element.volume, stepped over RAMP_MS.
 *  - A person on the Web Audio graph gets two gains after their volume (left, right), ramped on the audio clock.
 *  - Pan needs the graph. Moving somebody there rebuilds their playback, so it waits until they are quiet (or unheard),
 *    and they stay there while proximity is on: nothing is rebuilt while somebody talks.
 *  - Never louder than my own volume: both sides are v x min(1, 1 -/+ pan), which is never above v.
 */
export interface Mix { v: number; pan: number }
export const UNITY: Mix = Object.freeze({ v: 1, pan: 0 });

/** Long enough that a jump from full to silent does not click, short enough for 10 updates a second. */
export const RAMP_MS = 120;
/** Element steps. 12 per ramp: the largest step is 1/12 of the change. */
export const STEP_MS = 10;
/** A pan this small is not worth moving somebody to the graph. */
export const PAN_MIN = 0.05;
/** Unheard enough to be moved without anybody noticing. */
const SILENT_V = 0.02;
/** Out of range below this, back in above the other (no flicker at the edge). */
export const FAR_BELOW = 0.05;
export const NEAR_ABOVE = 0.1;
const LATCH_CHECK_MS = 100;

const clamp = (n: number, lo: number, hi: number) => (Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : hi);

export function sideGains(m: Mix): { l: number; r: number } {
    return { l: m.v * Math.min(1, 1 - m.pan), r: m.v * Math.min(1, 1 + m.pan) };
}

interface Ramp { from: number; to: number; at: number }

const targets = new Map<string, Mix>();
const ramps = new Map<string, Ramp>();
const panned = new Set<string>();
const far = new Set<string>();
const gainListeners = new Set<(identity: string) => void>();
const stateListeners = new Set<() => void>();
let stepTimer: ReturnType<typeof setInterval> | null = null;
let latchTimer: ReturnType<typeof setInterval> | null = null;
let version = 0;
let quiet: (identity: string) => boolean = () => true;

const now = () => performance.now();
const bumpState = () => { version++; for (const l of [...stateListeners]) l(); };

/** The call says who is not talking right now; used only to choose the moment to move somebody to the graph. */
export function setQuietProbe(fn: ((identity: string) => boolean) | null): void { quiet = fn ?? (() => true); }

export function targetOf(identity: string): Mix { return targets.get(identity) ?? UNITY; }

/** The factor on the element right now (on its way to the target). */
export function elementFactor(identity: string): number {
    const r = ramps.get(identity);
    if (!r) return targetOf(identity).v;
    const k = clamp((now() - r.at) / RAMP_MS, 0, 1);
    return r.from + (r.to - r.from) * k;
}

/** True while this person has, or is still coming back from, a factor or a pan: the graph needs its two gains. */
export const touches = (identity: string): boolean => targets.has(identity) || ramps.has(identity) || panned.has(identity);
export const isPanned = (identity: string): boolean => panned.has(identity);
export const isFar = (identity: string): boolean => far.has(identity);
/** Changes when `isFar` or `isPanned` may answer differently. */
export const mixVersion = (): number => version;

export function onGain(l: (identity: string) => void): () => void { gainListeners.add(l); return () => { gainListeners.delete(l); }; }
export function onMixState(l: () => void): () => void { stateListeners.add(l); return () => { stateListeners.delete(l); }; }

const tell = (identity: string) => { for (const l of [...gainListeners]) l(identity); };

function step(): void {
    const t = now();
    for (const [id, r] of [...ramps]) {
        if (t - r.at >= RAMP_MS) ramps.delete(id);
        tell(id);
    }
    if (!ramps.size && stepTimer) { clearInterval(stepTimer); stepTimer = null; }
}

/** Moves people to the graph (pan wanted) or back (none wanted), only while they are quiet or unheard. */
function latch(): void {
    let moved = false;
    let waiting = false;
    const ids = new Set([...panned, ...targets.keys()]);
    for (const id of ids) {
        // Once on the graph somebody stays while the app still names them: a pan passing 0 must not move them back.
        const want = targets.has(id) && (panned.has(id) || Math.abs(targetOf(id).pan) >= PAN_MIN);
        if (want === panned.has(id)) continue;
        if (!quiet(id) && elementFactor(id) > SILENT_V) { waiting = true; continue; }
        if (want) panned.add(id); else panned.delete(id);
        moved = true;
        tell(id);
    }
    if (moved) bumpState();
    if (!waiting && latchTimer) { clearInterval(latchTimer); latchTimer = null; }
    else if (waiting && !latchTimer) latchTimer = setInterval(latch, LATCH_CHECK_MS);
}

/**
 * The whole picture: who is not in `next` is at my own volume again. An empty map is "proximity off", which ramps everybody
 * back (and moves the panned ones back once they are quiet).
 */
export function applyMix(next: ReadonlyMap<string, Mix>): void {
    let farChanged = false;
    for (const id of new Set([...targets.keys(), ...next.keys()])) {
        const want = next.get(id);
        const to: Mix = want ? { v: clamp(want.v, 0, 1), pan: clamp(want.pan, -1, 1) || 0 } : UNITY;
        const was = targetOf(id);
        if (to.v !== was.v) ramps.set(id, { from: elementFactor(id), to: to.v, at: now() });
        if (want) targets.set(id, to); else targets.delete(id);
        const isOut = !!want && (to.v < FAR_BELOW || (far.has(id) && to.v < NEAR_ABOVE));
        if (isOut !== far.has(id)) { if (isOut) far.add(id); else far.delete(id); farChanged = true; }
        if (to.v !== was.v || to.pan !== was.pan || !want) tell(id);
    }
    if (ramps.size && !stepTimer) stepTimer = setInterval(step, STEP_MS);
    if (farChanged) bumpState();
    latch();
}

/** The call is over (or tests): forget everything, nothing to ramp. */
export function resetMix(): void {
    targets.clear(); ramps.clear(); panned.clear(); far.clear();
    if (stepTimer) clearInterval(stepTimer);
    if (latchTimer) clearInterval(latchTimer);
    stepTimer = latchTimer = null;
    bumpState();
}

// ── the graph ────────────────────────────────────────────────────────────────

interface Sides { l: number; r: number }
export interface Stage { left: GainNode; right: GainNode; out: ChannelMergerNode; ramp: { from: Sides; to: Sides; at: number } }

/**
 * Two gains and a merger between `from` (my volume for the person, a mono voice) and `to`. At 1/1 the output is what the
 * direct connection gave (both ears the same voice), so putting it in while somebody talks cannot be heard.
 */
export function buildStage(ctx: BaseAudioContext, from: AudioNode, to: AudioNode, start: Sides): Stage {
    const left = ctx.createGain();
    const right = ctx.createGain();
    const out = ctx.createChannelMerger(2);
    left.gain.value = start.l;
    right.gain.value = start.r;
    from.connect(left);
    from.connect(right);
    left.connect(out, 0, 0);
    right.connect(out, 0, 1);
    out.connect(to);
    return { left, right, out, ramp: { from: { ...start }, to: { ...start }, at: 0 } };
}

/** Where the stage's gains are at time `at` of its context. */
export function stageAt(stage: Stage, at: number): Sides {
    const { from, to, at: t0 } = stage.ramp;
    const k = clamp((at - t0) / (RAMP_MS / 1000), 0, 1);
    return { l: from.l + (to.l - from.l) * k, r: from.r + (to.r - from.r) * k };
}

/** Ramp to `to` from wherever the gains are now, also in the middle of the last ramp: no step when an update comes early. */
export function rampStage(stage: Stage, to: Sides, at: number): void {
    if (stage.ramp.to.l === to.l && stage.ramp.to.r === to.r) return;
    const from = stageAt(stage, at);
    for (const [p, was, next] of [[stage.left.gain, from.l, to.l], [stage.right.gain, from.r, to.r]] as const) {
        p.cancelScheduledValues(at);
        p.setValueAtTime(was, at);
        p.linearRampToValueAtTime(next, at + RAMP_MS / 1000);
    }
    stage.ramp = { from, to: { ...to }, at };
}

export function dropStage(stage: Stage): void {
    for (const n of [stage.left, stage.right, stage.out]) { try { n.disconnect(); } catch { /* already gone */ } }
}
