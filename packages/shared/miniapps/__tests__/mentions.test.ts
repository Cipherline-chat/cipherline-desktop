import { describe, expect, it } from 'vitest';
import {
    MAX_MENTIONS_PER_TEXT, channelToken, memberToken, mentionIdOf, mentionKindOf, mentionTokensIn, mentionsToPlain,
    splitMentions, validateParams, requiredCapability, CAPABILITIES,
} from '../index';

const CH = '3f2b8c1e-5a4d-4e7b-9c10-0123456789ab';
const UID = 'abcdefghijklmnopqrstuvwxyz'.slice(0, 26).replace(/[01-9]/g, 'a');

describe('mention tokens', () => {
    it('round-trips channel and member tokens', () => {
        expect(mentionKindOf(channelToken(CH))).toBe('channel');
        expect(mentionIdOf(channelToken(CH.toUpperCase()))).toBe(CH);
        expect(mentionKindOf(memberToken(UID))).toBe('member');
        expect(mentionIdOf(memberToken(UID))).toBe(UID);
    });
    it('refuses anything that is not exactly a token', () => {
        for (const bad of ['', '<#abc>', `<#${CH}`, `x<#${CH}>`, `<@${UID.toUpperCase()}>`, '<@short>', `<#${CH}><#${CH}>`, '@everyone']) {
            expect(mentionKindOf(bad)).toBeNull();
        }
    });
    it('splits text into runs and tokens, in order', () => {
        const segs = splitMentions(`Meet in ${channelToken(CH)} with ${memberToken(UID)}!`);
        expect(segs.map((s) => ('token' in s ? s.kind : s.text))).toEqual(['Meet in ', 'channel', ' with ', 'member', '!']);
        expect(mentionTokensIn(`${channelToken(CH)} ${channelToken(CH)}`)).toEqual([channelToken(CH)]);
        expect(mentionsToPlain(`at ${channelToken(CH)}`, () => '#raid')).toBe('at #raid');
    });
    it('stops turning tokens into mentions after the cap', () => {
        const text = Array.from({ length: MAX_MENTIONS_PER_TEXT + 5 }, () => channelToken(CH)).join(' ');
        expect(mentionTokensIn(text)).toHaveLength(1);
        expect(splitMentions(text).filter((s) => 'token' in s)).toHaveLength(MAX_MENTIONS_PER_TEXT);
    });
    it('is linear on hostile text', () => {
        const t0 = Date.now();
        splitMentions('<#'.repeat(50_000) + '<@'.repeat(50_000));
        expect(Date.now() - t0).toBeLessThan(500);
    });
});

describe('mentions bridge methods', () => {
    it('all three need the mentions capability, which is a known capability', () => {
        expect(CAPABILITIES).toContain('mentions');
        for (const m of ['mentions.resolve', 'mentions.pick', 'mentions.open']) expect(requiredCapability(m)).toBe('mentions');
    });
    it('validates params strictly', () => {
        expect(validateParams('mentions.resolve', { tokens: [channelToken(CH)] })).toEqual([]);
        expect(validateParams('mentions.resolve', { tokens: [] }).length).toBeGreaterThan(0);
        expect(validateParams('mentions.resolve', { tokens: ['<#nope>'] }).length).toBeGreaterThan(0);
        expect(validateParams('mentions.resolve', { tokens: Array.from({ length: 51 }, () => channelToken(CH)) }).length).toBeGreaterThan(0);
        expect(validateParams('mentions.pick', { kinds: ['channel', 'member'] })).toEqual([]);
        expect(validateParams('mentions.pick', { kinds: ['role'] }).length).toBeGreaterThan(0);
        expect(validateParams('mentions.pick', { kinds: [] }).length).toBeGreaterThan(0);
        expect(validateParams('mentions.open', { token: memberToken(UID) })).toEqual([]);
        expect(validateParams('mentions.open', { token: 'general' }).length).toBeGreaterThan(0);
        expect(validateParams('mentions.open', { token: memberToken(UID), extra: 1 }).length).toBeGreaterThan(0);
    });
});
