/**
 * Who gains or loses a call when its channel moves to another category.
 *
 * A channel follows its category's permissions (category tier, then sub-category, then its own), so dragging one can
 * open a private call to everybody or lock people out. This compares the two places role by role, through the SAME
 * resolver the permission editor uses, and says it in one or two lines BEFORE the move. The server decides either way.
 */
import { Permissions } from '@cipherline/shared';
import { mention, resolveEffective, type PermOverride, type PermRole, type PermTier } from './effectivePermissions';
import { t } from '../../../i18n';

const SEE = Permissions.VIEW_CHANNEL;
const JOIN = Permissions.VIEW_CHANNEL | Permissions.CONNECT;
const START = JOIN | Permissions.START_CALLS;
const LEVELS = [SEE, JOIN, START] as const;

/** 0 = cannot see it, 1 = sees it, 2 = may join, 3 = may start calls. */
export type CallAccess = 0 | 1 | 2 | 3;

/** One role or person, before and after. Unchanged ones are listed too: "@everyone except …" needs them. */
export interface AccessShift { name: string; everyone: boolean; from: CallAccess; to: CallAccess }

export interface AccessShiftInput {
    roles: readonly PermRole[];
    /** Overrides of the containers it sits in, outermost first (a sub-category's parent, then itself). */
    from: ReadonlyArray<readonly PermOverride[]>;
    to: ReadonlyArray<readonly PermOverride[]>;
    /** The channel's own overrides: they come along and still win. */
    own: readonly PermOverride[];
    /** An always-on voice channel has no "start". */
    voice?: boolean;
    /** Names of members an override in play mentions. */
    memberName?: (userId: string) => string | null;
    memberRoles?: (userId: string) => readonly string[];
}

export function accessShifts(o: AccessShiftInput): AccessShift[] {
    const tiers = (cats: ReadonlyArray<readonly PermOverride[]>): PermTier[] => [
        ...cats.map((overrides): PermTier => ({ kind: 'category', label: '', overrides })),
        { kind: 'channel', label: '', overrides: o.own },
    ];
    const before = tiers(o.from), after = tiers(o.to);
    const level = (t: readonly PermTier[], subject: Parameters<typeof resolveEffective>[1]): CallAccess => {
        const r = resolveEffective({ roles: o.roles, ownerUserId: null, tiers: t }, subject);
        return (o.voice ? LEVELS.slice(0, 2) : LEVELS).filter(bits => r.has(bits)).length as CallAccess;
    };
    const out: AccessShift[] = [];
    for (const r of [...o.roles].sort((a, b) => (a.is_everyone === b.is_everyone ? b.position - a.position : a.is_everyone ? -1 : 1))) {
        const s = { kind: 'role' as const, roleId: r.role_id };
        out.push({ name: r.is_everyone ? '@everyone' : mention(r.name), everyone: r.is_everyone, from: level(before, s), to: level(after, s) });
    }
    const people = new Set([...o.from.flat(), ...o.to.flat()].filter(x => x.target_kind === 'member').map(x => x.target_id));
    for (const userId of people) {
        const s = { kind: 'member' as const, userId, roleIds: o.memberRoles?.(userId) ?? [] };
        const from = level(before, s), to = level(after, s);
        if (from !== to) out.push({ name: o.memberName?.(userId) ?? t('one member'), everyone: false, from, to });
    }
    return out;
}

const list = (names: string[]) => (names.length > 4
    ? t('{names} and {count, plural, one {# more} other {# more}}', { names: names.slice(0, 3).join(', '), count: names.length - 3 })
    : names.join(', '));

/** The lines the question shows, most important first. Empty = nothing changes for anybody. */
export function accessShiftLines(shifts: readonly AccessShift[]): string[] {
    const everyone = shifts.find(s => s.everyone);
    const line = (keep: (s: AccessShift) => boolean, say: (names: string) => string): string[] => {
        const hit = shifts.filter(s => s.from !== s.to && keep(s));
        if (hit.length === 0) return [];
        if (!everyone || !hit.includes(everyone)) return [say(list([...new Set(hit.map(s => s.name))]))];
        // @everyone stands for every role that ends up the same; the others are named as exceptions.
        const except = [...new Set(shifts.filter(s => !s.everyone && s.to !== everyone.to).map(s => s.name))];
        return [say(except.length ? t('@everyone except {names}', { names: list(except) }) : '@everyone')];
    };
    return [
        ...line(s => s.from > 0 && s.to === 0, names => t('No longer able to see it: {names}', { names })),
        ...line(s => s.from === 0 && s.to >= 2, names => t('Now able to see and join it: {names}', { names })),
        ...line(s => s.from === 0 && s.to === 1, names => t('Now able to see it, not join: {names}', { names })),
        ...line(s => s.from >= 2 && s.to === 1, names => t('Still able to see it, no longer able to join: {names}', { names })),
        ...line(s => s.from === 1 && s.to >= 2, names => t('Now able to join it: {names}', { names })),
        ...line(s => s.from === 3 && s.to === 2, names => t('Still able to join, no longer able to start calls: {names}', { names })),
        ...line(s => s.from === 2 && s.to === 3, names => t('Now able to start calls in it: {names}', { names })),
    ];
}
