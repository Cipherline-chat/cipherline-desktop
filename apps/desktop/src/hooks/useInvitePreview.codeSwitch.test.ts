// @vitest-environment jsdom
/**
 * useInvitePreview when its `code` changes under it (the + join dialog: Back, then a different link). The preview it returns must
 * always be the CURRENT code's: before the fix, the first render after the switch still handed back the previous server with
 * state 'valid', so the dialog drew the old server (with Join enabled) for a frame before resetting.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const get = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get }, get }));

const { useInvitePreview } = await import('./useInvitePreview');
const { inviteLookup, clearInvitePreviews } = await import('../utils/invitePreviewCache');

const A = { server_id: 'srv-a', server_name: 'Alpha', server_description: null, server_icon: null, server_icon_key_b64: null, server_icon_nonce_b64: null, member_count: 3, expires_at: null };

let root: Root;
let host: HTMLDivElement;
const seen: Array<{ code: string; state: string; server: string | null }> = [];

function Probe({ code, enabled = true }: { code: string; enabled?: boolean }) {
    const { preview, state } = useInvitePreview(code, 'tok', [], { enabled });
    seen.push({ code, state, server: preview?.server_name ?? null });
    return null;
}

beforeEach(async () => {
    clearInvitePreviews();
    seen.length = 0;
    get.mockReset();
    await inviteLookup.lookup('AAAA', async () => A); // Alpha is cached, as after a first look
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('useInvitePreview: a new code never shows the previous code\'s server', () => {
    it('switching to an unknown code reads as loading from the very first render', async () => {
        get.mockReturnValue(new Promise(() => {})); // B never answers in this test
        await act(async () => { root.render(React.createElement(Probe, { code: 'AAAA' })); });
        expect(seen.at(-1)).toEqual({ code: 'AAAA', state: 'valid', server: 'Alpha' });
        await act(async () => { root.render(React.createElement(Probe, { code: 'BBBB' })); });
        const afterSwitch = seen.filter(r => r.code === 'BBBB');
        expect(afterSwitch.length).toBeGreaterThan(0);
        for (const r of afterSwitch) expect(r).toEqual({ code: 'BBBB', state: 'loading', server: null });
    });

    it('a disabled lookup (the + dialog\'s link step) shows nothing of an earlier code, and coming back to it shows it again', async () => {
        await act(async () => { root.render(React.createElement(Probe, { code: 'AAAA' })); });
        await act(async () => { root.render(React.createElement(Probe, { code: '', enabled: false })); });
        expect(seen.at(-1)).toEqual({ code: '', state: 'loading', server: null });
        await act(async () => { root.render(React.createElement(Probe, { code: 'AAAA' })); });
        expect(seen.at(-1)).toEqual({ code: 'AAAA', state: 'valid', server: 'Alpha' });
    });
});
