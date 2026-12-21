import { describe, it, expect } from 'vitest';
import {
    parseRightPanelMode, resolvePanelDrag, effectiveRightPanelMode, stripSections, serverCallsInRightPanel,
    RIGHT_PANEL_STRIP_PX, RIGHT_PANEL_SNAP_PX,
} from './rightPanelMode';

const MIN = 240;
const MAX = 500;
const full = (startWidth: number, delta: number, canSnap = true) =>
    resolvePanelDrag({ startMode: 'full', startWidth, delta, minPx: MIN, maxPx: MAX, canSnap });
const strip = (lastWidth: number, delta: number) =>
    resolvePanelDrag({ startMode: 'strip', startWidth: lastWidth, delta, minPx: MIN, maxPx: MAX, canSnap: true });

describe('parseRightPanelMode', () => {
    it('keeps the two collapsed modes', () => {
        expect(parseRightPanelMode('strip')).toBe('strip');
        expect(parseRightPanelMode('hidden')).toBe('hidden');
    });
    it('falls back to the full panel for anything else', () => {
        for (const v of [null, undefined, '', 'full', 'STRIP', 'collapsed', '{"x":1}']) {
            expect(parseRightPanelMode(v)).toBe('full');
        }
    });
});

describe('resolvePanelDrag from the full panel', () => {
    it('resizes inside the min..max range (delta > 0 = narrower)', () => {
        expect(full(300, 40)).toEqual({ mode: 'full', width: 260 });
        expect(full(300, -100)).toEqual({ mode: 'full', width: 400 });
    });
    it('caps at the max width', () => {
        expect(full(300, -1000)).toEqual({ mode: 'full', width: MAX });
    });
    it('stops at the minimum until the pointer is SNAP_PX past it', () => {
        // just past the min, and exactly at the snap boundary: still the full panel at its min
        expect(full(300, 300 - MIN + 1)).toEqual({ mode: 'full', width: MIN });
        expect(full(300, 300 - (MIN - RIGHT_PANEL_SNAP_PX))).toEqual({ mode: 'full', width: MIN });
    });
    it('snaps to the strip one pixel past the threshold and keeps the last width', () => {
        const r = full(300, 300 - (MIN - RIGHT_PANEL_SNAP_PX) + 1);
        expect(r.mode).toBe('strip');
        expect(r.width).toBe(300);
    });
    it('un-snaps again when the same drag comes back', () => {
        expect(full(300, 400).mode).toBe('strip');
        expect(full(300, 50)).toEqual({ mode: 'full', width: 250 });
    });
    it('never snaps while a call needs the panel', () => {
        expect(full(300, 2000, false)).toEqual({ mode: 'full', width: MIN });
    });
});

describe('resolvePanelDrag from the strip', () => {
    it('stays a strip until dragged SNAP_PX wider than itself', () => {
        expect(strip(320, -RIGHT_PANEL_SNAP_PX).mode).toBe('strip');
        expect(strip(320, 0).mode).toBe('strip');
        expect(strip(320, 30).mode).toBe('strip'); // dragging narrower does nothing
    });
    it('opens at its last width once past the threshold', () => {
        expect(strip(320, -RIGHT_PANEL_SNAP_PX - 1)).toEqual({ mode: 'full', width: 320 });
    });
    it('grows past the last width only once the pointer does', () => {
        const delta = -(400 - RIGHT_PANEL_STRIP_PX);
        expect(strip(320, delta)).toEqual({ mode: 'full', width: 400 });
    });
    it('respects min and max on the way out', () => {
        expect(strip(100, -100)).toEqual({ mode: 'full', width: MIN });
        expect(strip(320, -5000)).toEqual({ mode: 'full', width: MAX });
    });
});

describe('effectiveRightPanelMode', () => {
    it('applies the chosen mode in the server channel view', () => {
        expect(effectiveRightPanelMode({ chosen: 'strip', serverChannelView: true, callNeedsPanel: false })).toBe('strip');
        expect(effectiveRightPanelMode({ chosen: 'hidden', serverChannelView: true, callNeedsPanel: false })).toBe('hidden');
    });
    it('DMs, groups and Friends keep the full panel', () => {
        expect(effectiveRightPanelMode({ chosen: 'hidden', serverChannelView: false, callNeedsPanel: false })).toBe('full');
    });
    it('a ringing or live call shows the full panel temporarily', () => {
        expect(effectiveRightPanelMode({ chosen: 'hidden', serverChannelView: true, callNeedsPanel: true })).toBe('full');
        expect(effectiveRightPanelMode({ chosen: 'strip', serverChannelView: true, callNeedsPanel: true })).toBe('full');
    });
});

describe('stripSections', () => {
    const roles = [
        { role_id: 'every', position: 0, hoisted: false, is_everyone: true },
        { role_id: 'mod', position: 5, hoisted: true, is_everyone: false },
        { role_id: 'admin', position: 9, hoisted: true, is_everyone: false },
        { role_id: 'color', position: 7, hoisted: false, is_everyone: false },
        { role_id: 'vip', position: 2, hoisted: true, is_everyone: false },
    ];
    const ms = [
        { user_id: '1', username: 'zed', role_ids: ['mod'] },
        { user_id: '2', username: 'amy', role_ids: [] },
        { user_id: '3', username: 'bob', role_ids: ['mod', 'admin'] },
        { user_id: '4', username: 'cat', role_ids: ['color'] },
        { user_id: '5', username: 'dan', nickname: 'Al', role_ids: ['vip', 'color'] },
        { user_id: '6', username: 'eve', role_ids: ['mod'] },
    ];
    it('separately shown roles come first, highest first, then everyone else; A-Z inside', () => {
        const r = stripSections(ms, roles);
        expect(r.map(s => s.key)).toEqual(['role:admin', 'role:mod', 'role:vip', 'rest']);
        expect(r.map(s => s.members.map(m => m.user_id))).toEqual([['3'], ['6', '1'], ['5'], ['2', '4']]);
    });
    it('a member with a coloured but not separate top role falls to their highest separate role', () => {
        const r = stripSections([{ user_id: 'x', username: 'x', role_ids: ['color', 'vip'] }], roles);
        expect(r[0].key).toBe('role:vip');
    });
    it('is independent of presence: the input order alone never changes the output', () => {
        const a = stripSections(ms, roles).flatMap(s => s.members.map(m => m.user_id));
        const b = stripSections([...ms].reverse(), roles).flatMap(s => s.members.map(m => m.user_id));
        expect(b).toEqual(a);
    });
    it('no roles shown separately: one A-Z section', () => {
        const r = stripSections(ms, roles.map(x => ({ ...x, hoisted: false })));
        expect(r).toHaveLength(1);
        expect(r[0].members.map(m => m.username)).toEqual(['dan', 'amy', 'bob', 'cat', 'eve', 'zed']);
    });
});

describe('serverCallsInRightPanel (owner 2026-12-13: expanded panel holds the calls)', () => {
    const base = { shown: 'full' as const, hasActiveChannel: true, stageHoldsPanel: false, activeTab: 'servers' };
    it('the expanded panel on a server channel draws the calls', () => {
        expect(serverCallsInRightPanel(base)).toBe(true);
    });
    it('a collapsed panel leaves them in the channel list', () => {
        expect(serverCallsInRightPanel({ ...base, shown: 'strip' })).toBe(false);
        expect(serverCallsInRightPanel({ ...base, shown: 'hidden' })).toBe(false);
    });
    it('an app holding the panel leaves them in the channel list', () => {
        expect(serverCallsInRightPanel({ ...base, stageHoldsPanel: true })).toBe(false);
    });
    it('no channel open, or a tab with its own panel: not in the panel', () => {
        expect(serverCallsInRightPanel({ ...base, hasActiveChannel: false })).toBe(false);
        for (const tab of ['friends', 'home', 'discover']) expect(serverCallsInRightPanel({ ...base, activeTab: tab })).toBe(false);
    });
    it('a live call forces the panel full, so its calls follow it into the panel', () => {
        const shown = effectiveRightPanelMode({ chosen: 'hidden', serverChannelView: true, callNeedsPanel: true });
        expect(serverCallsInRightPanel({ ...base, shown })).toBe(true);
    });
});
