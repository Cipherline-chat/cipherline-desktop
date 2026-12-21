import { describe, it, expect } from 'vitest';
import {
    homeFirstPaintAvatarIds, isOfficialServer, minutesLive, onboardingView, rankForSpotlight, spotlightSplit,
} from './homeSpotlight';

const call = (key: string, participantIds: string[], startedAt: number | null = null) => ({ key, name: key, participantIds, startedAt });

describe('Spotlight call ranking', () => {
    it('no call: no hero', () => {
        expect(spotlightSplit([])).toEqual({ hero: null, rest: [] });
    });
    it('your own call is the hero even when another has more friends', () => {
        const friends = new Set(['f1', 'f2']);
        const r = rankForSpotlight([call('a', ['f1', 'f2', 'x']), call('mine', ['me'])], { mineKey: 'mine', friendIds: friends });
        expect(r.hero?.key).toBe('mine');
        expect(r.rest.map(c => c.key)).toEqual(['a']);
    });
    it('otherwise the call with the most friends, then the biggest', () => {
        const friends = new Set(['f1', 'f2']);
        const r = rankForSpotlight([
            call('big', ['a', 'b', 'c', 'd', 'e', 'f']),
            call('friendly', ['f1', 'f2']),
            call('one-friend', ['f1', 'z']),
        ], { mineKey: null, friendIds: friends });
        expect([r.hero?.key, ...r.rest.map(c => c.key)]).toEqual(['friendly', 'one-friend', 'big']);
    });
    it('minutes live: unknown start stays unknown, never negative', () => {
        expect(minutesLive(null, 1_000_000)).toBeNull();
        expect(minutesLive(1_000_000 - 125_000, 1_000_000)).toBe(2);
        expect(minutesLive(2_000_000, 1_000_000)).toBe(0);
    });
});

describe('onboarding view (owner 2026-12-12)', () => {
    const me = 'u-me';
    const official = { name: 'Cipherline Official', owner_user_id: 'u-staff' };
    const mine = { name: 'My Crew', owner_user_id: me };
    const joined = { name: 'Neon Guild', owner_user_id: 'u-other' };
    const base = { userId: me, hidden: false, loaded: true };

    it('brand-new account: checklist and directory', () => {
        expect(onboardingView({ ...base, friendsCount: 0, servers: [] })).toMatchObject({ checklist: true, directory: true });
    });
    it('only the official server still shows the directory', () => {
        expect(onboardingView({ ...base, friendsCount: 3, servers: [official] })).toMatchObject({ checklist: true, directory: true, hasRealServer: false });
    });
    it('a joined server ends the directory; a friend and a server end the checklist', () => {
        expect(onboardingView({ ...base, friendsCount: 0, servers: [official, joined] })).toMatchObject({ checklist: true, directory: false });
        expect(onboardingView({ ...base, friendsCount: 1, servers: [joined] })).toMatchObject({ checklist: false, directory: false, hasOwnServer: false });
        expect(onboardingView({ ...base, friendsCount: 1, servers: [mine] })).toMatchObject({ checklist: false, hasOwnServer: true });
    });
    it('Hide hides the checklist, never the directory', () => {
        expect(onboardingView({ ...base, hidden: true, friendsCount: 0, servers: [] })).toMatchObject({ checklist: false, directory: true });
    });
    it('says nothing before the lists are known (no "Welcome" flash at an old account)', () => {
        expect(onboardingView({ ...base, loaded: false, friendsCount: 0, servers: [] })).toMatchObject({ checklist: false, directory: false });
    });
    it('the official server is never "official" to its own owner', () => {
        expect(isOfficialServer({ name: 'Cipherline Official', owner_user_id: me }, me)).toBe(false);
        expect(isOfficialServer({ name: '  cipherline official ', owner_user_id: 'x' }, me)).toBe(true);
        expect(isOfficialServer({ name: 'Cipherline Fans', owner_user_id: 'x' }, me)).toBe(false);
    });
});

describe('first-paint avatars', () => {
    it('conversations first (own picture, else the friend\'s), then friends, deduped and capped', () => {
        const ids = homeFirstPaintAvatarIds({
            conversations: [{ avatar_url: 'a1' }, { other_user_id: 'f1' }, { avatar_url: 'a1' }, { other_user_id: 'nobody' }],
            friends: [{ user_id: 'f1', avatar_url: 'p1' }, { user_id: 'f2', avatar_url: 'p2' }, { user_id: 'f3', avatar_url: null }],
            max: 3,
        });
        expect(ids).toEqual(['a1', 'p1', 'p2']);
    });
});

describe('homeFirstPaintAvatarIds server icons', () => {
    it('puts the rail icons first and de-duplicates', () => {
        const ids = homeFirstPaintAvatarIds({
            conversations: [{ avatar_url: 'c1' }],
            friends: [{ user_id: 'u', avatar_url: 'f1' }],
            serverIcons: ['s1', 's2', 's1'],
        });
        expect(ids).toEqual(['s1', 's2', 'c1', 'f1']);
    });
});
