import { describe, it, expect } from 'vitest';
import {
    ABOVE_MIN_CALL_PX, ABOVE_MIN_QUIET_PX, DEFAULT_SHARES, PANEL_CHAT_MIN_PX, PANEL_CHAT_STEP_PX,
    clampPanelChat, panelChatHeight, panelChatKey, panelChatLimits, parsePanelChatShares, withPanelChatHeight,
} from './panelChat';

describe('the height of the chat window beside an app', () => {
    // The panel's height in a 1000x720, 1366x768, 1920x1080 and 2560x1440 window.
    const PANELS = [670, 718, 1030, 1390];

    it('leaves the call its controls and the chat its message box in every window', () => {
        for (const panel of PANELS) for (const call of [true, false]) for (const share of [0.01, 0.25, 0.5, 0.74, 0.99]) {
            const px = panelChatHeight(panel, { call: share, quiet: share }, call);
            expect(px).toBeGreaterThanOrEqual(PANEL_CHAT_MIN_PX);
            expect(panel - px).toBeGreaterThanOrEqual(call ? ABOVE_MIN_CALL_PX : ABOVE_MIN_QUIET_PX);
        }
    });
    it('is taller while nobody talks', () => {
        for (const panel of PANELS) expect(panelChatHeight(panel, DEFAULT_SHARES, false)).toBeGreaterThan(panelChatHeight(panel, DEFAULT_SHARES, true));
    });
    it('when both do not fit, the chat gives way last', () => {
        expect(clampPanelChat(100, 300, true)).toBe(PANEL_CHAT_MIN_PX);
        expect(clampPanelChat(500, 200, true)).toBe(200); // a panel lower than the chat's own minimum: all of it
        expect(clampPanelChat(500, 0, true)).toBe(0);
    });
    it('is remembered as a share, for a call and for no call apart, and comes back as it was', () => {
        const kept = withPanelChatHeight(DEFAULT_SHARES, 400, 1030, true);
        expect(kept.quiet).toBe(DEFAULT_SHARES.quiet);
        expect(Math.abs(panelChatHeight(1030, parsePanelChatShares(JSON.stringify(kept)), true) - 400)).toBeLessThanOrEqual(1);
        expect(panelChatHeight(718, kept, true)).toBeLessThan(400); // the same share of a lower window
        expect(withPanelChatHeight(kept, 400, 0, true)).toBe(kept); // not measured yet
    });
    it('a stored value that makes no sense is the usual size', () => {
        for (const raw of [null, undefined, '', 'x', 'null', '7', '[]', '{"call":"0.5"}', '{"call":0,"quiet":1}', '{"call":-1,"quiet":7}']) expect(parsePanelChatShares(raw)).toEqual(DEFAULT_SHARES);
        expect(parsePanelChatShares('{"call":0.3}')).toEqual({ call: 0.3, quiet: DEFAULT_SHARES.quiet });
    });
    it('keys: up makes it taller, down lower, Home and End go to the ends, other keys are not used', () => {
        const { min, max } = panelChatLimits(1030, true);
        expect(panelChatKey('ArrowUp', 400, 1030, true)).toBe(400 + PANEL_CHAT_STEP_PX);
        expect(panelChatKey('ArrowDown', 400, 1030, true)).toBe(400 - PANEL_CHAT_STEP_PX);
        expect(panelChatKey('ArrowUp', max, 1030, true)).toBe(max);
        expect(panelChatKey('ArrowDown', min, 1030, true)).toBe(min);
        expect(panelChatKey('Home', 400, 1030, true)).toBe(min);
        expect(panelChatKey('End', 400, 1030, true)).toBe(max);
        for (const k of ['Enter', ' ', 'Escape', 'Tab', 'a']) expect(panelChatKey(k, 400, 1030, true)).toBeNull();
    });
});
