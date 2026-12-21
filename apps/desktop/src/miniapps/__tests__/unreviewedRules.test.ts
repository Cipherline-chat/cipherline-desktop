import { describe, expect, it } from 'vitest';
import { domainsDigest, firstOpenConsent, hostTrustArgs, isTrustBlock, parseAppLinkToken } from '../ui/unreviewedRules';
import type { InstallTrust } from '../api';

const TOKEN = 'abcDEF123_-abcDEF123_-xy';
const base: InstallTrust = {
    tier: 'unreviewed', developer_name: 'pixelsmith', developer_key: 'A'.repeat(43) + '=', key_fingerprint: '7F3A 91D0 … C21E',
    kind: 'on_device', approved_domains: [], minors_can_open: true,
};

describe('parseAppLinkToken', () => {
    it('takes a bare token or the last segment of an app link', () => {
        expect(parseAppLinkToken(`  ${TOKEN} `)).toBe(TOKEN);
        expect(parseAppLinkToken(`https://cipherline.chat/app/${TOKEN}`)).toBe(TOKEN);
        expect(parseAppLinkToken(`https://cipherline.chat/app/${TOKEN}/?ref=x#y`)).toBe(TOKEN);
        expect(parseAppLinkToken(`cipherline://app/${TOKEN}`)).toBe(TOKEN);
    });
    it('refuses anything else', () => {
        for (const bad of ['', 'short', `javascript:${TOKEN}`, `ftp://x/${TOKEN}`, `https://x/${TOKEN}!`, 'https://cipherline.chat/app/', `${TOKEN} extra`]) {
            expect(parseAppLinkToken(bad)).toBeNull();
        }
    });
});

describe('first-open warning', () => {
    it('never asks for Cipherline or reviewed apps', () => {
        expect(firstOpenConsent(null, 'r1')).toBeNull();
        expect(firstOpenConsent({ ...base, tier: 'reviewed' }, 'r1')).toBeNull();
        expect(firstOpenConsent({ ...base, tier: 'cipherline' }, 'r1')).toBeNull();
    });
    it('adults once per app; under 18 (or unknown age) on every new version', () => {
        const adult = { ...base, viewer_adult: true };
        expect(firstOpenConsent(adult, 'r1')).toBe(firstOpenConsent(adult, 'r2'));
        expect(firstOpenConsent(base, 'r1')).not.toBe(firstOpenConsent(base, 'r2'));
        expect(firstOpenConsent({ ...base, viewer_adult: false }, 'r1')).toBe(firstOpenConsent(base, 'r1'));
    });
    it('a new website asks everyone again; order does not matter', () => {
        const a = { ...base, kind: 'connected' as const, viewer_adult: true, approved_domains: ['a.example.org'] };
        const b = { ...a, approved_domains: ['a.example.org', 'b.example.org'] };
        expect(firstOpenConsent(a, 'r1')).not.toBe(firstOpenConsent(b, 'r1'));
        expect(domainsDigest(['x.org', 'y.org'])).toBe(domainsDigest(['y.org', 'x.org']));
        expect((firstOpenConsent(b, 'r1') ?? '').length + 37).toBeLessThan(200); // the consent store caps keys at 200
    });
});

describe('host arguments and block codes', () => {
    it('always names the install, pins the developer key per install and passes approved websites for connected apps', () => {
        expect(hostTrustArgs('i1', null)).toEqual({ install_id: 'i1' });
        expect(hostTrustArgs('i1', { ...base, tier: 'cipherline', developer_key: null })).toEqual({ install_id: 'i1' });
        expect(hostTrustArgs('i1', base)).toEqual({ developer_key: base.developer_key, install_id: 'i1' });
        expect(hostTrustArgs('i1', { ...base, kind: 'connected', approved_domains: ['a.example.org'] }))
            .toEqual({ developer_key: base.developer_key, install_id: 'i1', approved_domains: ['a.example.org'] });
        expect(hostTrustArgs('i1', { ...base, tier: 'reviewed', developer_key: null, kind: 'connected', approved_domains: ['a.example.org'] }))
            .toEqual({ install_id: 'i1', approved_domains: ['a.example.org'] });
    });
    it('knows which refusals mean "ask a server admin"', () => {
        expect(isTrustBlock('MINIAPP_ADULTS_ONLY')).toBe(true);
        expect(isTrustBlock('MINIAPP_UNREVIEWED_OFF')).toBe(true);
        expect(isTrustBlock('MINIAPP_KEY_CHANGED')).toBe(true);
        expect(isTrustBlock('OFFLINE')).toBe(false);
        expect(isTrustBlock(null)).toBe(false);
    });
});

describe('newDomainsOf', () => {
    it('lists only websites the install has not approved', async () => {
        const { newDomainsOf } = await import('../ui/unreviewedRules');
        expect(newDomainsOf(['a.example.org'], { kind: 'connected', domains: ['a.example.org', 'b.example.org'] })).toEqual(['b.example.org']);
        expect(newDomainsOf([], { kind: 'on_device' })).toEqual([]);
        expect(newDomainsOf([], { kind: 'connected', domains: 'x' })).toEqual([]);
    });
});
