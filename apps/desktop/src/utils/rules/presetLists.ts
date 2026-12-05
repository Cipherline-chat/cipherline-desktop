/**
 * Starter lists for the rule presets (moderation decision 11). They are SEED lists, deliberately small, and they travel INSIDE the
 * signed rule set (`source: 'inline'`, at most 200 entries) so every member's engine enforces exactly what the moderator signed
 * and an app update never changes what a published rule means.
 *
 * LICENCE STATUS (decision 11 asks for a licence-checked open list: MIT / CC0-class only, refreshed daily):
 *   - SCAM_DOMAIN_SEED: hand-written from publicly documented typosquat patterns (look-alike spellings of large brands and
 *     "free gift" bait). It is a list of domain names, which are facts, and none of it is copied from a third-party list.
 *   - SLUR_SEED: our own short list of identity-based hateful slurs (owner decision D5, 2026-11-28), written in `slurList.ts`. Unlike the
 *     scam list it does NOT travel inline: it rides in the encrypted policy-channel message exactly like a custom word list, and the signed
 *     rule set carries only its hash (see rulePresets.buildRules and rulesPublish.publishRuleSet).
 * Follow-up (the mechanism is already in place): a daily-refreshed list would be fetched, licence-checked in CI and written here
 * by a script; moderators then re-publish to pick it up.
 */
export const SCAM_DOMAIN_SEED: readonly string[] = [
    'discord-nitro.gift', 'discordnitro.gift', 'discord-gifts.com', 'discordgift.site', 'dlscord.com', 'discorcl.com', 'discrod.gift',
    'steamcommunnity.com', 'steamcommunlty.com', 'steamcomminuty.com', 'steam-gift.com', 'steamgift.ru',
    'free-nitro.com', 'nitro-free.gift', 'robux-free.com', 'free-robux.gift', 'freerobux.pro', 'vbucks-free.com', 'free-vbucks.gift',
    'paypal-secure-login.com', 'paypa1.com', 'amazon-prize.com', 'apple-id-verify.com', 'cipherline-login.com', 'cipherl1ne.chat',
];

export { SLUR_SEED } from './slurList';

/**
 * Starter lists a TEMPLATE may ask for by id (`rules.lists[].starter` in a cipherline.blueprint/v1). A blueprint never carries list entries: it names a
 * starter, and the applying device copies it into the server's ENCRYPTED custom list (policy channel), where a moderator edits it freely. Hand-written, short,
 * and used only to ALERT moderators (the Support template's rule never blocks anyone: blocking a person in crisis is harmful).
 */
export const CRISIS_WORDS_STARTER: readonly string[] = [
    'kill myself', 'end my life', 'want to die', 'suicide', 'suicidal', 'self harm', 'hurt myself', 'cut myself', 'no reason to live', 'better off without me',
    'overdose', 'give up on life',
];

export const STARTER_LISTS: Readonly<Record<string, readonly string[]>> = { 'crisis-words': CRISIS_WORDS_STARTER };
