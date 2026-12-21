import { describe, expect, it, vi } from 'vitest';
import { watchReconnect, type ReconnectDeps } from '../sync/reconnect';

const setup = (capabilities: string[], live = () => true) => {
    const target = new EventTarget();
    const d = {
        live, capabilities,
        loadState: vi.fn(async () => ({ events: [] })), reset: vi.fn(), catchUp: vi.fn(async () => undefined),
    } satisfies ReconnectDeps;
    const off = watchReconnect(target, d);
    const reconnect = async () => { target.dispatchEvent(new Event('cipherline:ws-connected')); await new Promise((r) => setTimeout(r, 0)); };
    return { d, off, reconnect };
};

describe('after the socket comes back', () => {
    it('tells an app with topics or an inbox to read again', async () => {
        for (const cap of ['topics', 'inbox']) {
            const { d, reconnect } = setup([cap]);
            await reconnect();
            expect(d.reset).toHaveBeenCalledWith({ events: [] });
            expect(d.catchUp).not.toHaveBeenCalled();
        }
    });

    it('only catches the session log up for other apps', async () => {
        const { d, reconnect } = setup(['files']);
        await reconnect();
        expect(d.catchUp).toHaveBeenCalledTimes(1);
        expect(d.loadState).not.toHaveBeenCalled();
    });

    it('does nothing for a window that is not up, or closed', async () => {
        const down = setup(['topics'], () => false);
        await down.reconnect();
        expect(down.d.loadState).not.toHaveBeenCalled();
        const closed = setup(['topics']);
        closed.off();
        await closed.reconnect();
        expect(closed.d.loadState).not.toHaveBeenCalled();
    });
});
