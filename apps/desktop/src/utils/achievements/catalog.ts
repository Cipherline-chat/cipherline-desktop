/**
 * The achievement catalog: names, descriptions and the UNLOCK RULES.
 *
 * `id` / `tier` / `secret` are MIRRORED BY HAND in
 * `apps/api/src/achievements/achievement-registry.ts`; `catalog.test.ts` reads
 * that file and fails on drift. Ids are stable and never reused.
 *
 * TRUST MODEL: progress is counted on this device from events the client
 * already sees, and unlocks are client-attested (a modified client can claim
 * anything). That is accepted because achievements may drive COSMETICS ONLY
 * (the profile level: showcase slots + decoration colours, see
 * utils/profileExtras.ts): never a badge, limit, permission or entitlement.
 * Do not change that without moving the checks server-side.
 *
 * Rules are mostly long-term. The four STARTERS at the top are the exception:
 * a new account earns them in its first day or two, so the list is not all
 * locked on day one. They read only signals the device already has (its own
 * message / call counters, the verified set) or that are already
 * public (whether your profile has a banner, theme colours, decoration or effect), so they add no metadata.
 * `progress` is the only place a rule lives:
 * unlocked <=> current >= target, and the same numbers drive the progress bar
 * (self only, never sent anywhere).
 */
import type { Totals } from './state';
import * as i18n from '../../i18n';

export type AchievementTier = 'bronze' | 'silver' | 'gold';

/** How a progress number is shown. */
export type ProgressUnit = 'hours' | 'minutes' | 'count' | 'days' | 'people';

export interface Progress {
    current: number;
    target: number;
}

export interface AchievementDef {
    id: string;
    name: string;
    description: string;
    tier: AchievementTier;
    secret: boolean;
    /** A first-day achievement: the locked list puts these first (they are the next step). */
    starter?: true;
    /** Key into the icon map in AchievementsPanel (kept out of here so this stays node-testable). */
    icon: string;
    unit: ProgressUnit;
    progress: (t: Totals) => Progress;
}

const at = (current: number, target: number): Progress => ({ current, target });

export const ACHIEVEMENTS: readonly AchievementDef[] = [
    // Starters: a new account's first day or two. All bronze.
    { id: 'msgs-10', starter: true, get name() { return i18n.t('Message in a Bottle'); }, tier: 'bronze', secret: false, icon: 'message', unit: 'count',
      get description() { return i18n.t('Send 10 messages.'); }, progress: t => at(t.messages, 10) },
    { id: 'voice-10m', starter: true, get name() { return i18n.t('Testing the Waters'); }, tier: 'bronze', secret: false, icon: 'mic', unit: 'minutes',
      get description() { return i18n.t('Spend 10 minutes in a call or voice channel.'); }, progress: t => at(t.voiceMinutes, 10) },
    { id: 'profile-custom', starter: true, get name() { return i18n.t('New Face'); }, tier: 'bronze', secret: false, icon: 'portrait', unit: 'count',
      get description() { return i18n.t('Customize your profile.'); }, progress: t => at(t.profileCustom, 1) },
    { id: 'verify-1', starter: true, get name() { return i18n.t('Handshake'); }, tier: 'bronze', secret: false, icon: 'shield', unit: 'count',
      get description() { return i18n.t('Verify a safety number with a friend.'); }, progress: t => at(t.verified, 1) },
    { id: 'voice-100h', get name() { return i18n.t('Deep Listener'); }, tier: 'bronze', secret: false, icon: 'mic', unit: 'hours',
      get description() { return i18n.t('Spend 100 hours in calls and voice channels.'); }, progress: t => at(t.voiceHours, 100) },
    { id: 'voice-500h', get name() { return i18n.t('Abyssal Voice'); }, tier: 'silver', secret: false, icon: 'mic', unit: 'hours',
      get description() { return i18n.t('Spend 500 hours in calls and voice channels.'); }, progress: t => at(t.voiceHours, 500) },
    { id: 'voice-2000h', get name() { return i18n.t('Foghorn'); }, tier: 'gold', secret: false, icon: 'mic', unit: 'hours',
      get description() { return i18n.t('Spend 2,000 hours in calls and voice channels.'); }, progress: t => at(t.voiceHours, 2000) },
    { id: 'marathon-call', get name() { return i18n.t('Marathon'); }, tier: 'silver', secret: false, icon: 'timer', unit: 'hours',
      get description() { return i18n.t('Stay connected to a single call for 6 hours straight.'); }, progress: t => at(t.longestCallHours, 6) },
    { id: 'host-8', get name() { return i18n.t('Full House'); }, tier: 'silver', secret: false, icon: 'users', unit: 'people',
      get description() { return i18n.t('Start a call that reaches 8 or more people at once.'); }, progress: t => at(t.hostedPeak, 8) },
    { id: 'crowd-20', get name() { return i18n.t('Packed Hall'); }, tier: 'gold', secret: false, icon: 'users', unit: 'people',
      get description() { return i18n.t('Be in a call with 20 or more people at once.'); }, progress: t => at(t.peakCallPeople, 20) },
    { id: 'streak-30', get name() { return i18n.t('Regular'); }, tier: 'bronze', secret: false, icon: 'flame', unit: 'days',
      get description() { return i18n.t('Be active 30 days in a row (a message sent or time in a call).'); }, progress: t => at(t.bestStreak, 30) },
    { id: 'streak-100', get name() { return i18n.t('Tide Keeper'); }, tier: 'silver', secret: false, icon: 'flame', unit: 'days',
      get description() { return i18n.t('Be active 100 days in a row.'); }, progress: t => at(t.bestStreak, 100) },
    { id: 'streak-365', get name() { return i18n.t('Evergreen'); }, tier: 'gold', secret: false, icon: 'flame', unit: 'days',
      get description() { return i18n.t('Be active 365 days in a row.'); }, progress: t => at(t.bestStreak, 365) },
    { id: 'verify-5', get name() { return i18n.t('Trust Anchor'); }, tier: 'bronze', secret: false, icon: 'shield', unit: 'count',
      get description() { return i18n.t('Verify safety numbers with 5 friends.'); }, progress: t => at(t.verified, 5) },
    { id: 'verify-15', get name() { return i18n.t('Chain of Trust'); }, tier: 'silver', secret: false, icon: 'shield', unit: 'count',
      get description() { return i18n.t('Verify safety numbers with 15 friends.'); }, progress: t => at(t.verified, 15) },
    { id: 'verify-30', get name() { return i18n.t('Web of Trust'); }, tier: 'gold', secret: false, icon: 'shield', unit: 'count',
      get description() { return i18n.t('Verify safety numbers with 30 friends.'); }, progress: t => at(t.verified, 30) },
    { id: 'servers-10', get name() { return i18n.t('Wanderer'); }, tier: 'silver', secret: false, icon: 'server', unit: 'count',
      get description() { return i18n.t('Send messages in 10 different servers.'); }, progress: t => at(t.servers, 10) },
    { id: 'msgs-5000', get name() { return i18n.t('Wordsmith'); }, tier: 'bronze', secret: false, icon: 'message', unit: 'count',
      get description() { return i18n.t('Send 5,000 messages.'); }, progress: t => at(t.messages, 5000) },
    { id: 'msgs-50000', get name() { return i18n.t('Chronicler'); }, tier: 'gold', secret: false, icon: 'message', unit: 'count',
      get description() { return i18n.t('Send 50,000 messages.'); }, progress: t => at(t.messages, 50000) },
    { id: 'eggs-30', get name() { return i18n.t('Egg Collector'); }, tier: 'silver', secret: false, icon: 'egg', unit: 'count',
      get description() { return i18n.t('Find 30 easter eggs.'); }, progress: t => at(t.eggs, 30) },
    { id: 'eggs-50', get name() { return i18n.t('Shell Shocked'); }, tier: 'gold', secret: false, icon: 'egg', unit: 'count',
      get description() { return i18n.t('Find 50 easter eggs.'); }, progress: t => at(t.eggs, 50) },
    { id: 'year-1', get name() { return i18n.t('Barnacle'); }, tier: 'bronze', secret: false, icon: 'calendar', unit: 'days',
      get description() { return i18n.t('Be a member for one year.'); }, progress: t => at(t.accountAgeDays, 365) },
    { id: 'year-2', get name() { return i18n.t('Old Salt'); }, tier: 'gold', secret: false, icon: 'calendar', unit: 'days',
      get description() { return i18n.t('Be a member for two years.'); }, progress: t => at(t.accountAgeDays, 730) },
    { id: 'game-200h', get name() { return i18n.t('Main Character'); }, tier: 'silver', secret: false, icon: 'gamepad', unit: 'hours',
      get description() { return i18n.t('Play a single game for 200 hours.'); }, progress: t => at(t.bestGameHours, 200) },
    { id: 'games-15', get name() { return i18n.t('Variety Pack'); }, tier: 'bronze', secret: false, icon: 'gamepad', unit: 'count',
      get description() { return i18n.t('Play 15 different games for at least an hour each.'); }, progress: t => at(t.gamesPlayed, 15) },
    { id: 'fives-10', get name() { return i18n.t('Fin Five'); }, tier: 'bronze', secret: false, icon: 'hand', unit: 'count',
      get description() { return i18n.t('Give out 10 high fives.'); }, progress: t => at(t.highFives, 10) },
    { id: 'fives-100', get name() { return i18n.t('Flipper Slap'); }, tier: 'silver', secret: false, icon: 'hand', unit: 'count',
      get description() { return i18n.t('Give out 100 high fives.'); }, progress: t => at(t.highFives, 100) },
    { id: 'fives-1000', get name() { return i18n.t('Starfish'); }, tier: 'gold', secret: false, icon: 'hand', unit: 'count',
      get description() { return i18n.t('Give out 1,000 high fives.'); }, progress: t => at(t.highFives, 1000) },
    // Secret: shown as "???" until unlocked.
    { id: 'night-shift', get name() { return i18n.t('Night Shift'); }, tier: 'silver', secret: true, icon: 'moon', unit: 'hours',
      get description() { return i18n.t('Spend 10 hours in calls between 2 and 5 in the morning.'); }, progress: t => at(t.lateNightHours, 10) },
    { id: 'echo-chamber', get name() { return i18n.t('Echo Chamber'); }, tier: 'bronze', secret: true, icon: 'ear', unit: 'hours',
      get description() { return i18n.t('Spend 3 hours alone in a call.'); }, progress: t => at(t.aloneHours, 3) },
    { id: 'fleet', get name() { return i18n.t('Fleet'); }, tier: 'silver', secret: true, icon: 'laptop', unit: 'count',
      get description() { return i18n.t('Be active on 3 different devices.'); }, progress: t => at(t.activeDevices, 3) },
];

const BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
export const achievementById = (id: string): AchievementDef | undefined => BY_ID.get(id);
export const ACHIEVEMENT_IDS: readonly string[] = ACHIEVEMENTS.map(a => a.id);

/** Every achievement whose rule is met by `t` (pure; the caller diffs against what is already unlocked). */
export function satisfied(t: Totals): string[] {
    return ACHIEVEMENTS.filter(a => {
        const p = a.progress(t);
        return p.current >= p.target;
    }).map(a => a.id);
}
