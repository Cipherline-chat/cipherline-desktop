/**
 * The built-in "Block slurs" list (owner decision D5, 2026-11-28). OUR OWN work, so there is no third-party licence to track.
 *
 * WHAT IS ON IT: identity-based hateful slurs only (racist, antisemitic, anti-LGBT and ableist slurs, English first). It is NOT a profanity
 * list: ordinary swearing is the server's business and stays out. It exists so a server can stop hateful content with one switch.
 *
 * WHAT IS LEFT OFF ON PURPOSE: words that are also everyday words or have a common innocent use ("chink" in armour, "dyke" as a wall, "fag" as a cigarette, "troon" as a golf course,
 * "coon", "sambo", "spook", "gyp"...), mild or contested terms, and anything that mostly reads as reclaimed or in-group use. A false positive on an
 * ordinary sentence costs a member far more than a miss costs a server, which can add its own words under "Block your own words".
 * Spellings do NOT need to be listed: the matcher already folds case, accents, full-width and Cyrillic/Greek look-alike letters, digits and symbols
 * (leetspeak), hidden zero-width characters and runs of spaces. Only genuinely different WORD FORMS (a plural, a derived form) are listed.
 * Stretched letters ("sluuur") and letters spaced apart ("s l u r", entries of 4+ letters only) are seen by the engine itself: the preset's rule carries
 * `params.norm` (see KEYWORD_NORM in @cipherline/shared; an older engine ignores it and matches plainly), so a short entry is never matched spaced apart.
 *
 * HOW IT TRAVELS: exactly like a custom word list. The plaintext rides in the server's ENCRYPTED policy-channel message; the signed rule
 * set carries only the list's hash. So the words never sit in a server-readable document, an app update never changes what a published rule
 * means, and the matcher is the one engine every member's device already runs.
 *
 * KEEP THESE WORDS HERE AND NOWHERE ELSE. Nothing else in the repo (UI, logs, telemetry, test snapshots) may spell them out: the tests
 * build their inputs FROM this list and `slurList.hygiene.test.ts` fails if any entry appears in another source file.
 * Maintainers: lowercase ASCII, at most `RULES_LIMITS.maxEntryChars` characters, no duplicates (the tests check all three).
 */
export const SLUR_SEED: readonly string[] = [
    // Anti-Black racism
    'nigger', 'niggers', 'nigga', 'niggas', 'niggaz', 'jigaboo', 'jigaboos', 'porch monkey',
    // Anti-Jewish
    'kike', 'kikes', 'heeb', 'heebs',
    // Anti-Latino / Hispanic
    'spic', 'spics', 'spick', 'wetback', 'wetbacks', 'beaner', 'beaners',
    // Anti-Asian
    'gook', 'gooks', 'zipperhead', 'zipperheads', 'slant eye', 'slant eyes',
    // Anti-Middle-Eastern, anti-South-Asian and anti-Muslim
    'raghead', 'ragheads', 'towelhead', 'towelheads', 'sand nigger', 'sand niggers', 'paki', 'pakis',
    // Anti-Indigenous
    'squaw',
    // Anti-Italian, anti-Irish-Traveller and similar
    'wop', 'wops', 'dago', 'dagos', 'pikey', 'pikeys',
    // Anti-LGBT
    'faggot', 'faggots', 'tranny', 'trannies', 'shemale', 'shemales',
    // Ableist
    'retard', 'retards', 'retarded', 'spastic', 'spastics', 'mongoloid', 'mongoloids',
];
