// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('./PersonalEmoji', () => ({ PersonalEmojiImage: (p: { name: string }) => <img alt={p.name} data-personal /> }));
vi.mock('./server/EmojiImage', () => ({ EmojiImage: (p: { name: string; serverId: string }) => <img alt={p.name} data-server={p.serverId} /> }));

import { ConversationPreviewText } from './ConversationPreviewText';
import { emojiListCache } from '../utils/emojiListCache';
import { toPlainText, searchExcerpt, messageTextMatches } from '../utils/messagePreviewText';

const E = '11111111-2222-4333-8444-555555555555';
const S = '99999999-2222-4333-8444-555555555555';
const text = `hi <:blob:${E}> there`;
const shown = () => renderToStaticMarkup(<ConversationPreviewText text={text} />);

afterEach(() => emojiListCache.clear());

describe('a server emoji in a preview', () => {
    it('is drawn when this device holds its server’s list', () => {
        emojiListCache.set(S, [{ emoji_id: E, server_id: S, name: 'blob', attachment_id: 'a', key_b64: 'k', nonce_b64: 'n', animated: false, created_by: null, created_at: '' }]);
        expect(shown()).toBe(`hi <img alt="blob" data-server="${S}"/> there`);
    });

    it('reads as its plain name, without colons, when it is not known', () => {
        expect(shown()).toBe('hi blob there');
    });

    it('is its plain name where only words can be shown (OS notification, search excerpt)', () => {
        expect(toPlainText(text)).toBe('hi blob there');
        expect(searchExcerpt(text, 'there')).toEqual({ before: 'hi blob ', match: 'there', after: '' });
        expect(searchExcerpt(text, ':blob:')?.match).toBe(':blob:');
        expect(messageTextMatches(text, 'blob')).toBe(true);
    });
});
