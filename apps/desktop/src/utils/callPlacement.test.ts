import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { callPlacement, type CallPlacementInput } from './callPlacement';

const inServer: CallPlacementInput = { active: true, serverCall: true, viewingItsServer: true, listShown: true, focusCoversList: false, ringing: false, keyStalled: false, hasVideo: false };
const at = (over: Partial<CallPlacementInput> = {}) => callPlacement({ ...inServer, ...over });

describe('where a running call shows up', () => {
    it('a call of the server on screen is a row of the list with its controls under it; the right panel may be closed', () => {
        expect(at()).toEqual({ bar: 'list', needsPanel: false, inList: true });
    });
    it.each([
        ['somebody\'s camera or a watched screen', { hasVideo: true }],
        ['a key that never came: the panel holds the way out', { keyStalled: true }],
        ['another call ringing', { ringing: true }],
    ])('%s opens the panel, the controls stay under the list', (_n, over) => {
        expect(at(over)).toEqual({ bar: 'list', needsPanel: true, inList: true });
    });
    it('looking at another server or a direct message: its card is in the panel, the controls stay under the list', () => {
        expect(at({ viewingItsServer: false })).toEqual({ bar: 'list', needsPanel: true, inList: false });
    });
    it('a page without a list (Home, Friends, Discover): everything in the panel', () => {
        expect(at({ viewingItsServer: false, listShown: false })).toEqual({ bar: 'panel', needsPanel: true, inList: false });
    });
    it('a large video over a narrow window leaves the list half its height: the controls go back to the panel', () => {
        expect(at({ focusCoversList: true, hasVideo: true })).toEqual({ bar: 'panel', needsPanel: true, inList: true });
    });
    it('direct and group calls are as before', () => {
        expect(at({ serverCall: false, viewingItsServer: false })).toEqual({ bar: 'panel', needsPanel: true, inList: false });
    });
    it('no call: nothing is forced, except by one that rings', () => {
        expect(at({ active: false })).toEqual({ bar: null, needsPanel: false, inList: false });
        expect(at({ active: false, ringing: true })).toEqual({ bar: null, needsPanel: true, inList: false });
    });
    it('the controls are always in exactly one place while a call runs, whatever else is true', () => {
        const flags = ['serverCall', 'viewingItsServer', 'listShown', 'focusCoversList', 'ringing', 'keyStalled', 'hasVideo'] as const;
        for (let i = 0; i < 1 << flags.length; i++) {
            const o = { active: true, ...Object.fromEntries(flags.map((f, b) => [f, !!(i & (1 << b))])) } as unknown as CallPlacementInput;
            const r = callPlacement(o);
            expect(r.bar, JSON.stringify(o)).not.toBeNull();
            if (r.bar === 'list') expect(o.listShown).toBe(true);
            // Never a call you can neither see nor control.
            if (!r.needsPanel) expect(r).toEqual({ bar: 'list', needsPanel: false, inList: true });
        }
    });
});

describe('Dashboard wiring', () => {
    const dash = readFileSync(join(__dirname, '..', 'components', 'Dashboard.tsx'), 'utf8');
    it('one node for the controls per place, never two at once', () => {
        expect(dash.match(/id="call-controlbar-root"/g)).toHaveLength(2);
        expect(dash.match(/callAt\.bar === 'list' && \(/g)).toHaveLength(1);
        expect(dash.match(/callAt\.bar === 'panel' && \(/g)).toHaveLength(1);
    });
    it('a panel hidden during a call stays mounted: the call\'s portal nodes live in it', () => {
        expect(dash).toContain("style={rightPanelShown === 'hidden' ? { display: 'none' }");
        expect(dash).toContain("{(rightPanelShown !== 'hidden' || callPaneActive) && (");
    });
    it('the channel list is wrapped by the calls host whether or not a channel is open, so it never remounts', () => {
        expect(dash.match(/<ServerChannelList\b/g)).toHaveLength(1);
        expect(dash).toContain('return renderServerContextPanel(srv, activeChannel?.server_id === srv.server_id ? activeChannel : NO_CHANNEL, { children: (');
        expect(dash).toContain(') }, ServerCallsSection);');
    });
});
