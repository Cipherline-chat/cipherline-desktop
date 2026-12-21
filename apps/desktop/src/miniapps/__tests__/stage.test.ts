// Owner 2026-12-12/13: an app takes one of three shapes (text / full / panel), opens with a click, stays open while
// the member browses, puts a clicked channel's chat beside it, and closes with its X or a second click on its row. The placement rules (stage.ts) and the store's open/close transitions.
import { beforeEach, describe, expect, it } from 'vitest';
import { appShapeOf, cinemaLayout, shapeLayout, stagePlacement, type AppShape } from '../stage';
import { miniappsStore } from '../store';

describe('stagePlacement', () => {
    const at = (shape: AppShape, companion = false, callNeedsPanel = false) => stagePlacement({ shape, companion, callNeedsPanel });

    it('text: the app fills the chat pane, the right panel stays the server panel', () => {
        expect(at('text')).toEqual({ pane3: 'app', pane4: 'members' });
    });
    it('full: the app takes the chat pane and the panel room (panel collapsed)', () => {
        expect(at('full')).toEqual({ pane3: 'app', pane4: 'none' });
    });
    it('panel: the chat pane keeps the chat, the app is the right panel', () => {
        expect(at('panel')).toEqual({ pane3: 'chat', pane4: 'app' });
        expect(at('panel', true)).toEqual({ pane3: 'chat', pane4: 'app' });
    });
    it('a clicked channel opens beside a text or full app, in the right panel', () => {
        expect(at('text', true)).toEqual({ pane3: 'app', pane4: 'chat' });
        expect(at('full', true)).toEqual({ pane3: 'app', pane4: 'chat' });
    });
    it('a live call keeps the right panel when a full app has nothing beside it', () => {
        expect(at('full', false, true)).toEqual({ pane3: 'app', pane4: 'members' });
        expect(at('text', false, true)).toEqual({ pane3: 'app', pane4: 'members' });
    });
});

describe('appShapeOf / shapeLayout', () => {
    it('reads the declared shape, else derives it from the first layout', () => {
        expect(appShapeOf({ layouts: ['right_panel'], shape: 'full' })).toBe('full');
        expect(appShapeOf({ layouts: ['right_panel', 'center'] })).toBe('panel');
        expect(appShapeOf({ layouts: ['split', 'center'] })).toBe('text');
        expect(appShapeOf({ layouts: ['center'], shape: 'bogus' })).toBe('text');
        expect(appShapeOf(null)).toBe('text');
    });
    it('tells the app it is in the side panel only for the panel shape', () => {
        expect(shapeLayout('panel')).toBe('right_panel');
        expect(shapeLayout('text')).toBe('center');
        expect(shapeLayout('full')).toBe('center');
    });
});

describe('the open app (store)', () => {
    beforeEach(() => miniappsStore.reset());
    const board = { installId: 'i-board', serverId: 's1', channelId: 'c-board', appId: 'cl.boardnight' };
    const sound = { installId: 'i-sound', serverId: 's1', channelId: 'c-sound', appId: 'cl.soundboard' };
    const view = (installId: string) => ({ installId, channelId: 'c', serverId: 's1', appId: 'a', releaseId: 'r', sessionId: installId, layout: 'center' as const });

    it('a click on the row toggles: opens, then closes the same app', () => {
        miniappsStore.toggleStage(board);
        expect(miniappsStore.get().stage).toMatchObject({ installId: 'i-board', shape: null });
        miniappsStore.toggleStage(board);
        expect(miniappsStore.get().stage).toBeNull();
    });

    it('opening another app closes the first one and its frame', () => {
        miniappsStore.openStage(board);
        miniappsStore.open(view('i-board'));
        miniappsStore.toggleStage(sound);
        const s = miniappsStore.get();
        expect(s.stage?.installId).toBe('i-sound');
        expect(s.views['i-board']).toBeUndefined();
    });

    it('a single click on a channel puts its chat beside a text/full app, never beside a panel app or another server', () => {
        miniappsStore.openStage(board);
        miniappsStore.setStageShape('i-board', 'text');
        miniappsStore.showCompanion('s2');
        expect(miniappsStore.get().companion).toBe(false);
        miniappsStore.showCompanion('s1');
        expect(miniappsStore.get().companion).toBe(true);
        miniappsStore.hideCompanion();
        expect(miniappsStore.get().companion).toBe(false);

        miniappsStore.openStage(sound);
        miniappsStore.setStageShape('i-sound', 'panel');
        miniappsStore.showCompanion('s1');
        expect(miniappsStore.get().companion).toBe(false);
    });

    it('opening an app starts without a chat beside it', () => {
        miniappsStore.openStage(board);
        miniappsStore.showCompanion('s1');
        miniappsStore.openStage(sound);
        expect(miniappsStore.get().companion).toBe(false);
    });

    it('closeStage (the X) closes the app and drops the chat beside it', () => {
        miniappsStore.openStage(board);
        miniappsStore.open(view('i-board'));
        miniappsStore.showCompanion('s1');
        miniappsStore.closeStage();
        const s = miniappsStore.get();
        expect(s.stage).toBeNull();
        expect(s.companion).toBe(false);
        expect(s.views['i-board']).toBeUndefined();
    });

    it('the header X (close) closes the open app even when its frame already unloaded', () => {
        miniappsStore.openStage(board);
        miniappsStore.close('i-board');
        expect(miniappsStore.get().stage).toBeNull();
    });

    it('Open again drops only the frame; the app stays open', () => {
        miniappsStore.openStage(board);
        miniappsStore.open(view('i-board'));
        miniappsStore.dropView('i-board');
        expect(miniappsStore.get().stage?.installId).toBe('i-board');
        expect(miniappsStore.get().views['i-board']).toBeUndefined();
    });

    it('signing into another account closes the open app', () => {
        miniappsStore.setAccount('u1');
        miniappsStore.openStage(board);
        miniappsStore.setAccount('u2');
        expect(miniappsStore.get().stage).toBeNull();
    });
});

describe('cinemaLayout (Watch Party: video beside or above the app)', () => {
    it('a laptop-sized stage puts the app beside a full-height video', () => {
        expect(cinemaLayout(1100, 650)).toEqual({ side: true, sideW: 330, stageH: 650 });
        expect(cinemaLayout(1700, 950)).toEqual({ side: true, sideW: 400, stageH: 950 });
    });
    it('a narrow stage stacks the video on top and leaves the app at least 250px', () => {
        expect(cinemaLayout(560, 600)).toMatchObject({ side: false, stageH: 315 });
        expect(cinemaLayout(899, 900).side).toBe(false);
    });
    it('a short stage never shrinks the video under 200px', () => {
        expect(cinemaLayout(1000, 300)).toMatchObject({ side: false, stageH: 200 });
    });
    it('the side column stays 320-400px wide', () => {
        for (const w of [900, 1200, 2400]) {
            const { sideW } = cinemaLayout(w, 800);
            expect(sideW).toBeGreaterThanOrEqual(320);
            expect(sideW).toBeLessThanOrEqual(400);
        }
    });
});
