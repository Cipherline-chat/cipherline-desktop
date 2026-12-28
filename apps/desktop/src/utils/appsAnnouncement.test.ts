import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.mock('./secureLocalStore', () => ({
    default: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
}));

import { APPS_ANNOUNCE_KEY, noteAppsAnnounceEligibility, readAppsAnnounce, writeAppsAnnounce } from './appsAnnouncement';

beforeEach(() => store.clear());

describe('apps and bots announcement: who gets it', () => {
    it('a fresh install never does, even after What’s new records a version', () => {
        expect(noteAppsAnnounceEligibility(null)).toBe('done');
        expect(noteAppsAnnounceEligibility('0.2.8')).toBe('done');
    });
    it('someone who updated stays owed until it is shown', () => {
        expect(noteAppsAnnounceEligibility('0.2.7')).toBe('pending');
        expect(noteAppsAnnounceEligibility(null)).toBe('pending');
    });
    it('never comes back once shown', () => {
        noteAppsAnnounceEligibility('0.2.7');
        writeAppsAnnounce('done');
        expect(noteAppsAnnounceEligibility('0.2.9')).toBe('done');
    });
    it('ignores a value it does not know', () => {
        store.set(APPS_ANNOUNCE_KEY, 'junk');
        expect(readAppsAnnounce()).toBeNull();
    });
});
