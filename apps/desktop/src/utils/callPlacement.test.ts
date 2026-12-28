import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { callNeedsPanel, callPlacement, callVideoFloats, callVideoPlace, type CallPlacementInput } from './callPlacement';
import { effectiveRightPanelMode, type RightPanelMode } from './rightPanelMode';

const SRC = join(__dirname, '..');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8');
const base: CallPlacementInput = { panel: 'full', hasActiveChannel: true, panelTaken: false, activeTab: 'servers' };

describe('callPlacement', () => {
    it('the open right panel lists the server\'s calls, and "Happening now" is not repeated beside it', () => {
        expect(callPlacement(base)).toEqual({ calls: 'panel', happeningNow: false });
    });
    it.each(['strip', 'hidden'] as const)('collapsed (%s): the channel list has them, with "Happening now" on top', (panel) => {
        expect(callPlacement({ ...base, panel })).toEqual({ calls: 'list', happeningNow: true });
    });
    it('an app that has the whole panel leaves them in the channel list', () => {
        expect(callPlacement({ ...base, panelTaken: true })).toEqual({ calls: 'list', happeningNow: true });
    });
    it('without a channel of the server in the panel, or on a tab with a panel of its own, they are in the list', () => {
        expect(callPlacement({ ...base, hasActiveChannel: false }).calls).toBe('list');
        for (const activeTab of ['friends', 'home', 'discover']) expect(callPlacement({ ...base, activeTab }).calls).toBe('list');
    });
    it('a call opens a collapsed panel, whatever was chosen, so its controls are always on screen', () => {
        for (const chosen of ['full', 'strip', 'hidden'] as RightPanelMode[]) {
            for (const [active, ringing] of [[true, false], [false, true], [true, true]]) {
                const panel = effectiveRightPanelMode({ chosen, serverChannelView: true, callNeedsPanel: callNeedsPanel({ active, ringing }) });
                expect(callPlacement({ ...base, panel }).calls).toBe('panel');
            }
        }
        expect(callNeedsPanel({ active: false, ringing: false })).toBe(false);
    });
});

/**
 * The 0.2.7 design (calls as rows between the text channels, controls under the channel list) is gone. Two branches were
 * still queued on top of it (claude/project-thread-0z83d5, claude/project-thread-012kp5); if a merge brings a part of it
 * back, this fails.
 */
describe('calls do not come back as rows of the channel list', () => {
    const dash = read('components/Dashboard.tsx');
    const list = read('components/server/ServerChannelList.tsx');
    it('the files of the row design are gone and nothing asks for them', () => {
        for (const f of ['styles/call-rows.css', 'components/server/calls/CallChannelRow.tsx', 'components/server/calls/CallPeople.tsx', 'components/server/calls/callsListContext.ts', 'utils/callVideoFlag.ts']) {
            expect(existsSync(join(SRC, f)), f).toBe(false);
        }
        const all = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? all(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []));
        const files = all(SRC);
        expect(files.length).toBeGreaterThan(1000);
        const using = files.filter(f => /call-rows|CallChannelRow|callsListContext|callVideoFlag|cl-callrow/.test(readFileSync(f, 'utf8')));
        expect(using).toEqual([]);
    });
    it('the channel list draws only its own side of the layout; the calls come in its bottom slot', () => {
        expect(list).toContain('const tree = useMemo(() => splitLayout(whole).text, [whole]);');
        expect(list).toContain('<ListSlot at="bottom" />');
        expect(list).not.toContain("defaultKind: 'huddle'");
    });
    it('one place each: the panel section and the slot follow the same answer', () => {
        expect(dash).toContain("section: callsAt.calls === 'panel' ? 'all' : 'members',");
        expect(dash).toContain("if (callsAt.calls === 'panel' && activeChannel?.server_id === srv.server_id) return null;");
        expect(dash).toContain('topSlot={callsAt.happeningNow && (');
    });
    it('the controls have one node, in the right panel, which is never hidden during a call', () => {
        expect(dash.match(/id="call-controlbar-root"/g)).toHaveLength(1);
        const pane4 = dash.slice(dash.indexOf('const pane4El = ('));
        expect(pane4.indexOf('<CallDock>')).toBeGreaterThan(0);
        expect(dash).toContain("{callPaneActive && (\n                            <CallDock>");
        expect(dash).toContain('callNeedsPanel: rightPanelCallNeedsPanel,');
    });
});

describe('the running call\'s video', () => {
    it('is in one place: its own window wins over full screen, and full screen over the panel', () => {
        expect(callVideoPlace({ inOwnWindow: false, fullscreen: false })).toBe('panel');
        expect(callVideoPlace({ inOwnWindow: false, fullscreen: true })).toBe('fullscreen');
        for (const fullscreen of [false, true]) expect(callVideoPlace({ inOwnWindow: true, fullscreen })).toBe('window');
    });
    it('floats over an app in full screen only when nothing else shows it', () => {
        const app = { inOwnWindow: false, fullscreen: false, appFullscreen: true, panelBeside: false };
        expect(callVideoFloats(app)).toBe(true);
        for (const other of [{ appFullscreen: false }, { panelBeside: true }, { inOwnWindow: true }, { fullscreen: true }]) expect(callVideoFloats({ ...app, ...other })).toBe(false);
    });
});
