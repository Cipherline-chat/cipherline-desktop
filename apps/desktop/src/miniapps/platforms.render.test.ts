// @vitest-environment jsdom
/** Desktop, phone or both (docs/plans/apps/app-platforms.md): where an app does not run, its row stays and says why,
 *  nothing offers to open it, and no place is taken for this computer. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppChannelRow } from './ui/AppChannelRow';
import { UpdatedLine } from './ui/autoUpdate';
import { OtherDeviceScreen } from './platforms';
import { platformChangeWords, platformDiff, platformLabel } from './platformWords';
import { registerMentionsLinks, type MentionsLinks } from './mentions/host';
import { findInstalledApp } from './mentions/findApp';
import { offeredBy } from './abilities/message/menu';
import { joinAndOpenRoom } from './cards/roomStore';
import { registerMiniappNavigator } from './cards/openMiniapp';
import { miniappsApi } from './api';

const phoneApp = { channel_id: 'c1', server_id: 's1', name: 'Pocket', miniapp_install_id: 'i1', miniapp_app_id: 'acme.pocket', miniapp_platforms: ['phone'] };
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
afterEach(() => { registerMentionsLinks(null); registerMiniappNavigator(null); vi.restoreAllMocks(); });

describe('the three labels', () => {
    it('are the same words for each choice', () => {
        expect([['desktop', 'phone'], ['desktop'], ['phone'], undefined].map(platformLabel)).toEqual(['Desktop and phone', 'Desktop only', 'Phone only', 'Desktop only']);
    });
});

describe('a phone app on the desktop', () => {
    it('keeps its row, dimmer, with a phone sign and words for a screen reader', () => {
        const row = html(React.createElement(AppChannelRow, { ch: phoneApp, className: 'row' }));
        expect(row).toContain('Pocket');
        expect(row).toContain('only for phones');
        expect(row).toContain('mapp-chan-elsewhere');
        expect(html(React.createElement(AppChannelRow, { ch: { ...phoneApp, miniapp_platforms: ['desktop', 'phone'] }, className: 'row' }))).not.toContain('only for phones');
    });
    it('opens on a calm screen, with "Open chat" only where there is a chat', () => {
        const screen = (chat: boolean) => html(React.createElement(OtherDeviceScreen, { appId: 'acme.pocket', name: 'Pocket', chat: chat ? { open: false, toggle: () => {} } : null }));
        expect(screen(false)).toContain('Pocket is only for phones');
        expect(screen(false)).toContain('Open it in the Cipherline app on your phone.');
        expect(screen(false)).not.toContain('Open chat');
        expect(screen(true)).toContain('Open chat');
    });
    it('is not offered a message', () => {
        const data = (platforms: string[]) => ({ me: { actions: [] }, release: { manifest: { name: 'Pocket', platforms, capabilities: ['message.pick'], message_actions: [{ id: 'a', label: 'Keep' }], kind: 'on_device' } } }) as never;
        const row = { install_id: 'i1', channel_id: 'c1', app_id: 'acme.pocket', capabilities: ['message.pick'] };
        expect(offeredBy(row, 's1', data(['phone']))).toBeNull();
        expect(offeredBy(row, 's1', data(['desktop']))).not.toBeNull();
    });
    it('takes no place in a room: the app\'s screen is opened instead', async () => {
        const places = findInstalledApp({ s1: [phoneApp] }, [{ server_id: 's1', name: 'S' }], true, 'i1');
        expect(places?.platforms).toEqual(['phone']);
        registerMentionsLinks({ findApp: () => places } as unknown as MentionsLinks);
        const opened = vi.fn(() => true);
        registerMiniappNavigator(opened);
        const join = vi.spyOn(miniappsApi, 'joinRoom');
        const me = vi.spyOn(miniappsApi, 'me');
        await expect(joinAndOpenRoom({ token: 't', installId: 'i1', serverId: 's1', room: 'r', code: 'c' })).resolves.toBeNull();
        expect(opened).toHaveBeenCalledWith('s1', 'i1');
        expect(join).not.toHaveBeenCalled();
        expect(me).not.toHaveBeenCalled();
    });
});

describe('an update that changes the choice', () => {
    const line = (have: string[], next: string[]) => html(React.createElement(UpdatedLine, {
        appName: 'Pocket', last: { from: '1.0.0', version: '1.1.0', at: '2026-12-24T12:00:00Z', added: { capabilities: [], actions: [], domains: [], platforms: platformDiff(have, next) as never } },
    }));
    it('says which way', () => {
        expect(line(['desktop'], ['desktop', 'phone'])).toContain('Now also runs on phones.');
        expect(line(['desktop', 'phone'], ['desktop'])).toContain('No longer runs on phones.');
        expect(line(['desktop'], ['phone'])).toContain('Now runs on phones only.');
        expect(platformDiff(['desktop'], ['desktop'])).toBeNull();
        expect(platformChangeWords({ added: ['desktop'], removed: [] })).toBe('Now also runs on desktop.');
    });
});
