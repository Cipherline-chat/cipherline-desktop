/**
 * Pure view-model for the Rules & filters screens (SPEC 5.4): the words on each filter row, the "What happens" menu copy, and the
 * mapping between a preset's channel scope and the kit's ScopeValue. No React, no I/O, so the decisions are unit-tested.
 * (State and rule building stay in utils/rules/rulePresets.ts; this file only describes them.)
 */
import type { RuleScope } from '@cipherline/shared';
import { EVERYWHERE, normaliseScope, type ScopeValue } from '../kit/sentence';
import type { FilterResponse, PresetId } from '../../../utils/rules/rulePresets';
import { t } from '../../../i18n';

export type FilterIconName = 'link' | 'shield' | 'file' | 'at' | 'caps' | 'smile' | 'repeat' | 'ban' | 'list';

export interface FilterMeta { icon: FilterIconName; /** Which numbers the expanded sentence edits. */ tunes: 'none' | 'mentions' | 'emoji' | 'caps' | 'repeat' }

/** Display order on the page: protections people reach for first, the words filters last. */
export const FILTER_ORDER: readonly PresetId[] = ['invite_links', 'scam_links', 'risky_files', 'mention_spam', 'emoji_spam', 'caps_spam', 'repeat_spam', 'slurs', 'profanity', 'sexual_content', 'custom_words'];

export const FILTER_META: Record<PresetId, FilterMeta> = {
    invite_links: { icon: 'link', tunes: 'none' },
    scam_links: { icon: 'shield', tunes: 'none' },
    risky_files: { icon: 'file', tunes: 'none' },
    mention_spam: { icon: 'at', tunes: 'mentions' },
    emoji_spam: { icon: 'smile', tunes: 'emoji' },
    caps_spam: { icon: 'caps', tunes: 'caps' },
    repeat_spam: { icon: 'repeat', tunes: 'repeat' },
    slurs: { icon: 'ban', tunes: 'none' },
    profanity: { icon: 'ban', tunes: 'none' },
    sexual_content: { icon: 'ban', tunes: 'none' },
    custom_words: { icon: 'list', tunes: 'none' },
};

export const RESPONSE_COPY: Record<FilterResponse, { label: string; detail: string }> = {
    block: { get label() { return t('Block'); }, get detail() { return t('The sender’s app stops the message before it is sent and says why.'); } },
    hide: { get label() { return t('Hide + tell mods'); }, get detail() { return t('It is sent, but everyone’s app hides it behind “Hidden by a server rule” and moderators get an alert.'); } },
    alert: { get label() { return t('Tell mods only'); }, get detail() { return t('Nothing is blocked or hidden. Moderators get an alert to look at it.'); } },
    test: { get label() { return t('Test only'); }, get detail() { return t('Never acts. It only counts what it would have caught, so you can try it safely.'); } },
    off: { get label() { return t('Off'); }, get detail() { return t('This filter does nothing.'); } },
};

/** Tone for the pill that shows the current response: Test only is aqua, Off is neutral, the rest are the "on" tone. */
export function responseTone(r: FilterResponse): 'on' | 'test' | 'off' { return r === 'off' ? 'off' : r === 'test' ? 'test' : 'on'; }

export const toScopeValue = (s: RuleScope | undefined): ScopeValue =>
    !s || s.channels === 'all' ? EVERYWHERE : normaliseScope({ mode: s.channels === 'include' ? 'only' : 'except', ids: s.channel_ids ?? [] });

export function fromScopeValue(v: ScopeValue): RuleScope {
    const n = normaliseScope(v);
    return n.mode === 'everywhere' ? { channels: 'all', channel_ids: [] } : { channels: n.mode === 'only' ? 'include' : 'exclude', channel_ids: n.ids };
}

/** "Nobody", "Mods", "Mods and Admins", "Mods and 2 more": who a filter skips. `name` resolves a role id. */
export function skipSummary(ids: readonly string[], name: (id: string) => string): string {
    if (ids.length === 0) return t('Nobody');
    const names = ids.map(name);
    return names.length <= 2 ? names.join(' and ') : t('{name1} and {value} more', { name1: names[0], value: names.length - 1 });
}

/** Split pasted or typed text into words: newlines and commas separate, blanks go. (Cleaning/limits live in `cleanWords`.) */
export const splitWords = (text: string): string[] => text.split(/[\n,]/).map(w => w.trim()).filter(Boolean);

/** How many chips show before "+N more". */
export const CHIP_PREVIEW = 24;

// ── "Blur explicit images for everyone" (media.explicit_blur) ──────────────────────────────────────────

export const MEDIA_BLUR_COPY = {
    get label() { return t('Explicit images for everyone'); },
    /** The sentence on the row. Says what members notice and, for Blur, that they keep control. */
    get blurb() { return t('Every member’s app checks images on their own device and blurs or blocks the ones that look explicit.'); },
    on: { get label() { return t('On'); }, get detail() { return t('Members’ apps check images on their own device, whatever their personal setting is.'); } },
    off: { get label() { return t('Off'); }, get detail() { return t('Each member’s own setting decides.'); } },
    get when() { return t('an image looks explicit to a member’s device'); },
    /** What happens, by action. */
    get thenBlur() { return t('Blur it for that member. They can tap Show. The check runs on their device and nothing is sent anywhere.'); },
    get thenBlock() { return t('Hide it from that member completely, and refuse it when someone tries to send it here. There is no Show button. The check runs on their device and nothing is sent anywhere.'); },
    actions: {
        blur: { get label() { return t('Blur'); }, get detail() { return t('Blurred, and each member can tap Show.'); } },
        block: { get label() { return t('Block'); }, get detail() { return t('Refused at sending. If one still arrives, members see “Explicit image hidden” and cannot show it.'); } },
    },
    /** Honest limits, shown once on the open row. */
    get note() { return t('A comfort filter, not moderation: it can miss images and can blur or block harmless ones. Members whose app is older than this setting will blur but not block, and an older app will not refuse the send.'); },
} as const;

/** What the row's pill says. */
export const mediaBlurLabel = (on: boolean): string => (on ? MEDIA_BLUR_COPY.on.label : MEDIA_BLUR_COPY.off.label);
