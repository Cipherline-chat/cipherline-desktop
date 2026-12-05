// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { landingIdFrom, pickLanding } from './landingChannel';
import { LANDING_NONE, landingBody, landingErrorWords, landingFromSafety, landingOptions } from '../components/server/community/landingChannelModel';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('landingIdFrom (the server answer)', () => {
    it('reads a channel id', () => expect(landingIdFrom({ landing_channel_id: A.toUpperCase() })).toBe(A));
    it.each([[null], [undefined], [{}], [{ landing_channel_id: null }], [{ landing_channel_id: 'general' }], [{ landing_channel_id: 5 }]])('%j reads as none', (raw) => {
        expect(landingIdFrom(raw)).toBeNull();
    });
});

describe('pickLanding (which channel to open)', () => {
    const list = [{ channel_id: B, kind: 'text' }, { channel_id: A, kind: 'text' }, { channel_id: 'v', kind: 'voice' }];
    it('is the landing channel when the member has it as a text channel', () => expect(pickLanding(A, list)?.channel_id).toBe(A));
    it('is null (keep today) when unset', () => expect(pickLanding(null, list)).toBeNull());
    it('is null (keep today) when the channel is not in the member list: deleted or hidden', () => expect(pickLanding('99999999-9999-4999-8999-999999999999', list)).toBeNull());
    it('is null when it is not a text channel', () => expect(pickLanding('v', list)).toBeNull());
    it('is null while the list has not loaded', () => expect(pickLanding(A, undefined)).toBeNull());
});

describe('settings control model', () => {
    const chans = [{ channel_id: A, name: 'general', kind: 'text' }, { channel_id: B, name: 'Lounge', kind: 'voice' }];
    it('offers "not set" first, then text channels only', () => {
        expect(landingOptions(chans, null)).toEqual([{ value: LANDING_NONE, label: expect.stringContaining('Not set') }, { value: A, label: '# general' }]);
    });
    it('keeps a saved channel that no longer exists visible so it can be cleared', () => {
        expect(landingOptions(chans, 'gone').at(-1)).toEqual({ value: 'gone', label: expect.stringContaining('no longer') });
    });
    it('saves "not set" as null and a channel as its id', () => {
        expect(landingBody(LANDING_NONE)).toEqual({ mod: { landing: { channel_id: null } } });
        expect(landingBody(A)).toEqual({ mod: { landing: { channel_id: A } } });
    });
    it('reads the saved value out of the safety view', () => {
        expect(landingFromSafety({ mod: { config: { landing: { channel_id: A } } } })).toBe(A);
        expect(landingFromSafety({ mod: null })).toBeNull();
        expect(landingFromSafety(undefined)).toBeNull();
    });
    it('says why a save failed in plain words', () => {
        expect(landingErrorWords({ response: { status: 403 } })).toMatch(/manage/);
        expect(landingErrorWords({ response: { status: 400 } })).toMatch(/text channel/);
        expect(landingErrorWords(new Error('x'))).toMatch(/Nothing changed/);
    });
});

describe('wiring', () => {
    it('Dashboard arms the landing channel after a join (+ button and invite links share one dialog) and after the join questions Done', () => {
        const dash = src('../components/Dashboard.tsx');
        expect(dash).toContain('useLandingChannel({');
        // Since the UX round (screens 02/31/33) the + button opens the same invite dialog as an invite link; the plain
        // JoinServerModal is gone, so its onJoin is the one join path and it arms the landing.
        expect(dash).not.toContain('<JoinServerModal');
        expect(dash).toContain('setShowJoinServerModal(true)');
        expect(dash).toMatch(/\(deepLinkInviteCode \|\| showJoinServerModal\)[^\n]*\n\s*<InvitePreviewModal/);
        expect(dash).toContain('openLanding(serverId);');
        expect(dash).toMatch(/<OnboardingPrompt [^\n]*onDone=\{openLanding\}/);
    });
    it('OnboardingPrompt reports Done only after the answers saved', () => {
        const f = src('../components/server/community/OnboardingFlow.tsx');
        expect(f.indexOf("await axios.post<SubmitAnswer>")).toBeLessThan(f.indexOf('onDone?.(doneId)'));
    });
    it('the control sits in Welcome & roles and saves through the safety endpoint with ClSelect', () => {
        expect(src('../components/server/community/WelcomeRolesTab.tsx')).toContain('<LandingChannelCard');
        const card = src('../components/server/community/LandingChannelCard.tsx');
        expect(card).toContain('<ClSelect<string>');
        expect(card).toContain('/safety');
    });
});
