import { describe, it, expect } from 'vitest';
import { channelMentions, pickWelcomeCard, startChannels, START_MAX, type GuideChannel } from './serverGuideModel';
import type { InfoCardRef } from '../../../utils/infoCards';

const ch = (channel_id: string, name: string, kind = 'text', position?: number): GuideChannel => ({ channel_id, name, kind, position });
const CHANNELS: GuideChannel[] = [
    ch('c-welcome', 'welcome', 'text', 0), ch('c-rules', 'rules', 'text', 1), ch('c-intro', 'introductions', 'text', 2),
    ch('c-general', 'general', 'text', 3), ch('c-voice', 'hangout', 'voice', 4),
];
const ref = (channel_id: string, message_id = `m-${channel_id}`): InfoCardRef => ({ channel_id, message_id, position: 'top' });
const card = (title: string, body = '') => ({ card: { title, body }, fallback_text: title });

describe('pickWelcomeCard', () => {
    it('no pinned cards: none', () => expect(pickWelcomeCard([], 'c-welcome', CHANNELS)).toBeNull());
    it('the card pinned in the system channel wins (any case)', () => {
        expect(pickWelcomeCard([ref('c-general'), ref('C-WELCOME')], 'c-welcome', CHANNELS)?.channel_id).toBe('C-WELCOME');
    });
    it('else the first by channel order', () => {
        expect(pickWelcomeCard([ref('c-general'), ref('c-rules')], 'c-none', CHANNELS)?.channel_id).toBe('c-rules');
        expect(pickWelcomeCard([ref('c-general'), ref('c-rules')], null, CHANNELS)?.channel_id).toBe('c-rules');
    });
    it('a card in a channel this member cannot see sorts last, but is still a card', () => {
        expect(pickWelcomeCard([ref('c-hidden'), ref('c-general')], null, CHANNELS)?.channel_id).toBe('c-general');
        expect(pickWelcomeCard([ref('c-hidden')], null, CHANNELS)?.channel_id).toBe('c-hidden');
    });
});

describe('channelMentions', () => {
    it('names in order, lower-cased, without repeats', () => {
        expect(channelMentions('Read #Rules, then say hi in #introductions. Again: #rules!')).toEqual(['rules', 'introductions']);
    });
    it('dashes and underscores belong to the name; a trailing one does not', () => {
        expect(channelMentions('#pick-your-roles and #off_topic- here')).toEqual(['pick-your-roles', 'off_topic']);
    });
    it('not a mention: a word#hash, an HTML entity, a bare #', () => {
        expect(channelMentions('C#sharp &#39; # alone a#b')).toEqual([]);
    });
    it('a mention at the start of a line counts', () => expect(channelMentions('#general\n#rules')).toEqual(['general', 'rules']));
});

describe('startChannels', () => {
    it('the channels the welcome card names, matched to real text channels, in the card\'s order', () => {
        const got = startChannels(card('Welcome!', 'Read #rules, then say hi in #introductions.'), CHANNELS, 'c-welcome');
        expect(got.map(c => c.channel_id)).toEqual(['c-rules', 'c-intro']);
    });
    it('a named channel that does not exist (or is not text) is left out, never invented', () => {
        const got = startChannels(card('Hi', 'Join #hangout or #nowhere, chat in #general'), CHANNELS, 'c-welcome');
        expect(got.map(c => c.name)).toEqual(['general']);
    });
    it('the title counts as well as the body', () => {
        expect(startChannels(card('Start in #general'), CHANNELS, null).map(c => c.name)).toEqual(['general']);
    });
    it('no names in the card: the system channel stands in', () => {
        expect(startChannels(card('Welcome', 'Be nice.'), CHANNELS, 'c-welcome').map(c => c.name)).toEqual(['welcome']);
    });
    it('no card at all (null, or a card that fails the check): the system channel, else nothing', () => {
        expect(startChannels(null, CHANNELS, 'c-general').map(c => c.name)).toEqual(['general']);
        expect(startChannels({ card: [] }, CHANNELS, null)).toEqual([]);
        expect(startChannels(null, CHANNELS, 'c-voice')).toEqual([]);
    });
    it(`at most ${START_MAX}`, () => {
        const many = Array.from({ length: 9 }, (_, i) => ch(`x${i}`, `room${i}`));
        const text = many.map(c => `#${c.name}`).join(' ');
        expect(startChannels(card('All', text), many, null)).toHaveLength(START_MAX);
    });
});
