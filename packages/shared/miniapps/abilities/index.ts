/** The app abilities (contract §31), collected. `bridge`, `manifest`, `limits` and `errors` take them from here. */
import type { MethodSpec } from '../bridge';
import type { Schema } from '../schema';
import { accountContract, AccountLimits, AccountErrors } from './account';
import { filesContract, FilesLimits, FilesErrors } from './files';
import { helperContract, HelperLimits, HelperErrors } from './helper';
import { identityContract, IdentityLimits, IdentityErrors } from './identity';
import { linksContract, LinksLimits, LinksErrors } from './links';
import { liveContract, LiveLimits, LiveErrors } from './live';
import { messageContract, MessageLimits, MessageErrors } from './message';
import { proximityContract, ProximityLimits, ProximityErrors } from './proximity';
import { scopedContract, ScopedLimits, ScopedErrors } from './scoped';
import { smallContract, SmallLimits, SmallErrors } from './small';
import { statusContract, StatusLimits, StatusErrors } from './status';
import { ABILITY_CAPABILITIES, type AbilityCapability, type AbilityContract, type AbilityName } from './types';

export * from './types';
export * from './account';
export * from './files';
export * from './helper';
export * from './identity';
export * from './links';
export * from './live';
export * from './message';
export * from './proximity';
export * from './scoped';
export * from './small';
export * from './status';
export * from './phone-off';

export const ABILITIES: Record<AbilityName, AbilityContract> = {
    files: filesContract, links: linksContract, live: liveContract, identity: identityContract, account: accountContract,
    helper: helperContract, status: statusContract, proximity: proximityContract, message: messageContract, scoped: scopedContract,
    small: smallContract,
};
/**
 * §31.6: in an app Cipherline has not reviewed, members under 18 or of unknown age get none of these. An admin who lets
 * them open the app (`minors_can_open`) opens the app only, never these.
 */
export const ADULTS_ONLY_WHEN_UNREVIEWED: readonly AbilityName[] = ['identity', 'account', 'status', 'proximity'];
export const abilitiesBlockedFor = (tier: string, adult: boolean): AbilityName[] =>
    tier === 'unreviewed' && !adult ? [...ADULTS_ONLY_WHEN_UNREVIEWED] : [];
const all = Object.values(ABILITIES);
const merge = <T>(pick: (a: AbilityContract) => Record<string, T>): Record<string, T> => Object.assign({}, ...all.map(pick));

export const ABILITY_METHODS: Record<string, MethodSpec> = merge((a) => a.methods);
export const ABILITY_EVENTS: Record<string, Schema> = merge((a) => a.events);
export const ABILITY_PRESS_METHODS: readonly string[] = all.flatMap((a) => a.press);
export const ABILITY_PERSON_METHODS: readonly string[] = all.flatMap((a) => a.person);
export const ABILITY_LIMITS = {
    ...AccountLimits, ...FilesLimits, ...HelperLimits, ...IdentityLimits, ...LinksLimits, ...LiveLimits, ...MessageLimits,
    ...ProximityLimits, ...ScopedLimits, ...SmallLimits, ...StatusLimits,
} as const;
export const ABILITY_ERRORS = [
    ...AccountErrors, ...FilesErrors, ...HelperErrors, ...IdentityErrors, ...LinksErrors, ...LiveErrors, ...MessageErrors,
    ...ProximityErrors, ...ScopedErrors, ...SmallErrors, ...StatusErrors,
] as const;

const byMethod = new Map(all.flatMap((a) => Object.keys(a.methods).map((m) => [m, a.name] as const)));
const byEvent = new Map(all.flatMap((a) => Object.keys(a.events).map((e) => [e, a.name] as const)));
/** The ability a bridge method or event belongs to; undefined for everything that was there before. */
export const abilityOfMethod = (m: string): AbilityName | undefined => byMethod.get(m);
export const abilityOfEvent = (e: string): AbilityName | undefined => byEvent.get(e);
export const abilityOfCapability = (c: string): AbilityName | undefined => all.find((a) => (a.capabilities as readonly string[]).includes(c))?.name;
export const abilityOfFeature = (f: string): AbilityName | undefined => all.find((a) => a.features.includes(f))?.name;

/** Whether an app with these capabilities may be sent this ability event. */
export function abilityEventAllowed(ev: string, caps: readonly string[]): boolean {
    const name = byEvent.get(ev);
    if (!name) return false;
    const a = ABILITIES[name];
    const need = a.eventNeeds?.[ev];
    if (need) return caps.includes(need);
    // `transfer.progress` also follows a helper's files.
    if (ev === 'transfer.progress' && caps.includes('helper')) return true;
    // An ability that asks for nothing (`small`) has events any app may be sent.
    return !a.capabilities.length || a.capabilities.some((c) => caps.includes(c));
}
export const isAbilityCapability = (c: unknown): c is AbilityCapability => (ABILITY_CAPABILITIES as readonly unknown[]).includes(c);

/** Switched-off names as they arrive from anywhere: unknown words are dropped, so an older side never chokes on a newer one. */
export const parseAbilitiesOff = (v: unknown): AbilityName[] =>
    Array.isArray(v) ? (Object.keys(ABILITIES) as AbilityName[]).filter((n) => v.includes(n)) : [];
/** `features` without everything that belongs to a switched-off ability. */
export const featuresWithout = (features: readonly string[], off: readonly AbilityName[]): string[] => {
    const gone = new Set(off.flatMap((n) => ABILITIES[n]?.features ?? []));
    return features.filter((f) => !gone.has(f));
};
