import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
// The auth context and the dialog kit reach for a window when loaded; none of that is under test here.
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { age_status: 'unknown' } }) }));
vi.mock('../../components/cl', () => ({ ClButton: () => null, ClModal: () => null }));
vi.mock('../api', () => ({ miniappsApi: {}, MiniappsApiError: class extends Error {} }));
vi.mock('../runtime/installData', () => ({ loadInstall: vi.fn() }));
vi.mock('../ui/appErrText', () => ({ errText: () => '' }));

import { identityBlock, identityTestHost } from '../abilities/identity/why';
import { identityFix, identityReason, IdentityStripView } from '../ui/IdentityNotice';

const manifest = { kind: 'connected' as const, capabilities: ['identity'], domains: ['api.aux.example'] };
const trust = { tier: 'unreviewed' as const, viewer_adult: true, approved_domains: ['api.aux.example'] };
const me = { capabilities: ['identity'], abilities_off: [] as string[], abilities_blocked: [] as string[], trust };
const minor = { ...me, abilities_blocked: ['identity', 'account'], trust: { ...trust, viewer_adult: false } };

describe('why this member gets no identity pass (§35)', () => {
    it('says nothing for an app that never asks for one', () => {
        expect(identityBlock(me, { ...manifest, capabilities: [] }, 'adult')).toBeNull();
        expect(identityBlock(me, { ...manifest, kind: 'on_device' }, 'adult')).toBeNull();
    });
    it('works for an adult in an unreviewed app: that is how a developer tests their own app', () => {
        expect(identityBlock(me, manifest, 'adult')).toBe('ok');
    });
    it('an adult who is still blocked means Cipherline has not switched passes on', () => {
        // The owner's case, 2026-12-27: no signing key on the server, so `identity` is blocked for everybody.
        expect(identityBlock({ ...me, abilities_blocked: ['identity'] }, manifest, 'adult')).toBe('switched_off');
        expect(identityBlock({ ...me, abilities_off: ['identity'] }, manifest, 'adult')).toBe('switched_off');
        expect(identityBlock({ ...me, abilities_off: undefined }, manifest, 'adult')).toBe('switched_off');
    });
    it('never asks for a birth date when the server says passes are not set up at all', () => {
        expect(identityBlock({ ...minor, abilities_unconfigured: ['identity'] }, manifest, 'unknown')).toBe('switched_off');
    });
    it('tells an account with no birth date apart from one under 18', () => {
        expect(identityBlock(minor, manifest, 'unknown')).toBe('age_unknown');
        expect(identityBlock(minor, manifest, undefined)).toBe('age_unknown');
        expect(identityBlock(minor, manifest, 'minor')).toBe('age_minor');
    });
    it('an age given after the app opened needs the app read again', () => {
        expect(identityBlock(minor, manifest, 'adult')).toBe('stale');
    });
    it('a reviewed app has no age rule', () => {
        expect(identityBlock({ ...me, trust: { ...trust, tier: 'reviewed', viewer_adult: false } }, manifest, 'unknown')).toBe('ok');
    });
    it('names what the server admin has not allowed', () => {
        expect(identityBlock({ ...me, capabilities: [] }, manifest, 'adult')).toBe('not_granted');
        expect(identityBlock({ ...me, trust: { ...trust, approved_domains: [] } }, manifest, 'adult')).toBe('no_site');
    });
    it('picks an approved website for a test pass, including under a wildcard', () => {
        expect(identityTestHost(me, manifest)).toBe('api.aux.example');
        expect(identityTestHost({ ...me, trust: { ...trust, approved_domains: ['*.aux.example'] } }, { ...manifest, domains: ['*.aux.example'] })).toBe('www.aux.example');
        expect(identityTestHost({ ...me, trust: { ...trust, approved_domains: [] } }, manifest)).toBeNull();
    });
});

describe('what the member is told', () => {
    const opts = { canManage: false, addBirthDate: vi.fn(), again: vi.fn() };
    it('no birth date: says so and offers to add one', () => {
        expect(identityReason('age_unknown', 'Aux')).toContain('Aux can\'t confirm who you are because your account has no birth date');
        identityFix('age_unknown', opts)!.run();
        expect(opts.addBirthDate).toHaveBeenCalled();
    });
    it('offers nothing to press to a member under 18, and settings only to a manager', () => {
        expect(identityFix('age_minor', opts)).toBeNull();
        expect(identityFix('not_granted', { ...opts, openSettings: vi.fn() })).toBeNull();
        expect(identityFix('not_granted', { ...opts, canManage: true, openSettings: vi.fn() })).not.toBeNull();
    });
    it('the strip over the app is the same whatever the reason (the app can measure its own window)', () => {
        const html = renderToStaticMarkup(createElement(IdentityStripView, { app: 'Aux', onWhy: () => {}, onDismiss: () => {} }));
        expect(html).toContain('Aux can&#x27;t confirm who you are here.');
        expect(html.replace(/<[^>]*>/g, ' ')).not.toMatch(/birth|18|switched/);
    });
});
