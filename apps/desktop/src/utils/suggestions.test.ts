// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { buildSuggestion, classifySuggestionError, currentPlatform, normalizeTitle, SUGGESTION_FAILURE_COPY } from './suggestions';
import { APP_VERSION } from '../constants';

describe('suggestions', () => {
    it('builds exactly the typed fields plus version and platform', () => {
        const body = buildSuggestion({ category: 'feature', title: '  Dark \n mode  ', details: '  more  ', contactOk: true });
        expect(body).toEqual({ category: 'feature', title: 'Dark mode', details: 'more', contact_ok: true, app_version: APP_VERSION, platform: currentPlatform() });
        expect(Object.keys(body).sort()).toEqual(['app_version', 'category', 'contact_ok', 'details', 'platform', 'title']);
    });

    it('leaves details out when empty and contact defaults are explicit', () => {
        const body = buildSuggestion({ category: 'other', title: 'abc', details: '   ', contactOk: false });
        expect('details' in body).toBe(false);
        expect(body.contact_ok).toBe(false);
    });

    it('maps the bridge platform to the wire name, and web outside Electron', () => {
        expect(currentPlatform()).toBe('web');
        const w = window as unknown as { electronAPI?: { platform: string } };
        for (const [bridge, wire] of [['windows', 'win32'], ['mac', 'darwin'], ['linux', 'linux']] as const) {
            w.electronAPI = { platform: bridge };
            expect(currentPlatform()).toBe(wire);
        }
        delete w.electronAPI;
    });

    it('normalizes a title to one trimmed line', () => {
        expect(normalizeTitle(' a\t b\n')).toBe('a b');
    });

    it.each([
        [429, 'rate_limited'], [401, 'unauthorized'], [403, 'unauthorized'], [503, 'unavailable'],
        [400, 'rejected'], [500, 'server'], [undefined, 'offline'],
    ] as const)('maps HTTP %s to %s', (status, reason) => {
        const err = status === undefined ? { code: 'ERR_NETWORK' } : { response: { status } };
        expect(classifySuggestionError(err)).toEqual({ reason, message: SUGGESTION_FAILURE_COPY[reason] });
    });
});
