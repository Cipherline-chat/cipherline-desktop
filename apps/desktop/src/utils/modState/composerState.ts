/**
 * ONE function decides what sits where the composer goes (SPEC section 9.2 "Composer priority"). Highest first:
 *
 *   1. not a member any more (kicked / banned)        -> page    ModStatePage, no composer
 *   2. app too old for this channel's rules           -> update  Update bar
 *   3. rules not accepted (gate && !accepted)         -> rules   rules gate card
 *   4. on hold (trap / lockdown overlay)              -> hold    hold bar
 *   5. timed out                                      -> timeout timeout bar
 *   6. lockdown, only staff can chat (and I am not)   -> lockdown lockdown bar (added 2026-12-01: was a refused send + toast)
 *   7. channel paused (per-channel lock)              -> paused  paused bar with the moderators' note
 *   8. otherwise                                      -> live    the composer, with a hint above it (a blocked draft first, then slowmode)
 *
 * PURE and clock-free (`now` is an input), so every state and every precedence is a table test. UX only: the server enforces all of
 * it, this just shows the reason instead of a composer that would be refused. An expired timeout or quarantine is skipped, never
 * shown ("until 4:40 PM" at 4:41 PM would be a lie), so the composer comes back the moment the clock passes the end even before the
 * confirming refetch lands.
 */
import { Permissions } from '@cipherline/shared';
import { restrictionActive, type MemberRestriction } from './memberState';

export interface ComposerStateInput {
    now: number;
    /** I am not an active member of this server (kicked / banned / left). */
    removed: boolean;
    /** The channel's rules need a newer engine than this app (`412 RULESET_ENGINE_TOO_OLD` / `fail_closed: unsupported`). */
    engineTooOld: boolean;
    /** The server's rules gate is on and I have not accepted the current version. */
    rulesNeedAccept: boolean;
    /** True when I accepted an older version (the card then says "updated its rules"). */
    rulesChanged?: boolean;
    restriction: MemberRestriction | null;
    /**
     * The server is locked down with "only staff can chat" and I am not staff here (owner, Administrator, or a moderation bit in this
     * channel: the server's own test). `until` null = until a moderator ends it.
     */
    lockdownStaffOnly?: { until: number | null } | null;
    /**
     * The channel was paused by a moderator (`GET channels/:cid/lock`). `until` null = until a moderator reopens it. `lockdown` = the
     * server lockdown holds it, which pauses every chat channel at once (so the bar must not say other channels are open).
     */
    channelLock?: { until: number | null; note: string | null; by?: LockBy; lockdown?: boolean } | null;
    /** A pre-send rule stops the current draft (the note text), or null. */
    blockedNote?: string | null;
    /** Milliseconds until slowmode lets me send again (0 = now). */
    slowmodeLeftMs?: number;
}

/** Who paused a channel: a person with the moderator bits, or an automation (a schedule runs automations too). Absent = the server did not say. */
export type LockBy = 'moderator' | 'automation';

export type ComposerState =
    | { kind: 'page' }
    | { kind: 'update' }
    | { kind: 'rules'; changed: boolean }
    | { kind: 'hold'; hold: 'hold' | 'quarantine'; until: number | null }
    | { kind: 'timeout'; until: number; reasonPublic: string | null; caseNumber: number | null; appealable: boolean }
    | { kind: 'lockdown'; until: number | null }
    | { kind: 'paused'; until: number | null; note: string | null; by?: LockBy; lockdown?: true }
    | { kind: 'live'; hint: null | { kind: 'blocked'; text: string } | { kind: 'slowmode'; leftMs: number } };

export function resolveComposerState(i: ComposerStateInput): ComposerState {
    if (i.removed) return { kind: 'page' };
    if (i.engineTooOld) return { kind: 'update' };
    if (i.rulesNeedAccept) return { kind: 'rules', changed: !!i.rulesChanged };

    const r = i.restriction;
    if (r && restrictionActive(r, i.now)) {
        if (r.kind === 'hold') return { kind: 'hold', hold: 'hold', until: null };
        if (r.kind === 'quarantine') return { kind: 'hold', hold: 'quarantine', until: r.until };
        if (r.kind === 'timeout' && r.until !== null) {
            return { kind: 'timeout', until: r.until, reasonPublic: r.reasonPublic, caseNumber: r.caseNumber, appealable: r.appealable };
        }
    }

    const ld = i.lockdownStaffOnly;
    if (ld && (ld.until === null || ld.until > i.now)) return { kind: 'lockdown', until: ld.until };

    const lock = i.channelLock;
    if (lock && (lock.until === null || lock.until > i.now)) {
        if (lock.lockdown) return { kind: 'paused', until: lock.until, note: null, lockdown: true };
        return { kind: 'paused', until: lock.until, note: lock.note, ...(lock.by ? { by: lock.by } : {}) };
    }

    if (i.blockedNote) return { kind: 'live', hint: { kind: 'blocked', text: i.blockedNote } };
    if ((i.slowmodeLeftMs ?? 0) > 0) return { kind: 'live', hint: { kind: 'slowmode', leftMs: i.slowmodeLeftMs as number } };
    return { kind: 'live', hint: null };
}

/** True for the states that REPLACE the composer (the editor stays mounted but hidden, so the draft survives; SPEC 9.1 Focus). */
export const replacesComposer = (s: ComposerState): boolean => s.kind !== 'live' && s.kind !== 'page';

/** Server-side permission bits a hold / timeout takes, mirrored for the hover toolbar ("Reactions come back at 4:40 PM"). */
export function pausedUntil(s: ComposerState): number | null {
    if (s.kind === 'timeout') return s.until;
    if (s.kind === 'hold') return s.until;
    if (s.kind === 'paused') return s.until;
    if (s.kind === 'lockdown') return s.until;
    return null;
}

/**
 * The server's lockdown "staff" test (apps/api modcases/honeypot.service.ts isHoneypotExempt, which the message route uses for
 * "only staff can chat"): Administrator or any moderation bit in this channel. The owner's channel permissions carry every bit.
 */
export const LOCKDOWN_STAFF_BITS = Permissions.ADMINISTRATOR | Permissions.MANAGE_SERVER | Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS
    | Permissions.MUTE_MEMBERS | Permissions.MANAGE_MESSAGES | Permissions.MANAGE_CHANNELS;
export const isLockdownStaff = (channelPerms: bigint | undefined): boolean => channelPerms !== undefined && (channelPerms & LOCKDOWN_STAFF_BITS) !== 0n;
