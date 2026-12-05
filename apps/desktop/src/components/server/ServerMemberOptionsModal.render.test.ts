// @vitest-environment jsdom
/**
 * Screen 24: the old sliders button's tabs are now three rows of the server menu, so the member options pop-up opens at ONE page
 * (Notifications, My profile here — the old "Identity" — or Storage), titled with that page, with no tab strip.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});
vi.mock('axios', () => ({ default: { get: () => Promise.resolve({ data: { nickname: 'Ada L' } }), patch: () => Promise.resolve({ data: {} }) } }));
vi.mock('../../utils/secureLocalStore', () => ({ default: { getItem: () => null, setItem: () => {}, removeItem: () => {} } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { username: 'ada', avatar_attachment: null } }) }));
vi.mock('./ServerIcon', () => ({ ServerIcon: () => null }));
vi.mock('../EncryptedAvatar', () => ({ EncryptedAvatar: () => null }));

const { ServerMemberOptionsModal, MEMBER_OPTIONS_TITLE } = await import('./ServerMemberOptionsModal');

const SERVER = {
    server_id: 's1', name: 'Game night', description: null, icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'owner', created_at: '',
};
let root: Root; let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

async function mount(page: 'notifications' | 'identity' | 'storage') {
    await act(async () => {
        root.render(React.createElement(ServerMemberOptionsModal, {
            server: SERVER as never, page, userId: 'u1', token: 'tok', notifMode: 'all', onSetNotif: () => {},
            localStats: { totalBytes: 0, messageCount: 0, attachmentCount: 0, attachmentBytes: 0 },
            defaultMessageRetention: 'never', defaultAttachmentRetention: 'never', onClose: () => {},
        }));
    });
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
}
const title = () => document.querySelector('[data-testid=server-page-title]')?.textContent;

describe('ServerMemberOptionsModal: one page per server-menu row', () => {
    it('the titles are the menu rows\' words ("Identity" is now "My profile here")', () => {
        expect(MEMBER_OPTIONS_TITLE).toEqual({ notifications: 'Notifications', identity: 'My profile here', storage: 'Storage' });
    });

    it('Notifications: that page only, no tab strip', async () => {
        await mount('notifications');
        expect(title()).toBe('Notifications');
        expect(document.querySelectorAll('button[aria-pressed]').length).toBeGreaterThan(0);
        expect(document.body.textContent).not.toContain('Retention');
        expect(document.querySelector('[role=tablist], [role=radiogroup]')).toBeNull();
        expect(document.querySelector('[role=dialog]')?.getAttribute('aria-label')).toBe('Notifications, Game night');
        expect(document.body.textContent).toContain('Game night · only you see this');
    });

    it('My profile here: the nickname page', async () => {
        await mount('identity');
        expect(title()).toBe('My profile here');
        expect(document.querySelector('input')).not.toBeNull();
        expect(document.body.textContent).not.toContain('Retention');
    });

    it('Storage: the retention and cache page', async () => {
        await mount('storage');
        expect(title()).toBe('Storage');
        expect(document.body.textContent).toContain('Retention');
        expect(document.querySelectorAll('button[aria-pressed]').length).toBe(0);
    });
});
