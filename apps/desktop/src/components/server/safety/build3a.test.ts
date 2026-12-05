import { describe, expect, it } from 'vitest';
import { buildLockdownBody, parseSafetyAlert } from '../../../utils/safety';
import {
    DEFAULT_SPAM, LOG_CATEGORIES, SPAM_LIMITS, buildAiChangesPut, buildLogsPut, buildSpamPut, modConfigOf, spamOutcomeText,
} from './safetyLogic';
import { DEFAULT_FILTERS, activeFilterChips, buildAuditParams, clearFilter, isFiltered } from '../audit/auditModel';

const lk = { categoryLabel: (x: string) => x, actorLabel: (x: string) => x, memberLabel: (x: string) => x, channelLabel: (x: string) => x };

describe('mod document defaults (an API that predates the spam / logs additions sends none)', () => {
    it('spam rules are OFF and in Test only mode; Tier B is OFF; AI changes are allowed', () => {
        const m = modConfigOf({ mod: { pending_migration: false, config: {}, warnings: [] } });
        expect(m.spam).toEqual(DEFAULT_SPAM);
        expect(m.spam.flood.enabled).toBe(false);
        expect(m.spam.flood.test_only).toBe(true);
        expect(m.spam.reaction_spam.test_only).toBe(true);
        expect(m.logs.edits_deletes).toBe(false);
        expect(m.logs.categories.settings).toBe(false);
        expect(m.ai_changes).toBe('allowed');
    });
    it('a partial server answer is merged over the defaults, and only "blocked" counts as blocked', () => {
        const m = modConfigOf({ mod: { pending_migration: false, warnings: [], config: { ai_changes: 'blocked', spam: { flood: { enabled: true, messages: 8 } }, logs: { mod_log_channel_id: 'c', categories: { moderation: true, invites: false, safety: true }, include_automated: true } } } });
        expect(m.ai_changes).toBe('blocked');
        expect(m.spam.flood).toMatchObject({ enabled: true, messages: 8, window_s: 10, test_only: true });
        expect(m.logs.categories.settings).toBe(false);
        expect(modConfigOf({ mod: { pending_migration: false, warnings: [], config: { ai_changes: 'nonsense' as never } } }).ai_changes).toBe('allowed');
    });
});

describe('buildSpamPut', () => {
    it('clamps every number into the API range so a typo never bounces the save', () => {
        expect(buildSpamPut('flood', { messages: 999, window_s: 1, timeout_s: 5 })).toEqual({ mod: { spam: { flood: { messages: SPAM_LIMITS.flood.max, window_s: SPAM_LIMITS.window.min, timeout_s: SPAM_LIMITS.timeout.min } } } });
        expect(buildSpamPut('reaction_spam', { reactions: 1 })).toEqual({ mod: { spam: { reaction_spam: { reactions: SPAM_LIMITS.reactions.min } } } });
        expect(buildSpamPut('flood', { messages: 4.9 }).mod.spam.flood.messages).toBe(4);
    });
    it('names the count key per rule and sends only what changed', () => {
        expect(buildSpamPut('flood', { enabled: true })).toEqual({ mod: { spam: { flood: { enabled: true } } } });
        expect(Object.keys(buildSpamPut('reaction_spam', { reactions: 12 }).mod.spam.reaction_spam)).toEqual(['reactions']);
    });
});

describe('spamOutcomeText', () => {
    it('Test only never promises a punishment', () => {
        expect(spamOutcomeText({ ...DEFAULT_SPAM.flood, test_only: true, action: 'timeout' })).toMatch(/Nobody is punished/);
    });
    it('says the time-out length in plain units once Test only is off', () => {
        expect(spamOutcomeText({ ...DEFAULT_SPAM.flood, test_only: false, action: 'timeout', timeout_s: 60 })).toBe('Time them out for 1 minute and tell the mods.');
        expect(spamOutcomeText({ ...DEFAULT_SPAM.flood, test_only: false, action: 'timeout', timeout_s: 7200 })).toBe('Time them out for 2 hours and tell the mods.');
        expect(spamOutcomeText({ ...DEFAULT_SPAM.flood, test_only: false, action: 'timeout', timeout_s: 90 })).toBe('Time them out for 90 seconds and tell the mods.');
        expect(spamOutcomeText({ ...DEFAULT_SPAM.flood, test_only: false, action: 'alert' })).toBe('Only tell the mods.');
    });
});

describe('logs and AI builders', () => {
    it('log categories carry the four API categories, with settings last', () => {
        expect(LOG_CATEGORIES.map(c => c.id)).toEqual(['moderation', 'safety', 'invites', 'settings']);
    });
    it('buildLogsPut sends the Tier B preference as its own key', () => {
        expect(buildLogsPut({ edits_deletes: false })).toEqual({ mod: { logs: { edits_deletes: false } } });
        expect(buildLogsPut({ categories: { settings: true } })).toEqual({ mod: { logs: { categories: { settings: true } } } });
    });
    it('buildAiChangesPut', () => {
        expect(buildAiChangesPut('blocked')).toEqual({ mod: { ai_changes: 'blocked' } });
    });
});

describe('lockdown body', () => {
    const base = { durationId: '30', joinMode: 'queue' as const, quarantine: true, slowmode: true, slowmodeSeconds: 30 };
    it('only sends staff_only when it is on (an older API would reject the unknown key)', () => {
        expect(buildLockdownBody(base)).not.toHaveProperty('staff_only');
        expect(buildLockdownBody({ ...base, staffOnly: false })).not.toHaveProperty('staff_only');
        expect(buildLockdownBody({ ...base, staffOnly: true })).toMatchObject({ staff_only: true });
    });
});

describe('safety alert poke parsing', () => {
    const S = '00000000-0000-4000-8000-0000000000a1';
    const ROW = '00000000-0000-4000-8000-0000000000a2';
    it('keeps the stored row id, the test flag and the count, and drops a malformed id', () => {
        expect(parseSafetyAlert({ server_id: S, kind: 'flood', item_id: ROW, test: true, count: 7 })).toMatchObject({ item_id: ROW, test: true, count: 7 });
        expect(parseSafetyAlert({ server_id: S, kind: 'flood', item_id: 'not-an-id' })).not.toHaveProperty('item_id');
    });
});

describe('audit: "Made through an AI assistant" filter', () => {
    it('sends via=mcp only when on', () => {
        expect(buildAuditParams(DEFAULT_FILTERS)).not.toHaveProperty('via');
        expect(buildAuditParams({ ...DEFAULT_FILTERS, ai: true }).via).toBe('mcp');
    });
    it('shows a removable chip, counts as filtered, and clears', () => {
        const s = { ...DEFAULT_FILTERS, ai: true };
        expect(activeFilterChips(s, lk)).toContainEqual({ key: 'ai', label: 'Made through an AI assistant' });
        expect(isFiltered(s)).toBe(true);
        expect(clearFilter(s, 'ai').ai).toBe(false);
        expect(isFiltered(DEFAULT_FILTERS)).toBe(false);
    });
});
