/**
 * The off switches per phone (contract §31.4), so that a store's refusal never blocks the whole app (Apple guideline 4.7.2).
 * They add to everybody's switches and never take from them. Two are not abilities but stand for apps that are not
 * Cipherline's own, on a phone: `outside` (everybody may use the ones Cipherline reviewed) and `outside_own` (an app's maker
 * and their team, who test it, may try it there, reviewed or not). A computer has no list of its own.
 */
import { isFirstPartyAppId } from '../ids';
import { ABILITY_NAMES, type AbilityName } from './types';

export const PHONE_PLATFORMS = ['ios', 'android'] as const;
export type PhonePlatform = typeof PHONE_PLATFORMS[number];

export const PHONE_SWITCH_NAMES = [...ABILITY_NAMES, 'outside', 'outside_own'] as const;
export type PhoneSwitchName = AbilityName | 'outside' | 'outside_own';

/**
 * What is off on a phone while no admin has saved a list of their own for it: everything. Switching any of it on is a step
 * somebody takes when the phone apps that use it ship, never something a server roll does by itself.
 */
export const PHONE_OFF_DEFAULTS: Record<PhonePlatform, readonly PhoneSwitchName[]> = {
    ios: ['files', 'links', 'live', 'identity', 'account', 'helper', 'status', 'proximity', 'message', 'scoped', 'small', 'outside', 'outside_own'],
    android: ['files', 'links', 'live', 'identity', 'account', 'helper', 'status', 'proximity', 'message', 'scoped', 'small', 'outside', 'outside_own'],
};

/** `X-Cipherline-Platform` as a phone. Anything else is a computer (null). */
export const phonePlatformOf = (v: unknown): PhonePlatform | null => {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
    return (PHONE_PLATFORMS as readonly string[]).includes(s) ? (s as PhonePlatform) : null;
};

/** A saved list replaces the default exactly (an empty one: everything on). Anything that is not a list is the default. */
export const phoneOffList = (platform: PhonePlatform, saved: unknown): PhoneSwitchName[] =>
    Array.isArray(saved) ? PHONE_SWITCH_NAMES.filter((n) => saved.includes(n)) : [...PHONE_OFF_DEFAULTS[platform]];

/**
 * What `outside` covers: somebody else's app, or one that reaches the internet (`kind: connected`; as everywhere on the
 * server, anything that is not plainly `on_device` counts as that).
 */
export const isOutsideApp = (appId: string, kind: unknown): boolean => !isFirstPartyAppId(appId) || kind !== 'on_device';
