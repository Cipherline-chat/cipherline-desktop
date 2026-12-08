import { describe, it, expect } from 'vitest';
import { guideIsOn, guideInMenu, channelMentions, pickWelcomeCard, startChannels, START_MAX, type GuideChannel } from './serverGuideModel';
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

// ── Edit guide (owner 2026-12-06) ───────────────────────────────────────────────────────────────────
import { guideCardAttachmentIds, guideCardContent, guideEditFrom, guideEditProblems, guideEditUnchanged, guideStartIds } from './serverGuideModel';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const UCH: GuideChannel[] = [ch(U1, 'welcome', 'text', 0), ch(U2, 'rules', 'text', 1), ch(U3, 'lobby', 'voice', 2)];

describe('guideStartIds', () => {
    it('no guide key: null (fall back to #names)', () => {
        expect(guideStartIds(card('Hi'))).toBeNull();
        expect(guideStartIds({ ...card('Hi'), guide: [] })).toBeNull();
        expect(guideStartIds({ ...card('Hi'), guide: { start: 'x' } })).toBeNull();
        expect(guideStartIds(null)).toBeNull();
    });
    it('keeps ids only, no repeats, at most START_MAX', () => {
        const many = Array.from({ length: 9 }, (_, i) => `0000000${i}-0000-4000-8000-000000000000`);
        expect(guideStartIds({ guide: { start: [U1, 'nope', 7, U1.toUpperCase(), U2] } })).toEqual([U1, U2]);
        expect(guideStartIds({ guide: { start: many } })).toHaveLength(START_MAX);
    });
    it('an empty list is a real choice', () => expect(guideStartIds({ guide: { start: [] } })).toEqual([]));
});

describe('startChannels with a picked list', () => {
    it('the picked order wins over #names; unknown and non-text channels are dropped', () => {
        const c = { card: { title: 'Hi', body: 'see #welcome' }, fallback_text: 'Hi', guide: { start: [U2, U3, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', U1] } };
        expect(startChannels(c, UCH, U1).map(x => x.name)).toEqual(['rules', 'welcome']);
    });
    it('an empty picked list shows nothing (no system-channel stand-in)', () => {
        expect(startChannels({ ...card('Hi'), guide: { start: [] } }, UCH, U1)).toEqual([]);
    });
});

describe('guideEditFrom', () => {
    it('starts from the card and the list shown now', () => {
        expect(guideEditFrom(card('Hello', 'Body'), [UCH[1]], { name: 'S' })).toEqual({ title: 'Hello', body: 'Body', start: [U2] });
    });
    it('no card: a starter from the server name and description', () => {
        expect(guideEditFrom(null, [], { name: 'Game night', description: ' Fun ' })).toEqual({ title: 'Welcome to Game night', body: 'Fun', start: [] });
    });
});

describe('guideEditProblems / guideEditUnchanged', () => {
    it('needs a title and a channel', () => {
        expect(guideEditProblems({ title: ' ', body: '', start: [] }, true)).toEqual(['Give the welcome a title.']);
        expect(guideEditProblems({ title: 'Hi', body: '', start: [] }, false)).toHaveLength(1);
        expect(guideEditProblems({ title: 'Hi', body: 'x'.repeat(2001), start: [] }, true)).toHaveLength(1);
        expect(guideEditProblems({ title: 'Hi', body: '', start: [U1] }, true)).toEqual([]);
    });
    it('order matters; title whitespace does not', () => {
        expect(guideEditUnchanged({ title: 'Hi ', body: 'b', start: [U1, U2] }, { title: 'Hi', body: 'b', start: [U1, U2] })).toBe(true);
        expect(guideEditUnchanged({ title: 'Hi', body: 'b', start: [U2, U1] }, { title: 'Hi', body: 'b', start: [U1, U2] })).toBe(false);
    });
});

describe('guideCardContent', () => {
    const image = { mime: 'image/png', width: 10, height: 10, attachment_id: U3, file_key_b64: btoa('k'.repeat(32)), file_nonce_b64: btoa('n'.repeat(12)), byte_size: 100 };
    const prev = { type: 'card', card: { title: 'Old', body: 'old', color: '#ff0000', buttons: [{ kind: 'role_menu', label: 'Pick', menu_id: U1 }], image }, fallback_text: 'Old' };
    it('changes only the words and the list; keeps colour, buttons and picture', () => {
        const c = guideCardContent(prev, { title: ' New ', body: 'new body', start: [U2, 'junk'] }, 'cid');
        expect(c.card).toMatchObject({ title: 'New', body: 'new body', color: '#ff0000', buttons: prev.card.buttons });
        expect(c.guide).toEqual({ start: [U2] });
        expect(c.type).toBe('card');
        expect(c.fallback_text.startsWith('New\nnew body')).toBe(true);
        expect(guideCardAttachmentIds(c)).toEqual([U3]);
    });
    it('no previous card: a plain card', () => {
        const c = guideCardContent(null, { title: 'Hi', body: '', start: [] }, 'cid');
        expect(c.card).toEqual({ title: 'Hi', body: '' });
        expect(guideCardAttachmentIds(c)).toEqual([]);
    });
    it('refuses an invalid card instead of posting it', () => {
        expect(() => guideCardContent(null, { title: '', body: '', start: [] }, 'cid')).toThrow();
    });
    it('round-trips: the saved content shows the picked list', () => {
        const c = guideCardContent(prev, { title: 'New', body: '', start: [U2, U1] }, 'cid');
        expect(startChannels(c, UCH, U1).map(x => x.channel_id)).toEqual([U2, U1]);
    });
});

describe('guide on/off (owner 2026-12-06)', () => {
    it('only an explicit false is off; an older API (absent / null) means on', () => {
        expect(guideIsOn({})).toBe(true);
        expect(guideIsOn({ guide_enabled: null })).toBe(true);
        expect(guideIsOn({ guide_enabled: true })).toBe(true);
        expect(guideIsOn({ guide_enabled: false })).toBe(false);
    });
    it('the menu offers it to everyone while on, and only to people who can edit it while off', () => {
        expect(guideInMenu({ guide_enabled: false }, false)).toBe(false);
        expect(guideInMenu({ guide_enabled: false }, true)).toBe(true);
        expect(guideInMenu({}, false)).toBe(true);
    });
});
