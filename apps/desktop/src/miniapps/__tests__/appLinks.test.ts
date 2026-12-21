// App links in chat (contract §9.5): drawn as a chip, never fetched, and not mistaken for an install link.
import { describe, expect, it } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import { embedKindOf } from '../../utils/formatting/embedKind';
import { embedUrlsOf } from '../../utils/formatting/plainText';
import { previewableUrls } from '../../utils/linkEmbeds/prepare';
import { parseAppLinkToken } from '../ui/unreviewedRules';

const id = '3f1c2b9e-1111-4222-8333-444455556666';
const link = Miniapps.buildAppLink(id, 'Sign-up for Saturday', { form: 'f12' });

describe('app links in a message', () => {
    it('are found whole (fragment included) and are their own kind', () => {
        const urls = embedUrlsOf(`Fill this in please ${link} thanks`);
        expect(urls).toEqual([link]);
        expect(embedKindOf(urls[0])).toBe('applink');
    });
    it('are never fetched for a preview by the sender', () => {
        expect(previewableUrls(`look ${link}`)).toEqual([]);
    });
    it('a broken app link is just a link', () => {
        expect(embedKindOf(`https://cipherline.chat/app/${id}#o=AA`)).not.toBe('applink');
    });
    it('is not read as an install link token', () => {
        expect(parseAppLinkToken(link)).toBeNull();
        expect(parseAppLinkToken(`https://cipherline.chat/app/${'a'.repeat(30)}`)).toBe('a'.repeat(30));
    });
});
