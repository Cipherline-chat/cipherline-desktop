// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { FilesHost } from '../files/FilesHost';
import { openShare, takeSharedFiles } from '../files/share';
import { registerMentionsLinks, type MentionsLinks } from '../../mentions/host';
import { miniappsStore } from '../../store';
import { ToastProvider } from '../../../contexts/ToastContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('sharing an app’s file into a channel', () => {
    it('puts that chat beside the app, so the member sees the file waiting to be sent', async () => {
        const beside = vi.spyOn(miniappsStore, 'showCompanion');
        registerMentionsLinks({
            channels: () => [{ channel_id: 'c1', server_id: 's1', name: 'general', kind: 'text', position: 0 }],
            openChannel: () => true,
        } as unknown as MentionsLinks);
        const taken: File[] = [];
        const off = takeSharedFiles('c1', (files) => taken.push(...files));
        const root = createRoot(document.body.appendChild(document.createElement('div')));
        await act(async () => { root.render(React.createElement(ToastProvider, null, React.createElement(FilesHost))); });
        await act(async () => { openShare({ serverId: 's1', appName: 'Test', name: 'a.txt', size: 1, load: async () => new File(['a'], 'a.txt'), done: () => {} }); });
        const general = [...document.querySelectorAll('button')].find((b) => b.textContent === 'general')!;
        await act(async () => { general.click(); });
        expect(beside).toHaveBeenCalledWith('s1');
        expect(taken.map((f) => f.name)).toEqual(['a.txt']);
        off();
        act(() => root.unmount());
        registerMentionsLinks(null);
    });
});
