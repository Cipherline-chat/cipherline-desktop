/**
 * The everyday rule presets and the builder that turns "which presets are on" into a rule-set body (moderation Phase 3b-1,
 * plan 2.3 / 3.2). PURE: the Rules settings screen (and the coming redesign of it) only edits a `PresetState` and calls
 * `buildBody`; nothing here knows about React, the network or keys.
 *
 * Standing design rule (owner, 2026-11-27): the everyday path stays simple. Each preset is ONE toggle with a plain sentence;
 * channel scope, role exemptions and the author's note live behind "Advanced" as optional per-preset fields.
 */
import type { RuleDef, RuleListDecl, RuleScope, RuleSetBody, RuleSetMedia } from '@cipherline/shared';
import { KEYWORD_NORM, minEngineFor, RULES_LIMITS, RULES_SCHEMA } from '@cipherline/shared';
import { SCAM_DOMAIN_SEED, SLUR_SEED } from './presetLists';
import { PROFANITY_SEED, SEXUAL_SEED } from './wordPresetLists';
import * as i18n from '../../i18n';

export const PRESET_IDS = ['invite_links', 'scam_links', 'risky_files', 'mention_spam', 'caps_spam', 'emoji_spam', 'repeat_spam', 'slurs', 'profanity', 'sexual_content', 'custom_words'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export interface PresetCopy {
    label: string;
    /** One plain sentence: what a member will notice. */
    blurb: string;
    /** Sensible default for a brand-new Rules screen (everything starts OFF: nothing changes until an owner opts in). */
    defaultOn: boolean;
}

export const PRESET_COPY: Record<PresetId, PresetCopy> = {
    invite_links: { get label() { return i18n.t('Block invite links'); }, get blurb() { return i18n.t('Messages with an invite to another server or group can’t be sent.'); }, defaultOn: false },
    risky_files: { get label() { return i18n.t('Block risky files'); }, get blurb() { return i18n.t('Files that run programs on a computer (like .exe, .bat or .apk) can’t be attached.'); }, defaultOn: false },
    scam_links: { get label() { return i18n.t('Block known scam and phishing links'); }, get blurb() { return i18n.t('Stops links to sites known for stealing accounts. The list is a starter set that grows with updates.'); }, defaultOn: false },
    mention_spam: { get label() { return i18n.t('Limit mentions'); }, get blurb() { return i18n.t('A message can mention at most 5 people or roles.'); }, defaultOn: false },
    caps_spam: { get label() { return i18n.t('Block shouting'); }, get blurb() { return i18n.t('Long messages that are mostly capital letters can’t be sent.'); }, defaultOn: false },
    emoji_spam: { get label() { return i18n.t('Limit emoji'); }, get blurb() { return i18n.t('A message can have at most 10 emoji.'); }, defaultOn: false },
    repeat_spam: { get label() { return i18n.t('Block repeated messages'); }, get blurb() { return i18n.t('The same message sent 3 times in a minute is stopped.'); }, defaultOn: false },
    slurs: { get label() { return i18n.t('Block slurs'); }, get blurb() { return i18n.t('Messages with common English slurs can’t be sent. Capitals, accents, look-alike letters (like 4 for a), stretched letters and letters spaced apart are caught too. The list isn’t shown.'); }, defaultOn: false },
    profanity: { get label() { return i18n.t('Block profanity'); }, get blurb() { return i18n.t('Messages with common swear words can’t be sent. Capitals, look-alike letters and stretched letters are caught too. The list isn’t shown.'); }, defaultOn: false },
    sexual_content: { get label() { return i18n.t('Block sexual content'); }, get blurb() { return i18n.t('Messages with explicit sexual words can’t be sent. Capitals, look-alike letters and stretched letters are caught too. The list isn’t shown.'); }, defaultOn: false },
    custom_words: { get label() { return i18n.t('Block your own words'); }, get blurb() { return i18n.t('Your list stays encrypted: not even Cipherline’s servers can read it.'); }, defaultOn: false },
};

/** Optional per-preset tuning, all behind "Advanced". Absent = the preset's everyday behaviour. */
export interface PresetAdvanced {
    scope?: RuleScope;
    exempt_roles?: string[];
    /** The author's note shown to members after the engine's sentence (at most 200 characters). */
    explanation?: string;
    /** Try it out first: the rule never blocks, it only counts what it would have caught. */
    test_only?: boolean;
    /** Never block: a hit only alerts the moderators (flag). For lists where blocking would do harm (a crisis-word list). */
    alert_only?: boolean;
    /** Others' apps hide a matching message ("Hide + tell mods") instead of the sender being stopped. Receiver-side, so it needs the text. */
    hide?: boolean;
    /** Numbers a person can tune inside the sentence. Absent = the preset's default. Clamped on build. */
    tune?: PresetTune;
}

/** Inline-editable numbers. `capsPercent` is the share of capitals (0-100) a long message may reach before it is stopped. */
export interface PresetTune { max?: number; capsPercent?: number; count?: number; windowSecs?: number }

export const TUNE_LIMITS = {
    mentionsMax: { min: 1, max: 50, def: 5 },
    emojiMax: { min: 1, max: 100, def: 10 },
    capsPercent: { min: 30, max: 100, def: 70 },
    repeatCount: { min: 2, max: 20, def: 3 },
    repeatWindowSecs: { min: 10, max: 3600, def: 60 },
} as const;

const clampInt = (v: number | undefined, lo: number, hi: number, def: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : def;

/**
 * File endings that run a program or install something on a computer or phone. Deliberately CONSERVATIVE: documents, images, archives
 * (.zip) and media are never on it, so turning it on does not annoy people sharing normal files. Matching is on the file NAME the
 * sender's app sees (the server never sees names: they travel inside the encrypted message).
 */
export const RISKY_FILE_EXTS = [
    'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl', 'lnk', 'reg', 'hta',
    'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'ps1', 'jar', 'apk', 'dmg', 'pkg', 'app',
] as const;

/** What happens when a filter matches (the "What happens" menu). `test` = never acts, only counts what it would have caught. */
export type FilterResponse = 'off' | 'block' | 'hide' | 'alert' | 'test';

/** Which responses make sense for a filter. Hiding and alerting act on the receiver's copy of the TEXT, so file rules only block. */
export function responsesFor(p: PresetId): FilterResponse[] {
    return p === 'risky_files' ? ['block', 'test', 'off'] : ['block', 'hide', 'alert', 'test', 'off'];
}

export function responseOf(state: PresetState, p: PresetId): FilterResponse {
    if (!state.enabled[p]) return 'off';
    const a = state.advanced[p] ?? {};
    if (a.test_only) return 'test';
    if (a.alert_only) return 'alert';
    if (a.hide) return 'hide';
    return 'block';
}

/** Pure: the state after picking a response. Turning a filter on from Off never changes its other options. */
export function withResponse(state: PresetState, p: PresetId, r: FilterResponse): PresetState {
    const adv = { ...(state.advanced[p] ?? {}) };
    delete adv.test_only; delete adv.alert_only; delete adv.hide;
    if (r === 'test') adv.test_only = true;
    if (r === 'alert') adv.alert_only = true;
    if (r === 'hide') adv.hide = true;
    const advanced = { ...state.advanced };
    if (Object.keys(adv).length) advanced[p] = adv; else delete advanced[p];
    return { ...state, enabled: { ...state.enabled, [p]: r !== 'off' }, advanced };
}

/** The tuned numbers with defaults filled in, for the sentence. */
export function tuneOf(adv: PresetAdvanced | undefined): { max: number; capsPercent: number; count: number; windowSecs: number; emojiMax: number } {
    const t = adv?.tune ?? {};
    return {
        max: clampInt(t.max, TUNE_LIMITS.mentionsMax.min, TUNE_LIMITS.mentionsMax.max, TUNE_LIMITS.mentionsMax.def),
        emojiMax: clampInt(t.max, TUNE_LIMITS.emojiMax.min, TUNE_LIMITS.emojiMax.max, TUNE_LIMITS.emojiMax.def),
        capsPercent: clampInt(t.capsPercent, TUNE_LIMITS.capsPercent.min, TUNE_LIMITS.capsPercent.max, TUNE_LIMITS.capsPercent.def),
        count: clampInt(t.count, TUNE_LIMITS.repeatCount.min, TUNE_LIMITS.repeatCount.max, TUNE_LIMITS.repeatCount.def),
        windowSecs: clampInt(t.windowSecs, TUNE_LIMITS.repeatWindowSecs.min, TUNE_LIMITS.repeatWindowSecs.max, TUNE_LIMITS.repeatWindowSecs.def),
    };
}

/** One plain sentence for a filter row, with the current numbers ("At most 5 mentions in a message."). */
export function presetBlurb(p: PresetId, adv?: PresetAdvanced): string {
    const t = tuneOf(adv);
    switch (p) {
        case 'mention_spam': return `A message can mention at most ${t.max} ${t.max === 1 ? 'person or role' : 'people or roles'}.`;
        case 'emoji_spam': return `A message can have at most ${t.emojiMax} emoji.`;
        case 'caps_spam': return `Long messages that are ${t.capsPercent}% or more capital letters can’t be sent.`;
        case 'repeat_spam': return `The same message sent ${t.count} times in ${t.windowSecs >= 60 && t.windowSecs % 60 === 0 ? `${t.windowSecs / 60} ${t.windowSecs === 60 ? 'minute' : 'minutes'}` : `${t.windowSecs} seconds`} is stopped.`;
        default: return PRESET_COPY[p].blurb;
    }
}

/**
 * "Explicit images for everyone" (media.explicit_blur + media.explicit_action, packages/shared/moderation/rules.ts). Not an engine filter: with Blur
 * every member's own app blurs images ITS model finds explicit and each member can still tap Show; with Block the sender's app refuses such an
 * image and members' apps hide one that gets through. `extra` carries keys a newer
 * author put in `media`, so saving from this screen never drops them.
 */
export interface ExplicitBlurSetting {
    on: boolean;
    /** Blur (default, tap to show) or Block (senders refused, members' apps hide it). Written as `media.explicit_action`, beside `explicit_blur: 'required'`. */
    action?: 'blur' | 'block';
    scope?: RuleScope;
    extra?: Record<string, unknown>;
}

export interface PresetState {
    /** Absent = never set (no `media` field at all in the document). */
    explicitBlur?: ExplicitBlurSetting;
    enabled: Partial<Record<PresetId, boolean>>;
    advanced: Partial<Record<PresetId, PresetAdvanced>>;
    /** The custom blocked words (E2EE). Stored in the policy channel, never in the signed document. */
    customWords: string[];
    /** The list's display name members see ("Blocks words on the list ...", never its contents). */
    customListName: string;
}

export const emptyPresetState = (): PresetState => ({ enabled: {}, advanced: {}, customWords: [], customListName: 'Blocked words' });

export const SCAM_LIST_ID = 'preset.scam_domains';
export const SLUR_LIST_ID = 'preset.slurs';
export const PROFANITY_LIST_ID = 'preset.profanity';
export const SEXUAL_LIST_ID = 'preset.sexual_content';
/** The built-in word presets: id -> the list id and the seed it ships (slurs has its own `slurList` field for older call sites). */
export const WORD_PRESET_LISTS: Readonly<Record<'profanity' | 'sexual_content', { listId: string; name: string; seed: readonly string[] }>> = {
    profanity: { listId: PROFANITY_LIST_ID, get name() { return i18n.t('Profanity'); }, seed: PROFANITY_SEED },
    sexual_content: { listId: SEXUAL_LIST_ID, get name() { return i18n.t('Sexual content'); }, seed: SEXUAL_SEED },
};
export const CUSTOM_LIST_ID = 'custom.words';
const ruleId = (p: PresetId): string => `preset.${p}`;
export const presetOfRule = (id: string): PresetId | null => (PRESET_IDS as readonly string[]).includes(id.replace(/^preset\./, '')) && id.startsWith('preset.') ? (id.slice(7) as PresetId) : null;

/** The protection levels the Safety screen offers (the server owns them; this file only needs their names). */
export type ProtectionLevelName = 'relaxed' | 'balanced' | 'strict';

/**
 * Which filters a protection level SUGGESTS (owner decision D5): "Block slurs" is on in Balanced and Strict and off in Relaxed. It is a
 * SUGGESTION for a server that has never published rules: the Rules screen opens with it switched on and the owner saves it, because a rule
 * set is signed by a moderator's own device (the server cannot publish one for them). Once a rule set exists it is never overwritten from
 * the level: whatever the owner saved wins, and they can switch the filter off or change what it does like any other.
 */
export function suggestedPresetsForLevel(level: string | null | undefined): Partial<Record<PresetId, boolean>> {
    return level === 'balanced' || level === 'strict' ? { slurs: true } : {};
}

/** Presets that have nothing to enforce yet (an empty list): the toggle is shown but explains why it cannot be on. */
export function presetUnavailableReason(p: PresetId, state?: PresetState): string | null {
    if (p === 'slurs' && SLUR_SEED.length === 0) return i18n.t('The built-in list is empty in this version of the app.');
    if ((p === 'profanity' || p === 'sexual_content') && WORD_PRESET_LISTS[p].seed.length === 0) return i18n.t('The built-in list is empty in this version of the app.');
    if (p === 'custom_words' && state && cleanWords(state.customWords).length === 0) return i18n.t('Add at least one word.');
    return null;
}

/** Trim, drop empties, de-dupe (case-insensitively), keep within the engine's limits. */
export function cleanWords(words: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const w of words) {
        const t = w.trim().replace(/\s+/g, ' ');
        if (!t || t.length > RULES_LIMITS.maxEntryChars) continue;
        const k = t.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(t);
        if (out.length >= RULES_LIMITS.maxListEntries) break;
    }
    return out;
}

const BLOCK_AND_FLAG = [{ type: 'block' }, { type: 'flag' }];
const HIDE_AND_FLAG = [{ type: 'hide' }, { type: 'flag' }];

function ruleFor(p: PresetId, a: PresetAdvanced | undefined): RuleDef {
    const base: RuleDef = { id: ruleId(p), name: PRESET_COPY[p].label, category: 'protect', kind: 'links' };
    switch (p) {
        case 'invite_links': Object.assign(base, { kind: 'links', params: { mode: 'deny', block_invites: true }, actions: BLOCK_AND_FLAG }); break;
        case 'scam_links': Object.assign(base, { kind: 'links', params: { mode: 'deny', lists: [SCAM_LIST_ID] }, actions: BLOCK_AND_FLAG }); break;
        case 'risky_files': Object.assign(base, { kind: 'attachments', params: { deny_ext: [...RISKY_FILE_EXTS] }, actions: BLOCK_AND_FLAG }); break;
        case 'mention_spam': Object.assign(base, { kind: 'mentions', params: { max: tuneOf(a).max }, actions: [{ type: 'block' }] }); break;
        case 'caps_spam': Object.assign(base, { kind: 'caps', params: { max_permille: tuneOf(a).capsPercent * 10, min_letters: 12 }, actions: [{ type: 'block' }] }); break;
        case 'emoji_spam': Object.assign(base, { kind: 'emoji', params: { max: tuneOf(a).emojiMax }, actions: [{ type: 'block' }] }); break;
        case 'repeat_spam': Object.assign(base, { kind: 'duplicate', params: { count: tuneOf(a).count, window_secs: tuneOf(a).windowSecs, min_chars: 4 }, actions: [{ type: 'block' }] }); break;
        case 'slurs': Object.assign(base, { kind: 'keywords', params: { lists: [SLUR_LIST_ID], leet: true, whole_word: true, norm: [...KEYWORD_NORM] }, actions: BLOCK_AND_FLAG }); break;
        case 'profanity': case 'sexual_content': Object.assign(base, { kind: 'keywords', params: { lists: [WORD_PRESET_LISTS[p].listId], leet: true, whole_word: true, norm: [...KEYWORD_NORM] }, actions: BLOCK_AND_FLAG }); break;
        case 'custom_words': Object.assign(base, { kind: 'keywords', params: { lists: [CUSTOM_LIST_ID], leet: true, whole_word: true, norm: [...KEYWORD_NORM] }, actions: BLOCK_AND_FLAG }); break;
    }
    if (a?.scope && a.scope.channels !== 'all') base.scope = a.scope;
    if (a?.exempt_roles?.length) base.exempt_roles = a.exempt_roles;
    if (a?.explanation?.trim()) base.explanation = a.explanation.trim().slice(0, RULES_LIMITS.maxExplanationChars);
    if (a?.test_only) base.mode = 'test';
    if (a?.hide && p !== 'risky_files') base.actions = HIDE_AND_FLAG;
    if (a?.alert_only && p !== 'risky_files') base.actions = [{ type: 'flag' }];
    return base;
}

/** The signed `media` field for this state; undefined when nothing was ever asked (no field, so an untouched server's document is unchanged). */
export function mediaFor(state: PresetState): RuleSetMedia | undefined {
    const b = state.explicitBlur;
    if (!b) return undefined;
    const media: RuleSetMedia = { ...(b.extra ?? {}), explicit_blur: b.on ? 'required' : 'off' };
    if (b.on && b.scope && b.scope.channels !== 'all') media.scope = b.scope;
    else delete media.scope;
    // The action rides BESIDE explicit_blur (which stays 'required'), so an app that predates it still blurs. Blur = the field is simply absent.
    if (b.on && b.action === 'block') media.explicit_action = 'block';
    else delete media.explicit_action;
    return media;
}

export interface BuiltRules {
    /** The `media` field of the document (see `mediaFor`). */
    media?: RuleSetMedia;
    rules: RuleDef[];
    /** Declarations for the lists the rules use. A `custom` list's `content_hash` is filled by the publisher (engine.listHash). */
    lists: RuleListDecl[];
    /** Plaintext of the custom list (goes ONLY into the encrypted policy-channel message). */
    customList: string[] | null;
    /** The built-in slur list, when "Block slurs" is on. Travels like the custom list (encrypted policy message, hash in the signed document), never inline. */
    slurList: string[] | null;
    /**
     * The contents of every OTHER `client_part` list the document declares (lists this screen does not manage: the Discord server import's word
     * lists). They travel in the same encrypted policy message, so a re-save from any screen keeps them instead of dropping what it cannot see.
     */
    extraClientLists?: Record<string, string[]>;
}

/**
 * A channel exception on "Block invite links" (scope: every channel EXCEPT these) is the owner saying "invites are fine there". A separate
 * hold-all-links rule (links, mode allow, nothing on the allow list: e.g. "Hold links from brand-new members") still blocks an invite in that
 * channel, so the exception did nothing for the people the hold rule covers. Rules are judged one by one, so reconcile at build time: such a hold
 * rule gets the same channels added to its own exceptions. In place; a hold rule scoped to chosen channels simply drops them.
 */
export function reconcileInviteExceptions(rules: RuleDef[]): void {
    const inv = rules.find(r => r.id === ruleId('invite_links'));
    if (!inv || inv.scope?.channels !== 'exclude' || !inv.scope.channel_ids?.length) return;
    const ex = inv.scope.channel_ids;
    for (const r of rules) {
        const p = (r.params ?? {}) as { mode?: string; domains?: unknown[]; lists?: unknown[]; block_invites?: boolean };
        const holdsAllLinks = r.kind === 'links' && r.id !== inv.id && p.mode === 'allow' && !(p.domains?.length) && !(p.lists?.length);
        if (!holdsAllLinks) continue;
        const sc = r.scope;
        if (!sc || sc.channels === 'all') r.scope = { channels: 'exclude', channel_ids: [...ex] };
        else if (sc.channels === 'exclude') r.scope = { channels: 'exclude', channel_ids: [...new Set([...(sc.channel_ids ?? []), ...ex])] };
        else r.scope = { channels: 'include', channel_ids: (sc.channel_ids ?? []).filter(c => !ex.includes(c)) };
    }
}

/** Presets that are on and actually have something to enforce become rules, in the stable PRESET_IDS order. */
export function buildRules(state: PresetState, foreign: { rules: RuleDef[]; lists: RuleListDecl[]; listEntries?: Record<string, string[]> } = { rules: [], lists: [] }): BuiltRules {
    const rules: RuleDef[] = [];
    const lists: RuleListDecl[] = [];
    const extraClientLists: Record<string, string[]> = {};
    const words = cleanWords(state.customWords);
    for (const p of PRESET_IDS) {
        if (!state.enabled[p] || presetUnavailableReason(p, state)) continue;
        rules.push(ruleFor(p, state.advanced[p]));
        if (p === 'scam_links') lists.push({ id: SCAM_LIST_ID, name: i18n.t('Known scam sites'), kind: 'domains', source: 'inline', entries: [...SCAM_DOMAIN_SEED] });
        if (p === 'slurs') lists.push({ id: SLUR_LIST_ID, name: i18n.t('Slurs'), kind: 'keywords', source: 'client_part' });
        if (p === 'profanity' || p === 'sexual_content') {
            const w = WORD_PRESET_LISTS[p];
            lists.push({ id: w.listId, name: w.name, kind: 'keywords', source: 'client_part' });
            extraClientLists[w.listId] = [...w.seed];
        }
        if (p === 'custom_words') lists.push({ id: CUSTOM_LIST_ID, name: state.customListName.trim().slice(0, 60) || i18n.t('Blocked words'), kind: 'keywords', source: 'client_part' });
    }
    // Rules this screen does not manage (authored elsewhere, e.g. a phone builder) are carried through untouched, never dropped.
    const customList = rules.some(r => r.id === ruleId('custom_words')) ? words : null;
    const slurList = rules.some(r => r.id === ruleId('slurs')) ? [...SLUR_SEED] : null;
    for (const r of foreign.rules) if (!rules.some(x => x.id === r.id)) rules.push({ ...r });
    for (const l of foreign.lists) {
        if (lists.some(x => x.id === l.id)) continue;
        lists.push(l);
        const entries = l.source === 'client_part' ? foreign.listEntries?.[l.id] : undefined;
        if (entries) extraClientLists[l.id] = entries;
    }
    reconcileInviteExceptions(rules);
    return { rules, lists, customList, slurList, ...(Object.keys(extraClientLists).length ? { extraClientLists } : {}), ...(mediaFor(state) ? { media: mediaFor(state) } : {}) };
}

/** The signed body minus the parts the publisher fills (version chain, signer, time, client_part). */
export function buildBody(args: {
    serverId: string; version: number; prevHash: string | null; signer: { user_id: string; device_id: string }; createdAt: number; built: BuiltRules;
}): RuleSetBody {
    return {
        schema: RULES_SCHEMA, server_id: args.serverId, version: args.version, prev_hash: args.prevHash,
        min_engine: minEngineFor(args.built.rules), signer: args.signer, created_at: args.createdAt, rules: args.built.rules, lists: args.built.lists,
        ...(args.built.media ? { media: args.built.media } : {}),
    };
}

/** Read a published document back into a PresetState, so the screen reopens exactly as it was saved. Unknown rules are kept out of the UI, not lost: see `foreignRules`. */
export function stateFromDocument(doc: { rules: RuleDef[]; lists: RuleListDecl[]; media?: RuleSetMedia } | null, customWords: string[] | null, allLists: Record<string, string[]> = {}): { state: PresetState; foreignRules: RuleDef[]; foreignLists: RuleListDecl[]; foreignListEntries: Record<string, string[]> } {
    const state = emptyPresetState();
    const foreign: RuleDef[] = [];
    if (!doc) return { state, foreignRules: foreign, foreignLists: [], foreignListEntries: {} };
    const m = doc.media;
    if (m && typeof m === 'object' && !Array.isArray(m)) {
        const { explicit_blur: mode, explicit_action: action, scope, ...extra } = m;
        const sc = scope && typeof scope === 'object' && !Array.isArray(scope) && (scope.channels === 'include' || scope.channels === 'exclude')
            ? { channels: scope.channels, channel_ids: (scope.channel_ids ?? []).filter((x): x is string => typeof x === 'string') } as RuleScope : undefined;
        state.explicitBlur = { on: mode === 'required', ...(action === 'block' ? { action: 'block' as const } : {}), ...(sc ? { scope: sc } : {}), ...(Object.keys(extra).length ? { extra } : {}) };
    }
    for (const r of doc.rules) {
        const p = presetOfRule(r.id);
        if (!p) { foreign.push(r); continue; }
        state.enabled[p] = true;
        const adv: PresetAdvanced = {};
        if (r.scope && r.scope.channels !== 'all') adv.scope = r.scope;
        if (r.exempt_roles?.length) adv.exempt_roles = r.exempt_roles;
        if (r.explanation) adv.explanation = r.explanation;
        if (r.mode === 'test') adv.test_only = true;
        if ((r.actions?.length ?? 0) > 0 && !r.actions!.some(a => a.type === 'block' || a.type === 'hide')) adv.alert_only = true;
        else if (r.actions?.some(a => a.type === 'hide') && !r.actions.some(a => a.type === 'block')) adv.hide = true;
        const prm = (r.params ?? {}) as Record<string, number>;
        const tune: PresetTune = {};
        // Only numbers that differ from the preset's default are remembered, so an untouched filter round-trips to exactly what it was.
        const diff = (v: unknown, def: number): v is number => typeof v === 'number' && v !== def;
        if (p === 'mention_spam' && diff(prm.max, TUNE_LIMITS.mentionsMax.def)) tune.max = prm.max;
        if (p === 'emoji_spam' && diff(prm.max, TUNE_LIMITS.emojiMax.def)) tune.max = prm.max;
        if (p === 'caps_spam' && diff(prm.max_permille, TUNE_LIMITS.capsPercent.def * 10)) tune.capsPercent = Math.round(prm.max_permille / 10);
        if (p === 'repeat_spam') {
            if (diff(prm.count, TUNE_LIMITS.repeatCount.def)) tune.count = prm.count;
            if (diff(prm.window_secs, TUNE_LIMITS.repeatWindowSecs.def)) tune.windowSecs = prm.window_secs;
        }
        if (Object.keys(tune).length) adv.tune = tune;
        if (Object.keys(adv).length) state.advanced[p] = adv;
    }
    const custom = doc.lists.find(l => l.id === CUSTOM_LIST_ID);
    if (custom?.name) state.customListName = custom.name;
    if (customWords) state.customWords = customWords;
    const managedLists = new Set([SCAM_LIST_ID, SLUR_LIST_ID, PROFANITY_LIST_ID, SEXUAL_LIST_ID, CUSTOM_LIST_ID]);
    const foreignLists = doc.lists.filter(l => !managedLists.has(l.id));
    const foreignListEntries: Record<string, string[]> = {};
    for (const l of foreignLists) if (l.source === 'client_part' && allLists[l.id]) foreignListEntries[l.id] = allLists[l.id];
    return { state, foreignRules: foreign, foreignLists, foreignListEntries };
}
