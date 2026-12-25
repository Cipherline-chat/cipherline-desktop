// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never;
});

/**
 * The call card shown while you view ANOTHER server: right-click a member, then use the menu. The REAL
 * FloatingHuddleCard and PopoverMenu. The menu is portaled, but its clicks used to bubble to the row behind and open
 * the member's profile (owner, 2026-12-23).
 */
vi.mock('./VideoTile', () => ({
    usePersistentVolume: () => React.useState(1),
    usePersistentNsEnabled: () => React.useState(false),
}));
vi.mock('../EncryptedAvatar', () => ({ EncryptedAvatar: () => null }));
vi.mock('../server/HuddleButton', () => ({ HuddleButton: (p: { children?: React.ReactNode }) => React.createElement('div', null, p.children) }));
vi.mock('../server/HuddleCallCard', () => ({ HuddleCallCard: () => null }));
vi.mock('../../utils/secureLocalStore', () => ({ default: { getItem: () => null, setItem: () => {}, removeItem: () => {} } }));

import { FloatingHuddleCard } from './FloatingHuddleCard';
import { ProfileOpenContext } from '../../contexts/ProfileOpenContext';
import { CallServerCtx } from '../../contexts/CallServerCtx';

const openProfile = vi.fn();
const disconnectMember = vi.fn(async () => {});
let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
    openProfile.mockClear();
    disconnectMember.mockClear();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => {
        root.render(
            React.createElement(ProfileOpenContext.Provider, { value: openProfile },
                React.createElement(CallServerCtx.Provider, {
                    value: { serverId: 's', canChangeOwnNick: true, canManageNick: false, canManageCallMembers: true, disconnectMember },
                },
                React.createElement(FloatingHuddleCard, {
                    channelName: 'Lounge', iconName: null, iconEmoji: null, maxCalls: null, callId: 'c', callName: 'Call',
                    participantIds: ['me', 'them'], canRename: false, token: 't', userId: 'me', myUsername: 'Me',
                    myAvatarUrl: null, friendNameMap: { them: { username: 'Them', avatar_url: null } },
                    expanded: true, onToggleExpanded: () => {},
                }))),
        );
    });
});

afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
});

const row = (name: string) => [...host.querySelectorAll('span')].find(s => s.textContent === name)!.parentElement!;
const item = (label: string) => [...document.querySelectorAll<HTMLElement>('[role^="menuitem"], button')].find(e => e.textContent?.trim() === label)!;
const fire = (el: Element, type: string) => act(async () => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })); });

describe('call member menu while viewing another server', () => {
    it('using the menu never opens the profile, and Disconnect goes through', async () => {
        await fire(row('Them'), 'contextmenu');
        const menu = document.querySelector('.ctxm')!;
        expect(menu).toBeTruthy();
        await fire(menu, 'click');                 // slider / padding
        await fire(item('Mute'), 'click');
        await fire(item('Disconnect'), 'click');   // asks first
        await fire(item('Disconnect'), 'click');   // confirm
        expect(disconnectMember).toHaveBeenCalledWith('them');
        expect(openProfile).not.toHaveBeenCalled();
    });

    it('a plain click on the row still opens the profile', async () => {
        await fire(row('Them'), 'click');
        expect(openProfile).toHaveBeenCalledTimes(1);
    });

    it('Change Nickname on your own row opens the editor once, not overridden by the row', async () => {
        await fire(row('Me (you)'), 'contextmenu');
        await fire(item('Change Nickname'), 'click');
        await act(async () => { await new Promise(r => setTimeout(r, 400)); }); // the menu flashes the row, then acts
        expect(openProfile).toHaveBeenCalledTimes(1);
        expect(openProfile.mock.calls[0][2]).toMatchObject({ autoEditNickname: true });
    });
});
