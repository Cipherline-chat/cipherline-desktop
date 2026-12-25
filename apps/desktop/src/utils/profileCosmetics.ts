/**
 * Avatar decorations + profile effects: the catalog, unlock rules, per-item
 * option schemas and seasonal windows.
 *
 * MIRRORS apps/api/src/auth/profile-cosmetics.catalog.ts (ids, rules, option
 * specs, seasons; the desktop and API share no source - `profileCosmetics.test.ts`
 * imports that file and fails on drift). The SERVER enforces the rules on
 * PATCH /auth/profile and POST /auth/cosmetics/claim; this module only drives
 * the picker (locked items say how to unlock them).
 * Nothing here is a paid perk: an item is free, an easter-egg unlock, a
 * profile-level unlock, an achievement unlock or a limited-time (seasonal) claim.
 *
 * The art for each id lives in components/ProfileCosmetics.tsx (decorations,
 * SVG) and components/cosmetics/effects/ (effects, canvas). An id this client
 * does not know renders nothing.
 */
import { formatDateTime } from './a11y/timeFormat';
import { EGG_IDS } from './eggProgress';
import { ACHIEVEMENTS } from './achievements/catalog';
import { t } from '../i18n';

export type UnlockRule =
    | { kind: 'free' }
    | { kind: 'egg'; egg: string }
    | { kind: 'eggs'; min: number }
    /** Profile level (utils/profileLevel.ts). Cosmetic-only: levels are client-attested. */
    | { kind: 'level'; min: number }
    /** One achievement (the server's achievement-registry). Cosmetic-only. */
    | { kind: 'achievement'; id: string }
    /** Limited time: claimable while SEASONS[season] runs, kept forever once claimed. */
    | { kind: 'seasonal'; season: string };

export interface CosmeticItem {
    id: string;
    label: string;
    rule: UnlockRule;
    /** One line for the picker's detail strip. */
    blurb?: string;
    /**
     * Still rendered and still equippable by accounts that hold it, but the
     * picker does not list it (the pre-options colour variants: the hue
     * option on the base item replaces them).
     */
    legacy?: true;
}

const FREE: UnlockRule = { kind: 'free' };
const HALLOWEEN: UnlockRule = { kind: 'seasonal', season: 'halloween-2026' };
const WINTER: UnlockRule = { kind: 'seasonal', season: 'winter-2026' };
const CHRISTMAS: UnlockRule = { kind: 'seasonal', season: 'christmas-2026' };
const MONTH_ONE: UnlockRule = { kind: 'seasonal', season: 'month-one-2026' };

// Unlock ladder (owner, 2026-10-26): three basic items per category are free,
// the rest are earned, and the best-looking are the hardest. A rule that gets
// stricter never takes an item away from an account that has it equipped (the
// server only checks a CHANGE; the picker keeps showing it as on).
export const AVATAR_DECORATIONS: readonly CosmeticItem[] = [
    { id: 'lume-ring', get label() { return t('Lume ring'); }, rule: FREE, get blurb() { return t('A clean ring of light with a glint that travels around it.'); } },
    { id: 'deep-dash', get label() { return t('Deep dash'); }, rule: FREE, get blurb() { return t('A dashed ring that turns slowly. Try Morse.'); } },
    { id: 'keys-peek', get label() { return t('Keys peeking'); }, rule: FREE, get blurb() { return t('Keys, peeking over the top of your avatar.'); } },
    { id: 'dive-bezel', get label() { return t('Dive bezel'); }, rule: { kind: 'level', min: 2 }, get blurb() { return t('A diver\'s watch bezel with a lume pip at twelve.'); } },
    { id: 'seagrass', get label() { return t('Seagrass'); }, rule: { kind: 'level', min: 3 }, get blurb() { return t('Long ribbons of eelgrass leaning in the current.'); } },
    { id: 'kelp', get label() { return t('Kelp'); }, rule: { kind: 'level', min: 4 }, get blurb() { return t('A kelp bed rising up your left side, swaying slowly.'); } },
    { id: 'sea-fan', get label() { return t('Sea fan'); }, rule: { kind: 'level', min: 6 }, get blurb() { return t('A gorgonian fan growing up behind you, every branch grown, never drawn.'); } },
    { id: 'neon-ring', get label() { return t('Neon'); }, rule: { kind: 'level', min: 7 }, get blurb() { return t('Two tubes of neon, bent around you, humming.'); } },
    { id: 'crystal-ring', get label() { return t('Crystal ring'); }, rule: { kind: 'level', min: 9 }, get blurb() { return t('A faceted band of crystal with light running through the cuts.'); } },
    { id: 'aurora-ring', get label() { return t('Aurora ring'); }, rule: { kind: 'eggs', min: 5 }, get blurb() { return t('Colors flowing around the ring.'); } },
    { id: 'star-chart', get label() { return t('Star chart'); }, rule: { kind: 'eggs', min: 12 }, get blurb() { return t('Your own constellations, charted around you.'); } },
    { id: 'abyss-halo', get label() { return t('Abyss halo'); }, rule: { kind: 'eggs', min: 20 }, get blurb() { return t('A halo breathing slowly in the dark.'); } },
    { id: 'manta', get label() { return t('Manta'); }, rule: { kind: 'eggs', min: 30 }, get blurb() { return t('A manta banking over your avatar, lit from above.'); } },
    { id: 'eclipse', get label() { return t('Eclipse'); }, rule: { kind: 'eggs', min: 40 }, get blurb() { return t('You are the moon: the corona streams out around you.'); } },
    { id: 'circlet', get label() { return t('Circlet'); }, rule: { kind: 'egg', egg: 'keys-finale-crown' }, get blurb() { return t('A circlet of light floating over you, its gems turning.'); } },
    { id: 'pearl-string', get label() { return t('Pearl string'); }, rule: { kind: 'achievement', id: 'verify-15' }, get blurb() { return t('A string of pearls, one for every safety number you checked.'); } },
    { id: 'orrery', get label() { return t('Orrery'); }, rule: { kind: 'achievement', id: 'msgs-50000' }, get blurb() { return t('Moons on a tilted orbit, passing behind you and in front.'); } },
    { id: 'jack-o-lantern', get label() { return t('Jack-o\'-lantern'); }, rule: HALLOWEEN, get blurb() { return t('A carved pumpkin with a candle that flickers.'); } },
    { id: 'bat-halo', get label() { return t('Bat halo'); }, rule: HALLOWEEN, get blurb() { return t('Bats circling you under a rising moon.'); } },
    { id: 'frost-crown', get label() { return t('Frost crown'); }, rule: WINTER, get blurb() { return t('Ice crystals growing along the top of your avatar.'); } },
    { id: 'santa-hat', get label() { return t('Santa hat'); }, rule: CHRISTMAS, get blurb() { return t('A felt hat with a fluffy brim, tipped over your avatar.'); } },
    { id: 'holiday-lights', get label() { return t('Holiday lights'); }, rule: CHRISTMAS, get blurb() { return t('A string of bulbs wound around you, glowing in turn.'); } },
    { id: 'holly-wreath', get label() { return t('Holly wreath'); }, rule: CHRISTMAS, get blurb() { return t('Holly leaves and berries, tied with a red bow.'); } },
    // Legacy colour variants (see CosmeticItem.legacy).
    { id: 'lume-ring-ember', get label() { return t('Lume ring, ember'); }, rule: { kind: 'level', min: 5 }, legacy: true },
    { id: 'deep-dash-ember', get label() { return t('Deep dash, ember'); }, rule: { kind: 'level', min: 5 }, legacy: true },
    { id: 'keys-peek-ember', get label() { return t('Keys peeking, ember'); }, rule: { kind: 'level', min: 5 }, legacy: true },
    { id: 'lume-ring-violet', get label() { return t('Lume ring, violet'); }, rule: { kind: 'level', min: 8 }, legacy: true },
    { id: 'deep-dash-violet', get label() { return t('Deep dash, violet'); }, rule: { kind: 'level', min: 8 }, legacy: true },
    { id: 'keys-peek-violet', get label() { return t('Keys peeking, violet'); }, rule: { kind: 'level', min: 8 }, legacy: true },
];

export const PROFILE_EFFECTS: readonly CosmeticItem[] = [
    { id: 'bubbles', get label() { return t('Bubbles'); }, rule: FREE, get blurb() { return t('Bubbles wobbling up through the card.'); } },
    { id: 'glimmer', get label() { return t('Glimmer'); }, rule: FREE, get blurb() { return t('Points of light that catch and fade.'); } },
    { id: 'plankton', get label() { return t('Plankton'); }, rule: FREE, get blurb() { return t('Tiny motes drifting up through the card.'); } },
    { id: 'sonar', get label() { return t('Sonar'); }, rule: { kind: 'level', min: 2 }, get blurb() { return t('A slow ping out from your avatar.'); } },
    { id: 'current', get label() { return t('Current'); }, rule: { kind: 'level', min: 4 }, get blurb() { return t('Threads of light carried on a deep current.'); } },
    { id: 'keepsake-rain', get label() { return t('Keepsake rain'); }, rule: { kind: 'level', min: 5 }, get blurb() { return t('Your avatar, or one of your own emojis, drifting down the card.'); } },
    { id: 'god-rays', get label() { return t('God rays'); }, rule: { kind: 'level', min: 7 }, get blurb() { return t('Shafts of sunlight reaching down, with motes caught in them.'); } },
    { id: 'confetti', get label() { return t('Confetti'); }, rule: { kind: 'egg', egg: 'konami' }, get blurb() { return t('A celebration that never quite ends.'); } },
    { id: 'bioluminescence', get label() { return t('Bioluminescence'); }, rule: { kind: 'eggs', min: 8 }, get blurb() { return t('Lights waking up across the card, in waves.'); } },
    { id: 'abyss-snow', get label() { return t('Abyss snow'); }, rule: { kind: 'eggs', min: 15 }, get blurb() { return t('Marine snow sinking into the deep.'); } },
    { id: 'shooting-stars', get label() { return t('Shooting stars'); }, rule: { kind: 'achievement', id: 'streak-30' }, get blurb() { return t('A starry banner, and now and then a streak across it.'); } },
    { id: 'aurora', get label() { return t('Aurora'); }, rule: { kind: 'achievement', id: 'streak-100' }, get blurb() { return t('Curtains of the northern lights folding over the card.'); } },
    { id: 'shoal', get label() { return t('Shoal'); }, rule: { kind: 'achievement', id: 'crowd-20' }, get blurb() { return t('A school of fish turning together around you.'); } },
    { id: 'harmonograph', get label() { return t('Harmonograph'); }, rule: { kind: 'achievement', id: 'voice-500h' }, get blurb() { return t('Two pendulums tuned to a musical interval, drawing in light.'); } },
    { id: 'web-of-trust', get label() { return t('Web of trust'); }, rule: { kind: 'achievement', id: 'verify-30' }, get blurb() { return t('A constellation that links up around you.'); } },
    { id: 'ghost-lights', get label() { return t('Ghost lights'); }, rule: HALLOWEEN, get blurb() { return t('Will-o\'-the-wisps drifting through the dark.'); } },
    { id: 'first-snow', get label() { return t('First snow'); }, rule: WINTER, get blurb() { return t('Big, slow snowflakes, every one different.'); } },
    { id: 'santa-sleigh', get label() { return t('Santa\'s sleigh'); }, rule: CHRISTMAS, get blurb() { return t('Santa and the reindeer flying past the moon, with snow falling.'); } },
    { id: 'wrapping-paper', get label() { return t('Wrapping paper'); }, rule: CHRISTMAS, get blurb() { return t('Your card, gift-wrapped with a golden ribbon and bow.'); } },
    { id: 'month-one', get label() { return t('Month One'); }, rule: MONTH_ONE, get blurb() { return t('Keys and the Cipherline mark, tiled in layers that lean toward your mouse. From Cipherline\'s first birthday.'); } },
];

// ── Seasons (MIRRORS SEASONS on the server) ──────────────────────────────────
// `from` / `to` are inclusive LOCAL dates. The picker uses the device's own
// calendar; the server accepts the widest envelope any time zone can be in.
// A season with `opensAt` / `closesAt` (ISO instants) is one fixed window for
// everybody instead; the server accepts a claim for SEASON_CLAIM_GRACE_MS
// after `closesAt` (a claim card opened at 11:58 PM can still finish).
export interface Season { from: string; to: string; opensAt?: string; closesAt?: string }
export const SEASONS: Readonly<Record<string, Season>> = {
    'halloween-2026': { from: '2026-10-17', to: '2026-11-01' },
    'winter-2026': { from: '2026-12-14', to: '2027-01-04' },
    // Christmas 2026: claimable until New Year's, kept forever.
    'christmas-2026': { from: '2026-12-24', to: '2026-12-31' },
    // Cipherline's one-month birthday: Monday 2026-12-14, midnight to midnight US Central.
    'month-one-2026': { from: '2026-12-14', to: '2026-12-14', opensAt: '2026-12-14T06:00:00Z', closesAt: '2026-12-15T06:00:00Z' },
};
export const SEASON_CLAIM_GRACE_MS = 60 * 60 * 1000;
export const SEASON_NAMES: Readonly<Record<string, string>> = {
    get 'halloween-2026'() { return t('Halloween 2026'); },
    get 'winter-2026'() { return t('Winter 2026'); },
    get 'christmas-2026'() { return t('Christmas 2026'); },
    get 'month-one-2026'() { return t('Cipherline\'s one-month birthday'); },
};

/** A fixed-instant season's window in epoch ms (null = a local-calendar season). */
export function seasonInstants(season: string): { opensAt: number; closesAt: number } | null {
    const s = Object.prototype.hasOwnProperty.call(SEASONS, season) ? SEASONS[season] : null;
    if (!s?.opensAt || !s.closesAt) return null;
    return { opensAt: Date.parse(s.opensAt), closesAt: Date.parse(s.closesAt) };
}

const localDate = (d: Date): string =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Is `season` running on this device's calendar date? */
export function isSeasonOpenLocal(season: string, now: Date = new Date()): boolean {
    const s = Object.prototype.hasOwnProperty.call(SEASONS, season) ? SEASONS[season] : null;
    if (!s) return false;
    const fixed = seasonInstants(season);
    if (fixed) return now.getTime() >= fixed.opensAt && now.getTime() < fixed.closesAt;
    const today = localDate(now);
    return today >= s.from && today <= s.to;
}

/** Where a season is on this device's calendar. */
export function seasonStatus(season: string, now: Date = new Date()): 'upcoming' | 'open' | 'over' {
    const s = Object.prototype.hasOwnProperty.call(SEASONS, season) ? SEASONS[season] : null;
    if (!s) return 'over';
    const fixed = seasonInstants(season);
    if (fixed) return now.getTime() < fixed.opensAt ? 'upcoming' : now.getTime() >= fixed.closesAt ? 'over' : 'open';
    const today = localDate(now);
    return today < s.from ? 'upcoming' : today > s.to ? 'over' : 'open';
}

/** "Nov 1" for a season's first / last day. */
const dayLabel = (iso: string | undefined): string => {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
/** Fixed-instant seasons: the moment in the viewer's own clock ("Dec 14, 11:59 PM"). */
const instantLabel = (ms: number): string =>
    formatDateTime(ms, undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const lastDayLabel = (season: string): string => {
    const fixed = seasonInstants(season);
    return fixed ? instantLabel(fixed.closesAt - 60_000) : dayLabel(SEASONS[season]?.to);
};
const firstDayLabel = (season: string): string => {
    const fixed = seasonInstants(season);
    return fixed ? instantLabel(fixed.opensAt) : dayLabel(SEASONS[season]?.from);
};

// ── Per-item options: the generic schema ─────────────────────────────────────
//
// The picker renders these GENERICALLY from `optionSpecsFor(kind, id)`; it
// needs no per-item code. Values are stored in users.cosmetic_options
// { d?: {key: value}, e?: {...} } (d = decoration, e = effect). Absent = the
// spec's default (hue: absent = "Match theme" / the item's stock colour).
//
//   type          key  value                       control the picker draws
//   'hue'         h    integer 0-359               hue swatches (HUE_PRESETS) + "Match theme" (= clear)
//   'range'       i/n/s integer min..max, step     segmented control, one segment per step; `words` name them
//   'choice'      p    index into `choices`        segmented control / small menu of `choices[].label`
//   'color'       c    index into `choices`        swatches, each `choices[].hex`, named by `label`
//   'image-source' m   'avatar' | 'p_<32 hex>'     "Your avatar" + the owner's own My Emojis (PNG/WebP/GIF);
//                                                  NEVER an upload or URL. Friends see the emoji once it was
//                                                  delivered device-to-device (hooks/useStatusEmojiShare.ts);
//                                                  anyone else sees a plain fallback particle.
//
// Every spec has `label` (the control's name) and `default`. The server
// (profile-cosmetics.catalog.ts) validates the same keys and bounds per item.

export type OptionKey = 'h' | 'i' | 'n' | 's' | 'p' | 'c' | 'm';
export type OptionSpec =
    | { key: 'h'; type: 'hue'; label: string; default: null }
    | { key: 'i' | 'n' | 's'; type: 'range'; label: string; min: number; max: number; step: 1; default: number; words: readonly string[] }
    | { key: 'p'; type: 'choice'; label: string; default: number; choices: readonly { value: number; label: string }[] }
    | { key: 'c'; type: 'color'; label: string; default: number; choices: readonly { value: number; label: string; hex: string }[] }
    | { key: 'm'; type: 'image-source'; label: string; default: 'avatar' };

export type ItemOptions = Partial<Record<Exclude<OptionKey, 'm'>, number>> & { m?: string };
export interface CosmeticOptions { d?: ItemOptions; e?: ItemOptions }

const hue = (label = 'Color'): OptionSpec => ({ key: 'h', type: 'hue', label, default: null });
const range = (key: 'i' | 'n' | 's', label: string, words: readonly [string, string, string]): OptionSpec =>
    ({ key, type: 'range', label, min: 1, max: 3, step: 1, default: 2, words });
const INTENSITY_WORDS = ['Soft', 'Medium', 'Bold'] as const;
const DENSITY_WORDS = ['Sparse', 'Some', 'Lots'] as const;
const SPEED_WORDS = ['Slow', 'Steady', 'Quick'] as const;
const glow = (label = 'Glow') => range('i', label, INTENSITY_WORDS);
const density = (label = 'Density', words: readonly [string, string, string] = DENSITY_WORDS) => range('n', label, words);
const speed = (label = 'Speed') => range('s', label, SPEED_WORDS);
const choice = (label: string, labels: readonly string[], def = 0): OptionSpec =>
    ({ key: 'p', type: 'choice', label, default: def, choices: labels.map((l, value) => ({ value, label: l })) });
const colour = (label: string, sw: readonly (readonly [string, string])[], def = 0): OptionSpec =>
    ({ key: 'c', type: 'color', label, default: def, choices: sw.map(([l, hex], value) => ({ value, label: l, hex })) });

/** Colourways (index = stored value). The art reads the same tables. */
export const SEA_FAN_COLOURS = [['Violet', '#9C6BFF'], ['Crimson', '#FF4F6D'], ['Gold', '#FFC94D'], ['Ivory', '#F1E6D2']] as const;
export const AURORA_RING_COLOURS = [['Lume', '#25E0C8'], ['Borealis', '#5CFF9D'], ['Dusk', '#B57BFF'], ['Ember', '#FF8A4D']] as const;
export const CIRCLET_COLOURS = [['Gold', '#FFC94D'], ['Silver', '#DCE4F7'], ['Rose gold', '#F4A38C']] as const;
/** Neon tube pairs: the swatch is the inner tube; the art takes the outer one from NEON_OUTER (same index). */
export const NEON_COLOURS = [['Pink & cyan', '#FF4FB8'], ['Lime & violet', '#B6FF3C'], ['Amber & red', '#FFB23C'], ['Ice & blue', '#BDF4FF']] as const;
export const NEON_OUTER = ['#3CE8FF', '#B07BFF', '#FF4D3C', '#4D7DFF'] as const;
export const PEARL_COLOURS = [['Akoya', '#F4F1EA'], ['Golden', '#F2C979'], ['Tahitian', '#5B6478'], ['Rose', '#F6C6CF']] as const;
export const AURORA_COLOURS = [['Borealis', '#5CFF9D'], ['Lume', '#25E0C8'], ['Dusk', '#B57BFF'], ['Ember', '#FF8A4D']] as const;
export const GHOST_COLOURS = [['Wisp', '#9DFFCF'], ['Pumpkin', '#FF9A3C'], ['Spectral', '#9CC8FF']] as const;

export const SANTA_HAT_COLOURS = [['Red', '#D62F33'], ['Green', '#1F8A4C'], ['Blue', '#2F6FD6']] as const;
/** [name, the bulb colours in order] */
export const HOLIDAY_LIGHT_SETS = [['Classic', ['#FF4D4D', '#FFC94D', '#4ADE80', '#4FB6E8']], ['Warm white', ['#FFE2A3', '#FFF3D6']], ['Frosty', ['#BDF4FF', '#7FB4FF', '#FFFFFF']]] as const;
export const WRAPPING_PAPERS = [['Candy stripe', '#C8262E'], ['Trees', '#165C3C'], ['Stars', '#1B2E63']] as const;

export const DECORATION_OPTIONS: Readonly<Record<string, readonly OptionSpec[]>> = {
    'lume-ring': [hue(), choice('Style', ['Single', 'Double', 'Halo']), glow()],
    'deep-dash': [hue(), choice('Pattern', ['Dashes', 'Dots', 'Morse']), speed('Spin')],
    'keys-peek': [hue('Keys'), choice('Mood', ['Happy', 'Sleepy', 'Wink'])],
    'dive-bezel': [hue('Lume'), choice('Markings', ['First quarter', 'All around'])],
    'kelp': [hue(), density('Fronds', ['Few', 'Some', 'Lush']), speed('Sway')],
    'seagrass': [hue(), density('Blades', ['Few', 'Some', 'Lush']), speed('Sway')],
    'sea-fan': [colour('Color', SEA_FAN_COLOURS), density('Branches', ['Few', 'Some', 'Lush'])],
    'neon-ring': [colour('Tubes', NEON_COLOURS), choice('Hum', ['Steady', 'Flicker'])],
    'crystal-ring': [hue('Crystal'), choice('Cut', ['Clear', 'Prism']), glow('Sparkle')],
    'aurora-ring': [colour('Palette', AURORA_RING_COLOURS), speed('Flow')],
    'star-chart': [hue(), density('Stars', ['Few', 'Some', 'Lots']), choice('Lines', ['Linked', 'Stars only'])],
    'abyss-halo': [hue(), glow()],
    'manta': [choice('Species', ['Reef manta', 'Black manta']), hue('Rim light')],
    'eclipse': [hue('Corona'), choice('Moment', ['Totality', 'Diamond ring']), glow('Brightness')],
    'circlet': [colour('Metal', CIRCLET_COLOURS), hue('Gems')],
    'pearl-string': [colour('Pearls', PEARL_COLOURS)],
    'orrery': [hue('Orbit'), choice('Moons', ['One', 'Two', 'Three'], 1), speed('Speed')],
    'jack-o-lantern': [choice('Carving', ['Grin', 'Spooky', 'Sweet']), glow('Candle')],
    'bat-halo': [choice('Bats', ['Three', 'Five']), hue('Moon')],
    'frost-crown': [hue('Ice'), density('Crystals', ['Few', 'Some', 'Lots'])],
    'santa-hat': [colour('Color', SANTA_HAT_COLOURS)],
    'holiday-lights': [colour('Lights', HOLIDAY_LIGHT_SETS.map(([name, list]) => [name, list[0]] as const))],
    'holly-wreath': [density('Leaves', ['Few', 'Some', 'Lush'])],
};

export const EFFECT_OPTIONS: Readonly<Record<string, readonly OptionSpec[]>> = {
    'bubbles': [hue(), density()],
    'glimmer': [hue(), density()],
    'plankton': [hue(), density()],
    'sonar': [hue(), speed('Ping rate')],
    'current': [hue(), density('Streams'), speed()],
    'god-rays': [hue('Light'), glow('Brightness'), speed('Drift')],
    'keepsake-rain': [{ key: 'm', type: 'image-source', get label() { return t('Image'); }, default: 'avatar' }, density('Amount'), speed('Fall speed')],
    'confetti': [density()],
    'bioluminescence': [hue(), density()],
    'abyss-snow': [density(), speed()],
    'shooting-stars': [hue('Trails'), density('Stars')],
    'aurora': [colour('Palette', AURORA_COLOURS), glow('Brightness'), speed('Flow')],
    'shoal': [hue('Fish'), density('School', ['Small', 'Medium', 'Large'])],
    'harmonograph': [hue('Ink'), choice('Interval', ['Fifth', 'Fourth', 'Octave']), speed('Drift')],
    'web-of-trust': [hue(), density('Nodes')],
    'ghost-lights': [colour('Color', GHOST_COLOURS), density()],
    'first-snow': [density(), speed()],
    'santa-sleigh': [density('Snow'), speed()],
    'wrapping-paper': [colour('Paper', WRAPPING_PAPERS)],
    'month-one': [hue(), density('Pattern', ['Sparse', 'Even', 'Dense'])],
};

/** The option schema for an item ([] = no options). */
export function optionSpecsFor(kind: 'decoration' | 'effect', id: string | null | undefined): readonly OptionSpec[] {
    if (!id) return [];
    const m = kind === 'decoration' ? DECORATION_OPTIONS : EFFECT_OPTIONS;
    return Object.prototype.hasOwnProperty.call(m, id) ? m[id] : [];
}

/** `m` values: the owner's avatar, or one of their own device-only My Emojis. */
export const IMAGE_SOURCE = /^(avatar|p_[0-9a-f]{32})$/;

export function isOptionValue(spec: OptionSpec, v: unknown): boolean {
    switch (spec.type) {
        case 'hue': return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 359;
        case 'range': return typeof v === 'number' && Number.isInteger(v) && v >= spec.min && v <= spec.max;
        case 'choice':
        case 'color': return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < spec.choices.length;
        case 'image-source': return typeof v === 'string' && IMAGE_SOURCE.test(v);
        default: return false;
    }
}

/** A server value -> the knobs `id` takes (garbage and other items' keys dropped). */
export function readItemOptions(stored: unknown, kind: 'decoration' | 'effect', id: string | null | undefined): ItemOptions {
    const out: Record<string, number | string> = {};
    if (!stored || typeof stored !== 'object') return out as ItemOptions;
    const o = stored as Record<string, unknown>;
    for (const spec of optionSpecsFor(kind, id)) {
        const v = o[spec.key];
        if (isOptionValue(spec, v)) out[spec.key] = v as number | string;
    }
    return out as ItemOptions;
}

/**
 * keepsake-rain with one of the owner's My Emojis: the `cl:p_<id>` reference
 * to hand to hooks/useStatusEmojiShare.ts, so accepted friends receive the
 * image device-to-device (E2EE, once each) exactly like a status emoji. null
 * for any other effect / image source. The server only ever holds the id.
 */
export function keepsakeRainEmojiRef(effect: string | null | undefined, options: CosmeticOptions | null | undefined): string | null {
    if (effect !== 'keepsake-rain') return null;
    const m = readItemOptions(options?.e, 'effect', effect).m;
    return m && m.startsWith('p_') ? `cl:${m}` : null;
}

// ── Legacy option helpers (the pre-schema picker) ─────────────────────────────
// Kept so the existing picker compiles and keeps working until it renders the
// schema above. They only know the 1-3 knobs and the hue.
export type LegacyOptionKey = 'h' | 'i' | 'n' | 's';
export const OPTION_LABELS: Readonly<Record<LegacyOptionKey, string>> = { get h() { return t('Color'); }, get i() { return t('Intensity'); }, get n() { return t('Density'); }, get s() { return t('Speed'); } };
export const LEVEL_WORDS: Readonly<Record<Exclude<LegacyOptionKey, 'h'>, readonly [string, string, string]>> = {
    i: INTENSITY_WORDS,
    n: DENSITY_WORDS,
    s: SPEED_WORDS,
};
/** @deprecated Render `optionSpecsFor` instead: this drops the choice / colour / image knobs. */
export const optionKeysFor = (kind: 'decoration' | 'effect', id: string | null | undefined): readonly LegacyOptionKey[] =>
    optionSpecsFor(kind, id).map((s) => s.key).filter((k): k is LegacyOptionKey => k === 'h' || k === 'i' || k === 'n' || k === 's');

/** The tint a hue option paints with: bright enough to read on the card's navy. */
export const hueTint = (h: number | undefined): string | null => (typeof h === 'number' ? `hsl(${Math.round(h)} 78% 62%)` : null);

/** Hue swatches for the option row (degrees). */
export const HUE_PRESETS: readonly number[] = [172, 200, 222, 262, 300, 340, 18, 44, 140];

export const findDecoration = (id: string | null | undefined) => AVATAR_DECORATIONS.find((d) => d.id === id) ?? null;
export const findEffect = (id: string | null | undefined) => PROFILE_EFFECTS.find((d) => d.id === id) ?? null;

const KNOWN = new Set<string>(EGG_IDS);

/** Known eggs among `found` (a retired id stops counting, as on the server). */
export const knownFoundCount = (found: Iterable<string>): number => {
    let n = 0;
    for (const id of found) if (KNOWN.has(id)) n++;
    return n;
};

/**
 * `level` is the server-computed profile level (0 until known: locked).
 * `claimed` = the seasons this account claimed (`/auth/me` cosmetic_claims).
 * A seasonal item that is NOT claimed yet is still pickable while its season
 * runs: equipping it claims it (see `isSeasonOpenLocal` / `seasonalPickable`).
 */
export function isUnlocked(
    rule: UnlockRule, found: ReadonlySet<string>, level = 0, achievements?: ReadonlySet<string>, claimed?: ReadonlySet<string>,
): boolean {
    switch (rule.kind) {
        case 'free': return true;
        case 'egg': return found.has(rule.egg);
        case 'eggs': return knownFoundCount(found) >= rule.min;
        case 'level': return level >= rule.min;
        case 'achievement': return !!achievements?.has(rule.id);
        case 'seasonal': return !!claimed?.has(rule.season);
        default: return false;
    }
}

/** A seasonal item the account does not hold yet, but can take right now (picking it claims it). */
export const seasonalPickable = (rule: UnlockRule, claimed?: ReadonlySet<string>, now: Date = new Date()): boolean =>
    rule.kind === 'seasonal' && !claimed?.has(rule.season) && isSeasonOpenLocal(rule.season, now);

const achievementName = (id: string): string => ACHIEVEMENTS.find((a) => a.id === id)?.name ?? t('an achievement');

/** "Egg hunter" style label for an egg id: `late-night` -> `Late night`. */
export function eggLabel(id: string): string {
    const s = id.replace(/-/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
}

/** How to unlock, for the locked state of a picker tile. */
export function unlockHint(rule: UnlockRule, found: ReadonlySet<string>, level = 0, now: Date = new Date()): string {
    switch (rule.kind) {
        case 'free': return 'Free';
        case 'egg': return `Find the "${eggLabel(rule.egg)}" easter egg`;
        case 'eggs': return `Find ${rule.min} easter eggs (${Math.min(knownFoundCount(found), rule.min)} of ${rule.min} so far)`;
        case 'level': return `Reach profile level ${rule.min} (you are level ${level})`;
        case 'achievement': return `Unlock the "${achievementName(rule.id)}" achievement`;
        case 'seasonal': {
            const name = SEASON_NAMES[rule.season] ?? 'a limited-time event';
            const st = seasonStatus(rule.season, now);
            return st === 'open'
                ? `${name}: free to claim until ${lastDayLabel(rule.season)}, yours to keep`
                : st === 'upcoming'
                    ? `Arrives for ${name}, from ${firstDayLabel(rule.season)}`
                    : `Was available during ${name}`;
        }
        default: return '';
    }
}

/**
 * A terse lock label for a picker tile ("5/8 eggs", "Lv 8"); the full sentence
 * (`unlockHint`) stays available as the tile's tooltip / accessible name.
 */
export function shortUnlockHint(rule: UnlockRule, found: ReadonlySet<string>, _level = 0, now: Date = new Date()): string {
    switch (rule.kind) {
        case 'free': return '';
        case 'egg': return 'Secret egg';
        case 'eggs': return `${Math.min(knownFoundCount(found), rule.min)}/${rule.min} eggs`;
        case 'level': return `Lv ${rule.min}`;
        case 'achievement': return 'Achievement';
        case 'seasonal': {
            const st = seasonStatus(rule.season, now);
            return st === 'open' ? 'Claim free' : st === 'upcoming' ? 'Coming soon' : 'Event over';
        }
        default: return '';
    }
}

// ── legacy decoration colour modes ───────────────────────────────────────────
// The free ring / dash / Keys decorations used to come in level-gated ember /
// violet variants. The hue option on the base item replaces them; the ids
// still render for accounts that hold them.

/** The free decorations that also come in level-gated ember / violet colours. */
export const COLOURED_DECORATIONS = ['lume-ring', 'deep-dash', 'keys-peek'] as const;
export type DecorationColour = 'match' | 'ember' | 'violet';
/** Profile level that unlocks each non-default colour (mirrors AVATAR_DECORATIONS above). */
export const COLOUR_LEVELS: Readonly<Record<Exclude<DecorationColour, 'match'>, number>> = { ember: 5, violet: 8 };

/** `lume-ring-ember` -> { base: 'lume-ring', colour: 'ember' }; anything else is its own base, colour 'match'. */
export function splitDecorationId(id: string | null | undefined): { base: string | null; colour: DecorationColour } {
    if (!id) return { base: null, colour: 'match' };
    const m = /^(.+)-(ember|violet)$/.exec(id);
    if (m && (COLOURED_DECORATIONS as readonly string[]).includes(m[1])) return { base: m[1], colour: m[2] as DecorationColour };
    return { base: id, colour: 'match' };
}
export const joinDecorationId = (base: string, colour: DecorationColour): string => (colour === 'match' ? base : `${base}-${colour}`);
/** @deprecated Always false now: colour is the base item's hue option (optionSpecsFor), not a variant id. */
export const supportsColour = (_base: string | null): boolean => false;

// ── egg showcase / widgets (client-side mirrors of the server's limits) ──────

export const EGG_SHOWCASE_MAX = 3;
export const WIDGET_GAMES_MAX = 5;
export const WIDGET_GAME_MAX_LEN = 40;

/** Trim a typed game name; null when it cannot be saved (empty / too long / control chars). */
export function cleanGameName(raw: string): string | null {
    const s = raw.trim();
    // eslint-disable-next-line no-control-regex
    if (!s || s.length > WIDGET_GAME_MAX_LEN || /[\u0000-\u001f\u007f-\u009f]/.test(s)) return null;
    return s;
}

export interface ProfileWidgets { games: string[] }
