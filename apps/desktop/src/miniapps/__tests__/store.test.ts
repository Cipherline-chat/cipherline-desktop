import { beforeEach, describe, expect, it } from 'vitest';
import { miniappsStore } from '../store';

const view = (n: number, layout: 'center' | 'split' | 'right_panel' = 'center') => ({
    installId: `i${n}`, channelId: `c${n}`, serverId: 's', appId: 'cl.boardnight', releaseId: 'r', sessionId: `i${n}`, layout,
});

describe('miniapps store', () => {
    beforeEach(() => miniappsStore.reset());

    it('keeps at most 4 live frames and says so (contract §4.4)', () => {
        for (let i = 0; i < 4; i++) expect(miniappsStore.open(view(i))).toBe('ok');
        expect(miniappsStore.open(view(9))).toBe('too_many');
        miniappsStore.stop('i0', 'memory');
        expect(miniappsStore.open(view(9))).toBe('ok');
    });

    it('an update moves an open app where it stands, starts a crashed one again, and never revives a switched-off one', () => {
        miniappsStore.open({ ...view(1), sessionId: 'room' });
        miniappsStore.stop('i1', 'failed');
        miniappsStore.moveToRelease('i1', 'r2');
        expect(miniappsStore.get().views.i1).toMatchObject({ releaseId: 'r2', sessionId: 'room', stopped: null });
        miniappsStore.disableApp('cl.boardnight');
        miniappsStore.moveToRelease('i1', 'r3');
        expect(miniappsStore.get().views.i1.stopped).toBe('disabled');
        miniappsStore.moveToRelease('gone', 'r3');
        expect(miniappsStore.get().views.gone).toBeUndefined();
    });

    it('one app holds the right-hand panel at a time', () => {
        miniappsStore.open(view(1, 'right_panel'));
        expect(miniappsStore.get().rightPanel).toBe('i1');
        miniappsStore.open(view(2, 'right_panel'));
        expect(miniappsStore.get().rightPanel).toBe('i2');
    });

    it('a card for a closed app waits; for an open app it switches the session and hands over the payload once', () => {
        miniappsStore.requestOpen('i1', 'sess', '{"x":1}');
        expect(miniappsStore.takeQueuedOpen('i1')).toEqual({ sessionId: 'sess', payload: '{"x":1}' });
        expect(miniappsStore.takeQueuedOpen('i1')).toBeNull();
        miniappsStore.open(view(2));
        miniappsStore.requestOpen('i2', 'other', '{}');
        expect(miniappsStore.get().views.i2.sessionId).toBe('other');
        expect(miniappsStore.takeOpenPayload('i2')).toBe('{}');
        expect(miniappsStore.takeOpenPayload('i2')).toBeNull();
    });

    it('clicking the SAME card twice delivers it twice: taking the payload tells the views (2026-12-15 "did nothing")', () => {
        miniappsStore.open(view(2));
        const seen: Array<string | null | undefined> = [];
        const off = miniappsStore.subscribe(() => seen.push(miniappsStore.get().views.i2?.openPayload));
        miniappsStore.requestOpen('i2', null, '{"form":"f1"}');
        expect(miniappsStore.takeOpenPayload('i2')).toBe('{"form":"f1"}');
        // A view keyed on openPayload saw it go back to null, so the same payload again is a change it notices.
        expect(seen.slice(-2)).toEqual(['{"form":"f1"}', null]);
        miniappsStore.requestOpen('i2', null, '{"form":"f1"}');
        expect(seen[seen.length - 1]).toBe('{"form":"f1"}');
        off();
    });

    it('M11: the kill switch closes every view of the app and a card cannot reopen it', () => {
        miniappsStore.open(view(1));
        miniappsStore.disableApp('cl.boardnight');
        expect(miniappsStore.get().views.i1.stopped).toBe('disabled');
        miniappsStore.requestOpen('i1', null, '{}');
        expect(miniappsStore.get().views.i1.stopped).toBe('disabled');
    });
});
