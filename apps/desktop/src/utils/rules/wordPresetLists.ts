/**
 * The built-in "Block profanity" and "Block sexual content" lists (owner-delegated decision, 2026-11-28, following D5). OUR OWN short lists, so there is
 * no third-party licence to track (the usual open lists are CC-BY, which is not on our allowlist).
 *
 * They are deliberately SHORT and conservative, like the slur list: words that are almost never innocent. Words with an ordinary meaning ("cock" a rooster,
 * "tits" a bird, "ass" a donkey, "breast" at dinner, "sex" in a biology class) are left off, because a false positive on an ordinary sentence costs a member
 * more than a miss costs a server, which can add its own words under "Block your own words". Spellings are not listed: the matcher folds case, accents,
 * look-alike letters, digits and symbols, and (with `params.norm`) stretched or spaced-apart letters; only different word FORMS are listed.
 *
 * Both are OFF in every protection level and only ever switched on by a person (or by the Discord import, when the Discord server had that AutoMod word list
 * on). They travel like any custom list: the plaintext rides in the encrypted policy-channel message, the signed rule set carries only the hash.
 * Maintainers: lowercase ASCII, at most `RULES_LIMITS.maxEntryChars` characters, no duplicates, nothing shared with the slur list (the tests check all four).
 */
export const PROFANITY_SEED: readonly string[] = [
    'fuck', 'fucks', 'fucked', 'fucking', 'fucker', 'fuckers', 'motherfucker', 'motherfuckers', 'clusterfuck',
    'shit', 'shits', 'shitty', 'bullshit', 'shithead', 'horseshit',
    'bitch', 'bitches', 'bitchy', 'son of a bitch',
    'asshole', 'assholes', 'arsehole', 'dumbass', 'jackass', 'smartass',
    'dickhead', 'dickheads', 'prick', 'pricks', 'twat', 'twats', 'wanker', 'wankers', 'bollocks', 'bastard', 'bastards',
    'cunt', 'cunts', 'douchebag', 'douchebags', 'piss off', 'pissed off',
];

export const SEXUAL_SEED: readonly string[] = [
    'porn', 'porno', 'pornhub', 'xxx', 'hentai', 'nsfw', 'nude', 'nudes', 'naked pics',
    'blowjob', 'blowjobs', 'handjob', 'handjobs', 'rimjob', 'cumshot', 'creampie', 'gangbang', 'bukkake', 'threesome', 'orgy',
    'masturbate', 'masturbates', 'masturbating', 'masturbation', 'jerk off', 'jerking off', 'orgasm', 'orgasms',
    'dildo', 'dildos', 'vibrator', 'butt plug',
    'pussy', 'pussies', 'vagina', 'penis', 'boner', 'erection', 'titties', 'boobs',
    'anal sex', 'oral sex', 'sexting', 'sext me', 'send nudes', 'cam girl', 'escort service',
];
