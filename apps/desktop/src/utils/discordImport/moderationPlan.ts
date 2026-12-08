/**
 * Discord moderation -> Cipherline moderation, as a pure plan (the Discord server import).
 *
 * Input: the snapshot's `automod` (Discord's AutoMod rules, sanitised in main) and `moderation` (verification level, explicit-media
 * filter, moderator 2FA, feature flags). Output: what to build on the new server and, just as important, a plain-language list of
 * everything that did NOT come over exactly, so nothing is dropped silently.
 *
 * Where each piece goes (the server never sees message text, so content filters are NOT server logic):
 *   - AutoMod keyword / regex / preset / mention / spam rules  -> rules in the server's SIGNED rule set (`rules`, `lists`): they run on each
 *     member's device. The word lists are end-to-end encrypted in the policy channel (`listEntries`), never inside the signed document.
 *   - explicit-content filter                                  -> `media.explicit_blur` in the same signed rule set.
 *   - verification level, raid alerts                          -> `safetySettings` (PUT /servers/:sid/safety, server-run).
 *   - alerts channel                                           -> the mod-log channel (`modLogChannelRef`).
 * The rule set is signed by THIS device after the server exists (moderationApply.ts), because a Cipherline rule set is always signed by a
 * moderator's own device: the API cannot author one.
 *
 * Roles and channels are placeholders (`r:N` / `c:N`, the snapshot's numbers) until `bindModerationPlan` swaps in the new server's ids.
 */
import type { RuleDef, RuleListDecl, RuleSetMedia } from '@cipherline/shared';
import { KEYWORD_NORM, RULES_LIMITS } from '@cipherline/shared';
import { SLUR_SEED } from '../rules/presetLists';
import { PROFANITY_SEED, SEXUAL_SEED } from '../rules/wordPresetLists';
import type { GuildSnapshot, NotMappedItem } from './types';
import { PROFILE_APPLIES } from '../rules/profileFilter';
import { t } from '../../i18n';

/** Ids of what this import adds to the rule set. Distinct from the `preset.*` rules the Rules screen manages, so neither overwrites the other. */
export const IMPORT_RULE_PREFIX = 'import.';
export const IMPORT_SLUR_LIST_ID = 'import.slurs';
export const IMPORT_PROFANITY_LIST_ID = 'import.profanity';
export const IMPORT_SEXUAL_LIST_ID = 'import.sexual';

/** Discord's AutoMod word-list presets and the built-in Cipherline list each one becomes. */
const PRESET_LISTS = {
    slurs: { id: IMPORT_SLUR_LIST_ID, get name() { return t('Slurs (imported)'); }, seed: SLUR_SEED, label: 'slurs' },
    profanity: { id: IMPORT_PROFANITY_LIST_ID, get name() { return t('Profanity (imported)'); }, seed: PROFANITY_SEED, label: 'profanity' },
    sexual_content: { id: IMPORT_SEXUAL_LIST_ID, get name() { return t('Sexual content (imported)'); }, seed: SEXUAL_SEED, get label() { return t('sexual content'); } },
} as const;
export const IMPORT_SHARED_ALLOW_LIST_ID = 'import.allow';

/** Room left for the Rules screen's own presets (rules: 9 presets; lists: scam, custom words, and one for a word preset turned on later; the import brings its own copies of the word presets it needs). */
const RULE_BUDGET = RULES_LIMITS.maxRules - 12;
const LIST_BUDGET = RULES_LIMITS.maxLists - 3;

export interface ModerationPlan {
    /** Rules with `r:N` / `c:N` placeholders in `exempt_roles` and `scope.channel_ids`. */
    rules: RuleDef[];
    lists: RuleListDecl[];
    /** List id -> entries (encrypted into the policy channel by the publisher; never in the signed document). */
    listEntries: Record<string, string[]>;
    media?: RuleSetMedia;
    /** A partial settings object for PUT /servers/:sid/safety (`settings`). */
    safetySettings?: Record<string, unknown>;
    /** `c:N` of the channel to use as the mod log. */
    modLogChannelRef?: string;
    /** The moderators' default timeout length (`mod_settings.default_timeout_s`), from the longest timeout a Discord rule applied. */
    defaultTimeoutSecs?: number;
    /** Everything that did not come over, or came over differently, in plain language. */
    notMapped: NotMappedItem[];
    /** Plain lines for what DID come over through the server (the run report). */
    carried: string[];
    /** Lines that are only true once the signed filters were published. */
    carriedFilters: string[];
}

const empty = (): ModerationPlan => ({ rules: [], lists: [], listEntries: {}, notMapped: [], carried: [], carriedFilters: [] });

const q = (s: string) => `“${s}”`;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function duration(secs: number): string {
    if (secs % 86_400 === 0) return plural(secs / 86_400, 'day');
    if (secs % 3_600 === 0) return plural(secs / 3_600, 'hour');
    if (secs % 60 === 0) return plural(secs / 60, 'minute');
    return plural(secs, 'second');
}

/** Words Discord allows that Cipherline's matcher cannot take: a `*` anywhere but the ends, or nothing but stars. */
const usableWord = (w: string): boolean => {
    const core = w.replace(/^\*+/, '').replace(/\*+$/, '');
    return core.trim().length > 0 && !core.includes('*') && Array.from(w).length <= RULES_LIMITS.maxEntryChars;
};

const ADMIN_BIT = 1n << 3n;
const MANAGE_GUILD_BIT = 1n << 5n;

/** Snapshot role numbers whose role holds Administrator or Manage Server: Discord never applies AutoMod to them. */
function exemptStaffRoles(snapshot: GuildSnapshot): number[] {
    const roles = Array.isArray(snapshot.body.roles) ? snapshot.body.roles as Array<{ id?: unknown; permissions?: unknown }> : [];
    const out: number[] = [];
    for (const r of roles) {
        if (typeof r?.id !== 'number' || r.id <= 0 || typeof r.permissions !== 'string') continue;
        try {
            const p = BigInt(r.permissions);
            if ((p & ADMIN_BIT) !== 0n || (p & MANAGE_GUILD_BIT) !== 0n) out.push(r.id);
        } catch { /* a malformed permission string: not exempt */ }
    }
    return out;
}

function channelNames(snapshot: GuildSnapshot): Map<number, string> {
    const m = new Map<number, string>();
    for (const c of Array.isArray(snapshot.body.channels) ? snapshot.body.channels as Array<{ id?: unknown; name?: unknown }> : []) {
        if (typeof c?.id === 'number' && typeof c.name === 'string') m.set(c.id, c.name);
    }
    return m;
}

const VIEW_CHANNEL_BIT = 1n << 10n;

/**
 * Can @everyone NOT see this channel (its own overwrite, else its category's, denies View Channel)? Decides whether it is safe to make it the
 * mod log: the mod log lists moderation actions, so a channel everyone can read would publish them.
 */
function channelIsPrivate(snapshot: GuildSnapshot, n: number): boolean {
    const chans = Array.isArray(snapshot.body.channels) ? snapshot.body.channels as Array<{ id?: unknown; parent_id?: unknown; permission_overwrites?: unknown }> : [];
    const everyone = (c: { permission_overwrites?: unknown } | undefined): 'deny' | 'allow' | null => {
        for (const o of Array.isArray(c?.permission_overwrites) ? c!.permission_overwrites as Array<{ id?: unknown; type?: unknown; allow?: unknown; deny?: unknown }> : []) {
            if (o?.id !== 0 || o.type !== 0) continue;
            try {
                if ((BigInt(String(o.deny)) & VIEW_CHANNEL_BIT) !== 0n) return 'deny';
                if ((BigInt(String(o.allow)) & VIEW_CHANNEL_BIT) !== 0n) return 'allow';
            } catch { return null; }
        }
        return null;
    };
    const ch = chans.find(c => c?.id === n);
    if (!ch) return false;
    const own = everyone(ch);
    if (own) return own === 'deny';
    const parent = typeof ch.parent_id === 'number' ? chans.find(c => c?.id === ch.parent_id) : undefined;
    return everyone(parent) === 'deny';
}

export function planModeration(snapshot: GuildSnapshot): ModerationPlan {
    const plan = empty();
    const note = (item: string, reason: string) => plan.notMapped.push({ item, reason });
    const chanName = channelNames(snapshot);
    const staff = exemptStaffRoles(snapshot);
    const mod = snapshot.moderation;
    const am = snapshot.automod;

    // ── AutoMod rules ────────────────────────────────────────────────────
    let ruleSeq = 0;
    let regexUsed = 0;
    let wantsAlertChannel: number | undefined;
    const alertChannels = new Set<number>();
    const sharedAllow: string[] = [];
    let sharedAllowNeeded = false;
    let imported = 0;
    let longestTimeout = 0;

    if (am && am.status === 'read') {
        // First pass: how many lists the rules would need, so an over-budget import can share one exceptions list.
        const presetsUsed = new Set(am.rules.filter(r => r.trigger === 'preset').flatMap(r => r.presets));
        let listsNeeded = presetsUsed.size;
        for (const r of am.rules) {
            const kw = r.keywords.filter(usableWord).length > 0; const hasAllow = r.allow.filter(usableWord).length > 0;
            const wordy = r.trigger === 'keyword' || r.trigger === 'profile';
            if (wordy) { if (kw) listsNeeded += 1; if (r.regex.length) listsNeeded += 1; }
            if ((wordy && kw) || (r.trigger === 'preset' && r.presets.length > 0)) listsNeeded += hasAllow ? 1 : 0;
        }
        sharedAllowNeeded = listsNeeded > LIST_BUDGET;
        const presetListAdded = new Set<string>();
        const addList = (decl: RuleListDecl, entries: string[]): boolean => {
            if (plan.lists.length >= LIST_BUDGET) return false;
            plan.lists.push(decl); plan.listEntries[decl.id] = entries;
            return true;
        };

        for (const r0 of am.rules) {
            // Member-profile rules (names, nicknames, bios) become NAME filters: the same words, flagged on a moderator's device (profileFilter.ts), never blocking.
            const isProfile = r0.trigger === 'profile' || r0.onProfile;
            const r = isProfile ? { ...r0, trigger: 'keyword' as const, block: false, blockMessage: undefined, alert: false, onProfile: false } : r0;
            const label = q(r.name);
            if (r.trigger === 'other') {
                note(t('AutoMod rule {label}', { label }), t('Discord rule type {count} is not one this version of Cipherline knows, so it was not copied', { count: r.otherType ?? '?' }));
                continue;
            }
            if (plan.rules.length >= RULE_BUDGET) {
                note(t('AutoMod rule {label}', { label }), t('Over the number of filters one Cipherline server can hold ({maxRules}, including its built-in ones)', { maxRules: RULES_LIMITS.maxRules }));
                continue;
            }

            // What the rule does when it fires.
            const actions = r.block ? [{ type: 'block' }, ...(r.alert ? [{ type: 'flag' }] : [])] : [{ type: 'flag' }];
            const common = (id: string, name: string): RuleDef => {
                const def: RuleDef = { id, name: name.slice(0, 100), category: 'protect', kind: 'keywords', actions };
                const exempt = [...new Set([...r.exemptRoles, ...staff])].map(n => `r:${n}`);
                if (exempt.length) def.exempt_roles = exempt;
                // `applies: ['profile']` is a value no engine runs on messages (they apply to none of pre_send / on_receipt / verifier), so a name rule can never block or hide a message.
                if (isProfile) def.applies = [PROFILE_APPLIES as never];
                else if (r.exemptChannels.length) def.scope = { channels: 'exclude', channel_ids: r.exemptChannels.map(n => `c:${n}`) };
                if (r.block && r.blockMessage) def.explanation = r.blockMessage.slice(0, RULES_LIMITS.maxExplanationChars);
                if (!r.enabled) def.mode = 'test';
                return def;
            };
            const rid = (suffix: string) => `${IMPORT_RULE_PREFIX}${++ruleSeq}.${suffix}`;

            const made: RuleDef[] = [];
            const keywords = r.keywords.filter(usableWord);
            const badWords = r.keywords.length - keywords.length;
            const allow = r.allow.filter(usableWord);

            if (r.trigger === 'keyword' || r.trigger === 'preset') {
                // Words (and, for presets, Discord's own word lists we can match).
                const lists: string[] = []; const allowLists: string[] = [];
                if (keywords.length) {
                    const id = `import.kw.${ruleSeq + 1}`;
                    if (addList({ id, name: `Imported: ${r.name}`.slice(0, 60), kind: 'keywords', source: 'client_part' }, keywords)) lists.push(id);
                    else note(t('AutoMod rule {label} (words)', { label }), t('Over the number of word lists one Cipherline server can hold ({maxLists}, including its built-in ones)', { maxLists: RULES_LIMITS.maxLists }));
                }
                if (r.trigger === 'preset') {
                    for (const p of r.presets) {
                        const pl = PRESET_LISTS[p];
                        if (pl.seed.length === 0) { note(t('AutoMod {label}: {plLabel}', { label, plLabel: pl.label }), t('The built-in list is empty in this version of the app')); continue; }
                        if (!presetListAdded.has(pl.id) && addList({ id: pl.id, name: pl.name, kind: 'keywords', source: 'client_part' }, [...pl.seed])) presetListAdded.add(pl.id);
                        if (presetListAdded.has(pl.id)) lists.push(pl.id);
                        else note(t('AutoMod {label}: {plLabel}', { label, plLabel: pl.label }), t('Over the number of word lists one Cipherline server can hold ({maxLists}, including its built-in ones)', { maxLists: RULES_LIMITS.maxLists }));
                    }
                }
                if (lists.length) {
                    if (allow.length) {
                        if (sharedAllowNeeded) { for (const a of allow) if (!sharedAllow.includes(a)) sharedAllow.push(a); allowLists.push(IMPORT_SHARED_ALLOW_LIST_ID); }
                        else {
                            const id = `import.allow.${ruleSeq + 1}`;
                            if (addList({ id, name: `Imported exceptions: ${r.name}`.slice(0, 60), kind: 'keywords', source: 'client_part' }, allow)) allowLists.push(id);
                            else note(t('AutoMod rule {label} (exceptions)', { label }), t('Over the number of word lists one Cipherline server can hold, so the exceptions were not copied and the rule may block words Discord allowed'));
                        }
                    }
                    const def = common(rid('words'), r.name);
                    def.kind = 'keywords';
                    def.params = { lists, whole_word: true, leet: false, ...(allowLists.length ? { allow_lists: allowLists } : {}) };
                    if (r.trigger === 'preset' && !keywords.length) def.params = { ...def.params, leet: true, norm: [...KEYWORD_NORM] };
                    made.push(def);
                }
                if (r.trigger === 'keyword' && r.regex.length) {
                    const ok = r.regex.filter(p => Array.from(p).length <= RULES_LIMITS.maxRegexChars);
                    const tooLong = r.regex.length - ok.length;
                    const room = Math.max(0, RULES_LIMITS.maxRegexes - regexUsed);
                    const take = ok.slice(0, room);
                    if (tooLong > 0) note(`${plural(tooLong, 'pattern')} in ${label}`, t('Longer than the {maxRegexChars} characters a Cipherline pattern can have', { maxRegexChars: RULES_LIMITS.maxRegexChars }));
                    if (ok.length > take.length) note(`${plural(ok.length - take.length, 'pattern')} in ${label}`, t('Over the {maxRegexes} patterns one Cipherline server can hold', { maxRegexes: RULES_LIMITS.maxRegexes }));
                    if (take.length) {
                        const id = `import.rx.${ruleSeq + 1}`;
                        if (addList({ id, name: `Imported patterns: ${r.name}`.slice(0, 60), kind: 'regex', source: 'client_part' }, take)) {
                            regexUsed += take.length;
                            const def = common(rid('patterns'), `${r.name} (patterns)`);
                            def.kind = 'regex';
                            def.params = { lists: [id], target: 'raw' };
                            made.push(def);
                        } else note(t('Patterns in {label}', { label }), t('Over the number of word lists one Cipherline server can hold ({maxLists}, including its built-in ones)', { maxLists: RULES_LIMITS.maxLists }));
                    }
                }
                if (badWords > 0) note(`${plural(badWords, 'word')} in ${label}`, t('Too long, or with a * inside the word; Cipherline allows * only at the start or end'));
                if (r.trigger === 'preset' && r.presets.length > 0 && r.presets.some(p => p !== 'slurs')) {
                    note(t('AutoMod {label}: Discord’s word lists', { label }), t('Discord’s lists are far longer than Cipherline’s own short lists, which leave out words with an ordinary meaning. Add any extra words under Server settings, Rules, Block your own words'));
                }
            } else if (r.trigger === 'mentions') {
                if (r.mentionLimit === undefined) {
                    note(t('AutoMod rule {label}', { label }), t('It had no mention limit set, so there was nothing to copy'));
                } else {
                    const def = common(rid('mentions'), r.name);
                    def.kind = 'mentions';
                    // Mention-raid protection: the same person may not mention more than twice the limit across messages inside a minute.
                    def.params = { max: r.mentionLimit, count_everyone: false, ...(r.mentionRaid ? { window_secs: 60, window_max: Math.min(r.mentionLimit * 2, 100) } : {}) };
                    made.push(def);
                }
                if (r.mentionRaid && r.mentionLimit !== undefined) {
                    note(t('Mention-raid protection in {label}', { label }), t('Discord detects a raid of mentions from many accounts. Cipherline stops one member mentioning more than {min} people across messages in a minute (checked on the sender’s device); many accounts together are not detected', { min: Math.min(r.mentionLimit * 2, 100) }));
                }
            } else if (r.trigger === 'spam') {
                const def = common(rid('spam'), r.name);
                def.kind = 'duplicate';
                def.params = { count: 3, window_secs: 60, min_chars: 4 };
                made.push(def);
                note(t('AutoMod {label}: spam detection', { label }), t('Discord’s detector is a machine-learning check that reads messages on Discord’s servers. Cipherline never does that. Its closest filter, the same message sent 3 times in a minute, was turned on instead and will not catch everything Discord’s does'));
            }

            if (made.length === 0 && r.trigger === 'keyword' && !keywords.length && !r.regex.length) {
                note(t('AutoMod rule {label}', { label }), t('It had no words or patterns left to copy'));
            }
            if (made.length) {
                imported++;
                plan.rules.push(...made);
                if (isProfile) note(t('AutoMod {label}: member names', { label }), t('Names and nicknames are checked on a moderator’s device, against the same words: members whose name matches are listed under Moderation, Reports & tools, to warn or time out. It is not automatic when someone joins or changes their name, and it only flags: Cipherline cannot refuse a name'));
                if (r0.blockInteraction) note(t('Block member interaction in {label}', { label }), t('Cipherline has no equivalent; the rule only flags'));
                if (!r.enabled) note(t('AutoMod rule {label}', { label }), t('It was switched off in Discord. It came over in try-out mode: it counts what it would have caught but blocks nothing, until you turn it on in Server settings, Rules'));
                if (r.alert) {
                    if (r.alertChannel !== undefined) { alertChannels.add(r.alertChannel); wantsAlertChannel ??= r.alertChannel; }
                    else if (r.alertChannelLost) note(t('Alert channel of {label}', { label }), t('The channel Discord posted alerts in no longer exists or did not come over'));
                }
                if (r.timeoutSecs !== undefined) {
                    longestTimeout = Math.max(longestTimeout, r.timeoutSecs);
                    note(t('AutoMod {label}: timing the member out for {timeoutSecs}', { label, timeoutSecs: duration(r.timeoutSecs) }),
                        (r.block ? t('Cipherline’s filters block or flag a message but do not time a member out by themselves. The message is still blocked and flagged, and your moderators’ default timeout was set to {duration}, so timing the member out from the alert starts at Discord’s length', { duration: duration(Math.max(60, Math.min(r.timeoutSecs, 28 * 86_400))) }) : t('Cipherline’s filters block or flag a message but do not time a member out by themselves. Moderators are alerted instead, and your moderators’ default timeout was set to {duration}, so timing the member out from the alert starts at Discord’s length', { duration: duration(Math.max(60, Math.min(r.timeoutSecs, 28 * 86_400))) })));
                }
                if (r.exemptDropped > 0) note(`${plural(r.exemptDropped, 'exemption')} in ${label}`, t('The role or channel is a bot role or did not come over'));
                if (r.entriesCut > 0) note(`${plural(r.entriesCut, 'entry', 'entries')} in ${label}`, t('Over Discord’s own size caps or too long to read, so left out'));
            }
        }
        if (sharedAllowNeeded && sharedAllow.length) {
            if (addList({ id: IMPORT_SHARED_ALLOW_LIST_ID, name: t('Imported exceptions'), kind: 'keywords', source: 'client_part' }, sharedAllow)) {
                note(t('Exceptions of your AutoMod word rules'), t('There was not room for one list per rule, so all exceptions were merged into one list that applies to every imported word rule'));
            } else {
                for (const d of plan.rules) if (Array.isArray((d.params as { allow_lists?: string[] } | undefined)?.allow_lists)) delete (d.params as { allow_lists?: string[] }).allow_lists;
                note(t('Exceptions of your AutoMod word rules'), t('Over the number of word lists one Cipherline server can hold, so no exceptions were copied and the rules may block words Discord allowed'));
            }
        }
        if (am.rules.length > 0 && imported === 0 && plan.notMapped.length === 0) note('AutoMod rules', t('None of them could be turned into Cipherline filters'));
        if (staff.length > 0 && imported > 0) plan.carriedFilters.push(t('Moderators with Administrator or Manage Server are exempt from the imported filters, as in Discord.'));
    }

    // ── Guild-level settings ─────────────────────────────────────────────
    const settings: Record<string, unknown> = {};
    if (mod) {
        if (mod.verificationLevel >= 4) {
            settings.join = { min_account_age_hours: 168, require_verified_email: true, pow_difficulty: 14, approval: 'failing_gate' };
            note(t('Verified phone number'), t('Cipherline has no phone verification. The closest, new accounts must be a week old, verify their email and solve a short puzzle, or wait for a moderator’s approval, was set under Server settings, Safety'));
        } else if (mod.verificationLevel === 3) {
            note(t('Verification: member for 10 minutes'), t('Cipherline lets new members talk at once. Its default join checks (verified email, account at least a day old) are on and cover the rest of Discord’s “high” level'));
        } else if (mod.verificationLevel >= 1) {
            plan.carried.push(t('Join checks: Discord’s {value} verification is covered by Cipherline’s default (verified email, account at least a day old).', { value: ['', 'low', 'medium'][mod.verificationLevel] }));
        }
        if (mod.raidAlertsDisabled) {
            settings.raid = { mode: 'off' };
            plan.carried.push(t('Raid alerts were off in Discord, so raid detection is off here too (Server settings, Safety).'));
        }
        if (mod.invitesDisabled) {
            note('Invites paused', t('Discord had invites paused (usually a short-term raid response). Cipherline’s invites stay open so your people can join; pause them any time under Server settings, Safety'));
        }
        if (mod.mfaLevel >= 1) {
            note(t('Two-factor sign-in for moderators'), t('Discord requires it before a moderator can kick, ban or change the server. Cipherline cannot require that yet; ask your moderators to turn on two-factor sign-in in their own account settings'));
        }
        if (mod.explicitContentFilter >= 1) {
            plan.media = { explicit_blur: 'required' };
            note(t('Explicit image filter'), t('{explicitContentFilter, plural, one {Discord scans images from members without a role and deletes the bad ones. Cipherline never scans images on a server: instead, every member’s app blurs explicit images itself (they can tap Show), for everyone in the server, including members with a role} other {Discord scans every image and deletes the bad ones. Cipherline never scans images on a server: instead, every member’s app blurs explicit images itself (they can tap Show), for everyone in the server}}', { explicitContentFilter: mod.explicitContentFilter }));
        }
        if (mod.membershipScreening) {
            note(t('Membership screening (accept the rules first)'), t('Not turned on, because the rules text is not readable by the bot. Add your rules under Server settings, Rules, then switch on “Members must accept the rules”'));
        }
        // The alerts channel: raid alerts from Discord's own safety setting first, else where the first AutoMod alert went.
        const logChannel = mod.safetyAlertsChannel ?? wantsAlertChannel;
        if (logChannel !== undefined) {
            const where = chanName.get(logChannel) ? `#${chanName.get(logChannel)}` : 'The alerts channel';
            if (channelIsPrivate(snapshot, logChannel)) {
                plan.modLogChannelRef = `c:${logChannel}`;
                note('Alert channels', t('Cipherline sends filter alerts to the Moderator inbox, not into a channel. {where} was set as the mod log, where moderator actions are recorded', { where }));
            } else {
                note('Alert channels', t('Cipherline sends filter alerts to the Moderator inbox, not into a channel. {where} can be seen by every member, and the mod log lists moderator actions, so it was not made the mod log. Pick a private moderators channel under Server settings, Moderation, Logs', { where }));
            }
        }
        const others = new Set(alertChannels); if (mod.safetyAlertsChannel !== undefined) others.add(mod.safetyAlertsChannel);
        if (logChannel !== undefined) others.delete(logChannel);
        if (others.size > 0) note(t('Other alert channels'), `${plural(others.size, 'more alert channel')} cannot be used: Cipherline has one mod log channel`);
    }
    if (Object.keys(settings).length) plan.safetySettings = settings;
    if (longestTimeout >= 60) plan.defaultTimeoutSecs = Math.min(longestTimeout, 28 * 86_400);
    return plan;
}

// ── Binding to the new server's ids ──────────────────────────────────────

export interface BoundModeration {
    rules: RuleDef[];
    lists: RuleListDecl[];
    listEntries: Record<string, string[]>;
    media?: RuleSetMedia;
    modLogChannelId?: string;
    defaultTimeoutSecs?: number;
    /** Things that were in the plan but whose role / channel did not get created. */
    notes: NotMappedItem[];
}

/** Swap `r:N` / `c:N` for the ids the server was built with. A reference that did not resolve is dropped (and said), never sent as a placeholder. */
export function bindModerationPlan(plan: ModerationPlan, refs: { roleRefs?: Record<string, string>; channelRefs?: Record<string, string> }): BoundModeration {
    const notes: NotMappedItem[] = [];
    let lostRoles = 0; let lostChannels = 0;
    const rules = plan.rules.map((r): RuleDef => {
        const out: RuleDef = { ...r };
        if (r.exempt_roles) {
            const ids = r.exempt_roles.map(x => refs.roleRefs?.[x]).filter((x): x is string => typeof x === 'string');
            lostRoles += r.exempt_roles.length - ids.length;
            if (ids.length) out.exempt_roles = ids; else delete out.exempt_roles;
        }
        if (r.scope?.channel_ids) {
            const ids = r.scope.channel_ids.map(x => refs.channelRefs?.[x]).filter((x): x is string => typeof x === 'string');
            lostChannels += r.scope.channel_ids.length - ids.length;
            if (ids.length) out.scope = { channels: r.scope.channels, channel_ids: ids }; else delete out.scope;
        }
        return out;
    });
    if (lostRoles > 0) notes.push({ item: `${plural(lostRoles, 'role exemption')}`, reason: t('The role was not created on the new server, so it is not exempt from the filter') });
    if (lostChannels > 0) notes.push({ item: `${plural(lostChannels, 'channel exemption')}`, reason: t('The channel was not created on the new server, so the filter also applies there') });
    return {
        rules, lists: plan.lists, listEntries: plan.listEntries, ...(plan.media ? { media: plan.media } : {}),
        ...(plan.modLogChannelRef && refs.channelRefs?.[plan.modLogChannelRef] ? { modLogChannelId: refs.channelRefs[plan.modLogChannelRef] } : {}),
        ...(plan.defaultTimeoutSecs ? { defaultTimeoutSecs: plan.defaultTimeoutSecs } : {}),
        notes,
    };
}
