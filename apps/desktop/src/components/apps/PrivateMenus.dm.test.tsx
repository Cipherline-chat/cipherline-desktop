// @vitest-environment jsdom
/** A private reply's people menu in a bot's direct message, which has no server (bot platform report B28). */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { AppPrivateRows } from './AppMessageRow';
import { botDmDirectory, publishPickerDirectory } from '../../utils/apps/pickerDirectory';
import type { PrivateItem } from './useApps';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const people = { kind: 'select', selectType: 5, customId: 'p', min: 1, max: 1, disabled: false, placeholder: 'People', options: [], defaults: [], channelTypes: [] };
const body = { v2: false, content: '', embeds: [], components: [{ kind: 'row', children: [people] }], images: [], files: [], dropped: 0 };
const ID = '11111111-2222-4333-8444-555555555555';
const item = {
    id: ID, at: 1,
    reply: { id: ID, interactionId: '1', guildId: null, appId: 'a', appName: 'Try', channelId: 'dm1', label: null, body, at: 1, state: 'shown' },
} as unknown as PrivateItem;

let root: Root | null = null;
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = ''; publishPickerDirectory('dm1', null); });

describe('private reply menus in a bot direct message', () => {
    it('lists the member and the bot instead of loading forever', async () => {
        publishPickerDirectory('dm1', botDmDirectory('dm1', { id: 'u1', name: 'sam' }, { id: 'b1', name: 'Try' }));
        const host = document.body.appendChild(document.createElement('div'));
        root = createRoot(host);
        await act(async () => { root!.render(<AppPrivateRows items={[item]} channelId="dm1" />); });
        await act(async () => { (document.querySelector('.app-pick-trigger') as HTMLElement).click(); });
        const options = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
        expect(options.join(' ')).toContain('sam');
        expect(options.join(' ')).toContain('Try');
        expect(document.body.textContent).not.toContain('Loading');
    });
});
