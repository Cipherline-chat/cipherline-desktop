import { describe, expect, it } from 'vitest';
import type { BatchBuild } from './batch';
import { ALLOW_WEAKER_TEXTS, assistOf, belowRecommended, withRecommended } from './recommended';

const weak = (): BatchBuild => ({
    bundle: {
        safety: { level: 'relaxed' },
        moderation: { join_checks: { on_hit: 'alert' }, automod: { bypass_action: 'delete' } },
        logs: { categories: { moderation: false, safety: true }, include_automated: false },
    } as never,
    parts: [],
    mergeSafety: 'use_template',
    rules: { set: [{ preset: 'caps_spam', mode: 'test' }, { preset: 'scam_links', mode: 'on' }], off: ['invite_links'], list: { entries: ['x'], mode: 'replace' } },
    lockdown: null,
    source: { kind: 'file' },
    newServer: null,
    problems: [],
    dangerous: [ALLOW_WEAKER_TEXTS()[0], 'The filter "Block invite links" would be switched OFF.', 'Deletes #old'],
    dangerousGroups: ['safety', 'filters', 'channels'] as never,
});

const strong = (): BatchBuild => ({
    ...weak(),
    bundle: { safety: { level: 'strict' }, moderation: { join_checks: { on_hit: 'refuse' }, automod: { bypass_action: 'delete_timeout' } }, logs: { categories: { moderation: true }, include_automated: true } } as never,
    mergeSafety: 'keep_stronger',
    rules: { set: [{ preset: 'caps_spam', mode: 'on' }], off: [], list: { entries: ['x'], mode: 'add' } },
    dangerous: [],
    dangerousGroups: [],
});

describe('belowRecommended', () => {
    it('names every weaker setting, by group', () => {
        const b = belowRecommended(weak());
        expect(b.safety).toHaveLength(2);
        expect(b.moderation).toHaveLength(4);
        expect(b.filters).toHaveLength(3);
    });
    it('says nothing when the AI is at least as protective', () => {
        expect(belowRecommended(strong())).toEqual({});
    });
});

describe('withRecommended', () => {
    it('is the identity with no groups', () => {
        const b = weak();
        expect(withRecommended(b, [])).toBe(b);
    });
    it('raises every weak value to the floor and leaves the input alone', () => {
        const b = weak();
        const out = withRecommended(b, ['safety', 'moderation', 'filters']);
        expect(belowRecommended(out)).toEqual({});
        const o = out.bundle as never as Record<string, Record<string, Record<string, unknown>>>;
        expect(o.safety.level).toBe('balanced');
        expect(o.moderation.join_checks.on_hit).toBe('refuse');
        expect(o.moderation.automod.bypass_action).toBe('delete_timeout');
        expect(out.mergeSafety).toBe('keep_stronger');
        expect(out.rules).toEqual({ set: [{ preset: 'caps_spam', mode: 'on' }, { preset: 'scam_links', mode: 'on' }], off: [], list: { entries: ['x'], mode: 'add' } });
        // the red rows the floor makes untrue go; the others stay, groups kept in step
        expect(out.dangerous).toEqual(['Deletes #old']);
        expect(out.dangerousGroups).toEqual(['channels']);
        // input untouched
        expect((b.bundle as never as Record<string, Record<string, unknown>>).safety.level).toBe('relaxed');
        expect(b.dangerous).toHaveLength(3);
    });
    it('never lowers what the AI set stronger', () => {
        const s = strong();
        const out = withRecommended(s, ['safety', 'moderation']);
        expect((out.bundle as never as Record<string, Record<string, unknown>>).safety.level).toBe('strict');
    });
    it('only touches the groups asked for', () => {
        const out = withRecommended(weak(), ['moderation']);
        const b = belowRecommended(out);
        expect(b.moderation).toBeUndefined();
        expect(b.safety).toHaveLength(2);
        expect(b.filters).toHaveLength(3);
    });
});

describe('assistOf', () => {
    it('accepts known groups in a fixed order', () => {
        expect(assistOf(undefined)).toEqual([]);
        expect(assistOf(['filters', 'safety'])).toEqual(['safety', 'filters']);
    });
    it('rejects anything malformed', () => {
        expect(assistOf('safety')).toBeNull();
        expect(assistOf(['nope'])).toBeNull();
        expect(assistOf([1])).toBeNull();
        expect(assistOf(['safety', 'safety', 'safety', 'safety'])).toBeNull();
    });
});
