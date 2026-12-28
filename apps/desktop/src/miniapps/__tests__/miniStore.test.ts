/** The small window's rules and coming back to where one was (contract §23). */
import { beforeEach, describe, expect, it } from 'vitest';
import { miniappsStore } from '../store';
import { canFloat, roomWord } from '../mini/rules';
import { LIMITS } from '../contract';

const open = (sessionId = 'i1', installId = 'i1', serverId = 's1', roomy = true) => {
    miniappsStore.openStage({ installId, serverId, channelId: 'c', appId: 'cl.boardnight' });
    miniappsStore.open({ installId, channelId: 'c', serverId, appId: 'cl.boardnight', releaseId: 'r', sessionId, layout: 'center', roomy });
};
const mini = (m: { on: boolean; need?: 'turn' | 'again' | 'ready' }, sessionId = 'i1') => miniappsStore.setMini('i1', sessionId, m);
const front = (s: string | null) => miniappsStore.setFrontServer(s);
/** The frame layer's part: the frame goes out of sight. */
const unseen = (id = 'i1') => miniappsStore.setVisible(id, false, 1000);
const later = 1000 + LIMITS.hiddenUnloadMs + 1;
const small = () => miniappsStore.smallApp();
const row = (installId: string, serverId = 's1') => miniappsStore.toggleStage({ installId, serverId, channelId: 'c', appId: 'cl.boardnight' });

beforeEach(() => { miniappsStore.reset(); front('s1'); });

describe('coming back', () => {
    it('opens the same waiting table again, in the same frame, after going to a DM', () => {
        open();
        miniappsStore.setSession('i1', 'table');
        front(null); unseen(); miniappsStore.sweepHidden(later);
        expect(miniappsStore.get().views.i1?.sessionId).toBe('table');
        expect(small()).toBe('i1');
    });
    it('remembers where an app without rooms was after its frame was unloaded', () => {
        open('game', 'i1', 's1', false);
        front(null); unseen(); miniappsStore.sweepHidden(later);
        expect(miniappsStore.get().views.i1).toBeUndefined();
        expect(miniappsStore.get().stage?.sessionId).toBe('game');
    });
    it('forgets it when the app is closed', () => {
        open('game', 'i1', 's1', false);
        row('i1'); row('i1');
        expect(miniappsStore.get().stage?.sessionId).toBeUndefined();
    });
    it('follows a card button and the way back to the lobby', () => {
        open('table');
        miniappsStore.requestOpen('i1', 'other', null);
        expect(miniappsStore.get().stage?.sessionId).toBe('other');
        miniappsStore.setSession('i1', 'i1');
        expect(miniappsStore.get().stage?.sessionId).toBe('i1');
    });
});

describe('closing', () => {
    it('in the lobby closes as ever', () => {
        open();
        miniappsStore.dismissStage();
        expect(miniappsStore.get().views.i1).toBeUndefined();
        expect(small()).toBeNull();
    });
    it('in a room goes to the small window, by the X and by the row, and pressing the row brings it back', () => {
        open('table');
        for (const close of [() => miniappsStore.dismissStage(), () => row('i1')]) {
            close();
            expect(miniappsStore.get().stage).toBeNull();
            expect(small()).toBe('i1');
            unseen(); miniappsStore.sweepHidden(later);
            expect(miniappsStore.get().views.i1?.sessionId).toBe('table');
            row('i1');
            expect(miniappsStore.get().stage?.installId).toBe('i1');
            expect(small()).toBeNull();
        }
    });
    it('keeps the room when another app is opened', () => {
        open('table'); open('i2', 'i2');
        expect(miniappsStore.get().stage?.installId).toBe('i2');
        expect(small()).toBe('i1');
        expect(miniappsStore.conflict()).toBeNull();
    });
    it('asks which to keep when the second app is in a room too', () => {
        for (const second of [() => miniappsStore.dismissStage(), () => front(null), () => open('i3', 'i3')]) {
            miniappsStore.reset(); front('s1');
            open('table'); open('i2', 'i2');
            miniappsStore.setSession('i2', 'party');
            second();
            const c = miniappsStore.conflict();
            expect([c?.first.installId, c?.second.installId]).toEqual(['i1', 'i2']);
            expect(miniappsStore.keptRunning('i2')).toBe(true);
            miniappsStore.close('i1'); // left the first
            expect(miniappsStore.conflict()).toBeNull();
            expect(small()).toBe('i2');
        }
    });
    it('going back to the second one answers the question too', () => {
        open('table'); open('i2', 'i2'); miniappsStore.setSession('i2', 'party');
        miniappsStore.dismissStage();
        miniappsStore.openStage({ installId: 'i2', serverId: 's1', channelId: 'c', appId: 'x' });
        expect(miniappsStore.conflict()).toBeNull();
        expect(miniappsStore.get().stage?.installId).toBe('i2');
        expect(small()).toBe('i1');
    });
});

describe('the small window', () => {
    it('shows a room, or a game that says it is on, only away from its server', () => {
        open('table');
        expect(small()).toBeNull();
        front('s2'); expect(small()).toBe('i1');
        front('s1'); expect(small()).toBeNull();
        miniappsStore.reset(); front('s1'); open('i1', 'i1', 's1', false);
        front(null); expect(small()).toBeNull();
        front('s1'); mini({ on: true }); front(null); expect(small()).toBe('i1');
    });
    it('counts each new need once', () => {
        open('table');
        mini({ on: true, need: 'turn' }, 'table');
        const seq = miniappsStore.get().mini.i1.seq;
        mini({ on: true, need: 'turn' }, 'table');
        expect(miniappsStore.get().mini.i1.seq).toBe(seq);
        mini({ on: true }, 'table'); mini({ on: true, need: 'turn' }, 'table');
        expect(miniappsStore.get().mini.i1.seq).toBeGreaterThan(seq);
    });
    it('stays in a room when the game is over, and goes a moment after the room closes', () => {
        open('table'); mini({ on: true }, 'table'); front(null);
        mini({ on: false }, 'table');
        expect(small()).toBe('i1');
        expect(miniappsStore.get().linger.i1).toBeUndefined();
        miniappsStore.setSession('i1', 'i1'); // the app went to its lobby
        expect(small()).toBe('i1');
        expect(miniappsStore.keptRunning('i1')).toBe(true);
        miniappsStore.endMini('i1');
        expect(small()).toBeNull();
    });
    it('a floating room that closes drops its frame after the moment', () => {
        open('table'); miniappsStore.dismissStage();
        miniappsStore.setSession('i1', 'i1');
        expect(small()).toBe('i1');
        mini({ on: true }, 'table'); // the old page says nothing any more
        expect(miniappsStore.get().mini.i1).toBeUndefined();
        miniappsStore.endMini('i1');
        expect(miniappsStore.get().views.i1).toBeUndefined();
        expect(miniappsStore.get().float).toBeNull();
    });
    it('closes at once: a stop, the kill switch, removal from the server, signing out', () => {
        const start = () => { miniappsStore.reset(); front('s1'); open('table'); miniappsStore.dismissStage(); expect(small()).toBe('i1'); };
        start(); miniappsStore.stop('i1', 'memory'); expect(small()).toBeNull(); expect(miniappsStore.get().views.i1).toBeUndefined();
        start(); expect(miniappsStore.disableApp('cl.boardnight')).toEqual({ inSmallWindow: true }); expect(miniappsStore.get().float).toBeNull();
        start(); expect(miniappsStore.disableApp('cl.someoneelse')).toEqual({ inSmallWindow: false }); expect(small()).toBe('i1');
        start(); miniappsStore.close('i1'); expect(miniappsStore.get().float).toBeNull();
        start(); miniappsStore.closeServer('s9'); expect(small()).toBe('i1');
        miniappsStore.closeServer('s1'); expect(miniappsStore.get().views.i1).toBeUndefined();
        start(); miniappsStore.setAccount('other'); expect(miniappsStore.get().float).toBeNull();
    });
    it('every app floats, but none with a website view over it', () => {
        for (const tier of ['cipherline', 'reviewed', 'unreviewed']) expect(canFloat({ capabilities: [], trust: { tier } as never }), tier).toBe(true);
        expect(canFloat({ capabilities: ['web.page'] })).toBe(false);
    });
    it('calls a room what its app calls it', () => {
        expect([roomWord('cl.boardnight'), roomWord('cl.watchparty'), roomWord('cl.other')]).toEqual(['table', 'party', 'room']);
    });
});

describe('every app floats while something of it is playing', () => {
    it('a video goes on in the small window when the member goes to a DM, and keeps the app running', () => {
        open('i1', 'i1', 's1', false);
        miniappsStore.setPlaying('i1', true);
        front(null); unseen(); miniappsStore.sweepHidden(later);
        expect(small()).toBe('i1');
        expect(miniappsStore.get().views.i1).toBeDefined();
    });
    it('and when another app is opened', () => {
        open('i1', 'i1', 's1', false);
        miniappsStore.setPlaying('i1', true);
        row('i2');
        expect(small()).toBe('i1');
    });
    it('nothing playing: nothing floats', () => {
        open('i1', 'i1', 's1', false);
        miniappsStore.setPlaying('i1', true); miniappsStore.setPlaying('i1', false);
        front(null);
        expect(small()).toBeNull();
    });
});

describe("any maker's app with its game on", () => {
    it('shows in another server, in a DM and after another app opens, and its frame is not unloaded', () => {
        for (const away of ['s2', null]) {
            miniappsStore.reset(); front('s1');
            open('i1', 'i1', 's1', false);
            mini({ on: true });
            front(away); unseen(); miniappsStore.sweepHidden(later);
            expect(small()).toBe('i1');
            expect(miniappsStore.get().views.i1).toBeDefined();
        }
        front('s1');
        row('i2');
        expect(small()).toBe('i1');
    });
});

describe('what an app puts on its row and header', () => {
    it('keeps a badge until the member closes the app', () => {
        open('i1', 'i1', 's1', false);
        miniappsStore.setViewBadge('i1', 3);
        expect(miniappsStore.get().badges.i1).toBe(3);
        front(null); unseen(); miniappsStore.sweepHidden(later);
        expect(miniappsStore.get().badges.i1).toBe(3);
        front('s1'); miniappsStore.close('i1');
        expect(miniappsStore.get().badges.i1).toBeUndefined();
    });
    it('drops a title with the page that gave it', () => {
        open('i1', 'i1', 's1', false);
        miniappsStore.setViewTitle('i1', 'Round 2');
        expect(miniappsStore.get().titles.i1).toBe('Round 2');
        miniappsStore.setSession('i1', 'other');
        expect(miniappsStore.get().titles.i1).toBeUndefined();
    });
});
