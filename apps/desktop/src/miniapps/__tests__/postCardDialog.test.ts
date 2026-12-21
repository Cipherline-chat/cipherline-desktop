// "Post in" (contract §9.5): the app's own chat first, then text channels this member can see and send in.
import { describe, expect, it } from 'vitest';
import { Permissions } from '@cipherline/shared';
import { cardTargets, closeCardDialog, currentCardDialog, dropCardDialogOf, openCardDialog } from '../cards/postDialogState';

const ch = (id: string, kind: string, position: number, perms?: bigint, server = 's1') => ({
    channel_id: id, server_id: server, kind: kind as 'text', name: id, topic: null, position, parent_category_id: null,
    ...(perms === undefined ? {} : { my_permissions: String(perms) }),
});
const SEE_SEND = Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES;

describe('cardTargets', () => {
    it('puts the app channel first and keeps only text channels of this server the member can see and send in', () => {
        const all = [
            ch('general', 'text', 2, SEE_SEND), ch('news', 'text', 1, Permissions.VIEW_CHANNEL), ch('hidden', 'text', 0, 0n),
            ch('voice', 'voice', 3, SEE_SEND), ch('app', 'app', 9, SEE_SEND), ch('old', 'text', 4), ch('other', 'text', 0, SEE_SEND, 's2'),
            ch('admin-only', 'text', 5, Permissions.ADMINISTRATOR),
        ];
        expect(cardTargets(all, 's1', 'app', 'Forms').map(x => x.id)).toEqual(['app', 'general', 'old', 'admin-only']);
        expect(cardTargets(all, 's1', 'app', 'Forms')[0]).toEqual({ id: 'app', name: 'app', app: true });
    });
    it('names the app channel after the app when the list does not have it yet', () => {
        expect(cardTargets([], 's1', 'app', 'Forms')).toEqual([{ id: 'app', name: 'Forms', app: true }]);
    });
});

describe('one dialog at a time', () => {
    it('refuses a second while one is open, and an app that goes takes its dialog with it', async () => {
        const owner = {};
        const d = { serverId: 's', appChannelId: 'a', appName: 'A', card: {} as never, link: null, owner };
        await openCardDialog(d);
        await expect(openCardDialog({ ...d, owner: {} })).rejects.toMatchObject({ code: 'MINIAPP_RATE_LIMITED' });
        dropCardDialogOf({});
        expect(currentCardDialog()).toBe(d);
        dropCardDialogOf(owner);
        expect(currentCardDialog()).toBeNull();
        await openCardDialog(d);
        closeCardDialog();
        expect(currentCardDialog()).toBeNull();
    });
});
