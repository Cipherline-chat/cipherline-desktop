import { describe, expect, it } from 'vitest';
import { isDeleteTargetAlreadyGone } from './deleteAlreadyGone';

const http = (status: number, message?: unknown) => ({ response: { status, data: { message } } });

describe('isDeleteTargetAlreadyGone', () => {
    const del = { type: 'delete' };
    it('a 404 on a delete (target not found) means already gone', () => {
        expect(isDeleteTargetAlreadyGone(http(404, 'Target message not found in this channel'), del)).toBe(true);
        expect(isDeleteTargetAlreadyGone(http(404), del)).toBe(true);
    });
    it('"Channel not found" is a different 404 and keeps today\'s behaviour', () => {
        expect(isDeleteTargetAlreadyGone(http(404, 'Channel not found'), del)).toBe(false);
    });
    it('only a delete: edits and reactions on a missing row are not treated as deleted', () => {
        expect(isDeleteTargetAlreadyGone(http(404, 'Target message not found in this channel'), { type: 'edit' })).toBe(false);
        expect(isDeleteTargetAlreadyGone(http(404, 'x'), { type: 'reaction' })).toBe(false);
        expect(isDeleteTargetAlreadyGone(http(404, 'x'), null)).toBe(false);
    });
    it('other statuses and non-HTTP errors are not', () => {
        for (const s of [400, 401, 403, 409, 429, 500]) expect(isDeleteTargetAlreadyGone(http(s), del)).toBe(false);
        expect(isDeleteTargetAlreadyGone(new Error('Network Error'), del)).toBe(false);
        expect(isDeleteTargetAlreadyGone(undefined, del)).toBe(false);
    });
});
