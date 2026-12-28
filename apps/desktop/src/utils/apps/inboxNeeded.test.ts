import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ ensureInbox: vi.fn(), get: vi.fn(), usable: vi.fn(() => true) }));
vi.mock('./appsClient', () => ({ ensureInbox: h.ensureInbox, appsUsable: h.usable }));
vi.mock('axios', () => ({ default: { get: h.get } }));
vi.mock('../apiPath', () => ({ apiUrl: (s: TemplateStringsArray, ...v: string[]) => String.raw({ raw: s }, ...v) }));

import { answerInboxNeeded, type InboxNeededDeps } from './inboxNeeded';

const ev = { server_id: '11111111-1111-1111-1111-111111111111', channel_id: '22222222-2222-2222-2222-222222222222', kind: 'text' };
const deps = (over: Partial<InboxNeededDeps> = {}): InboxNeededDeps => ({ token: 't', isOwner: () => true, ageGated: () => false, bootstrap: vi.fn(async () => {}), ...over });
const noWait = async () => {};

describe('answerInboxNeeded', () => {
    beforeEach(() => { h.ensureInbox.mockReset().mockResolvedValue(null); h.get.mockReset().mockResolvedValue({ data: { epoch: 0 } }); });

    it('publishes and stops when this device holds the key', async () => {
        h.ensureInbox.mockResolvedValue({ scope: 'channel', epoch: 1 });
        const d = deps();
        await answerInboxNeeded(ev, d, noWait);
        expect(d.bootstrap).not.toHaveBeenCalled();
        expect(h.get).not.toHaveBeenCalled();
    });

    it('makes the first key of a channel nobody ever keyed', async () => {
        const d = deps();
        await answerInboxNeeded(ev, d, noWait);
        expect(d.bootstrap).toHaveBeenCalledWith(ev);
    });

    it('never makes a key when one exists somewhere', async () => {
        h.get.mockResolvedValue({ data: { epoch: 2 } });
        const d = deps();
        await answerInboxNeeded(ev, d, noWait);
        expect(d.bootstrap).not.toHaveBeenCalled();
    });

    it('a member who is not the owner waits and stands down when someone else made the key', async () => {
        h.get.mockResolvedValueOnce({ data: { epoch: 0 } }).mockResolvedValueOnce({ data: { epoch: 1 } });
        const d = deps({ isOwner: () => false });
        await answerInboxNeeded(ev, d, noWait);
        expect(d.bootstrap).not.toHaveBeenCalled();
    });

    it('ignores a malformed event and an age-gated channel', async () => {
        await answerInboxNeeded({ ...ev, channel_id: '../x' }, deps(), noWait);
        await answerInboxNeeded(ev, deps({ ageGated: () => true }), noWait);
        expect(h.ensureInbox).not.toHaveBeenCalled();
    });
});
