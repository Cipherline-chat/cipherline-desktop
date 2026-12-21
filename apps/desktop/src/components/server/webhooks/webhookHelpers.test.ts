// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
});

vi.mock('../../../hooks/useAttachments', () => ({ useAttachments: () => ({}) }));
vi.mock('../../../hooks/useServerEmojiUrl', () => ({ useServerEmojiUrl: () => null }));
vi.mock('../../explicit/useIdentityImageGate', () => ({ useIdentityImageGate: () => async () => true }));

import { webhookAvatarFileError, webhookErrorText, webhookNameError } from './webhookText';
import { AppsApiError } from '../../../utils/apps/appsApi';

describe('webhookNameError', () => {
    it('accepts an ordinary name', () => expect(webhookNameError('Build bot')).toBeNull());
    it('needs a name after control characters are stripped', () => {
        expect(webhookNameError('   ')).not.toBeNull();
        expect(webhookNameError('​\u0007')).not.toBeNull();
    });
    it('caps at 80 characters', () => {
        expect(webhookNameError('a'.repeat(80))).toBeNull();
        expect(webhookNameError('a'.repeat(81))).not.toBeNull();
    });
    it('refuses reserved names, also with spacing tricks', () => {
        for (const n of ['Cipherline', 'cipher line', 'clyde', 'everyone', 'here', 'system', 'C.i.p.h.e.r.l.i.n.e bot']) {
            expect(webhookNameError(n)).not.toBeNull();
        }
        expect(webhookNameError('here and there')).toBeNull();
    });
});

describe('webhookAvatarFileError', () => {
    it('accepts the four picture types up to 5 MB', () => {
        for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) expect(webhookAvatarFileError({ type, size: 1000 })).toBeNull();
        expect(webhookAvatarFileError({ type: 'image/png', size: 5 * 1024 * 1024 })).toBeNull();
    });
    it('refuses other types, empty files and files over 5 MB', () => {
        expect(webhookAvatarFileError({ type: 'image/svg+xml', size: 10 })).not.toBeNull();
        expect(webhookAvatarFileError({ type: 'image/png', size: 0 })).not.toBeNull();
        expect(webhookAvatarFileError({ type: 'image/png', size: 5 * 1024 * 1024 + 1 })).not.toBeNull();
    });
});

describe('webhookErrorText', () => {
    it('explains the server refusals in plain words', () => {
        expect(webhookErrorText(new AppsApiError('PLAIN_SCAN_UNAVAILABLE', 503))).toMatch(/Sealed/);
        expect(webhookErrorText(new AppsApiError('AGE_ADULT_REQUIRED', 403))).toMatch(/adults/);
        expect(webhookErrorText(new AppsApiError('WEBHOOK_LIMIT', 400))).toMatch(/15/);
    });
    it('falls back to a calm sentence', () => {
        expect(webhookErrorText(new Error('boom'))).toMatch(/Try again/);
    });
});
