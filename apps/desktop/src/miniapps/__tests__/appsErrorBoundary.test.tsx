// A render error inside the apps UI is caught where it happens: the member sees a notice with a Close button and the
// error goes to the crash recorder. The window around it keeps rendering.
// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AppsErrorBoundary } from '../ui/AppsErrorBoundary';
import { miniappsStore } from '../store';

const Boom: React.FC = () => { throw new TypeError('x is undefined'); };

describe('AppsErrorBoundary', () => {
    let el: HTMLElement; let root: Root; const rec = vi.fn(() => Promise.resolve());
    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        (window as unknown as { electronAPI: unknown }).electronAPI = { diagRecordRendererCrash: rec };
        miniappsStore.reset();
        el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
    });
    afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); delete (window as unknown as { electronAPI?: unknown }).electronAPI; });

    it('shows a notice beside a healthy sibling and reports the error', () => {
        act(() => root.render(<div><span id="ok">chat</span><AppsErrorBoundary><Boom /></AppsErrorBoundary></div>));
        expect(el.querySelector('#ok')?.textContent).toBe('chat');
        expect(el.querySelector('[data-testid="mapp-crashed"]')).not.toBeNull();
        expect(rec).toHaveBeenCalledTimes(1);
        expect((rec.mock.calls[0] as unknown[])[0]).toMatchObject({ name: 'AppsUI:TypeError', message: 'x is undefined' });
    });

    it('the Close button closes the open app', () => {
        miniappsStore.openStage({ installId: 'i', serverId: 's', channelId: 'c', appId: 'a' });
        act(() => root.render(<AppsErrorBoundary resetKey="i"><Boom /></AppsErrorBoundary>));
        expect(miniappsStore.get().stage).not.toBeNull();
        act(() => { (el.querySelector('button') as HTMLButtonElement).click(); });
        expect(miniappsStore.get().stage).toBeNull();
    });

    it('quiet mode draws nothing', () => {
        act(() => root.render(<AppsErrorBoundary quiet><Boom /></AppsErrorBoundary>));
        expect(el.innerHTML).toBe('');
    });
});
