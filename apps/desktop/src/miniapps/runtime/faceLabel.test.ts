/** `faces.set` (contract §22): the app's words beside a face arrive sealed and are read as plain text only. */
import { describe, expect, it, vi } from 'vitest';
import { FACE_LABEL_TYPE, labelWords, parseFaces } from './roomFaces';

vi.mock('axios', () => ({ default: {} }));

const row = (author: string) => ({ session_id: 's1', author_user_id: author, client_event_id: 'evt-12345678' });
const answer = (label: unknown) => ({ apps: [{ install_id: 'i1', channel_id: 'c1', count: 1, people: [{ user_id: 'u1', name: 'Ann', avatar_url: null, label }] }], poll_ms: 30_000, cache_ms: 5_000 });

describe('face labels', () => {
    it('keeps a label sealed by the person it sits beside, and nobody else\'s', () => {
        expect(parseFaces(answer(row('u1'))).labels).toEqual([{ installId: 'i1', channelId: 'c1', userId: 'u1', row: row('u1') }]);
        expect(parseFaces(answer(row('u2'))).labels).toEqual([]);
        expect(parseFaces(answer(undefined)).labels).toEqual([]);
    });

    it('reads only a label record, as at most 60 characters of plain text', () => {
        expect(labelWords(FACE_LABEL_TYPE, { text: '  Friday\nparty ‮ ' })).toBe('Friday party');
        expect(labelWords(FACE_LABEL_TYPE, { text: 'x'.repeat(200) })).toHaveLength(60);
        expect(labelWords('party.created', { text: 'no' })).toBe('');
        expect(labelWords(FACE_LABEL_TYPE, {})).toBe('');
    });
});
