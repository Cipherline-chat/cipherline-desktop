import { describe, expect, it, vi } from 'vitest';
import { parseLoadReport, registerStoreSafetyIpc } from './store-safety-ipc';
import type { StoreSafety } from './store-safety';

describe('store-safety channels', () => {
    it('takes only a load report that is one', () => {
        expect(parseLoadReport({ status: 'ok', records: 3, extra: 1 })).toEqual({ status: 'ok', records: 3 });
        for (const bad of [null, undefined, 'ok', 5, [], {}, { status: 'ok' }, { status: 'fine', records: 1 }, { status: 'ok', records: -1 }, { status: 'ok', records: 1.5 }, { status: 'ok', records: '1' }, { status: 'ok', records: NaN }, { status: ['ok'], records: 1 }]) {
            expect(parseLoadReport(bad), JSON.stringify(bad)).toBeNull();
        }
    });

    it('passes on nothing a page made up, and no path', async () => {
        const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
        const safety = { opened: vi.fn(async () => 'ok'), loaded: vi.fn(async () => 'ok'), folderPath: () => '/the/folder' };
        const showFolder = vi.fn();
        registerStoreSafetyIpc({ handle: (c, fn) => { handlers.set(c, fn); }, safety: () => safety as unknown as StoreSafety, showFolder });
        await handlers.get('store-safety:opened')!({}, 'yes');
        expect(safety.opened).toHaveBeenLastCalledWith(false);
        expect(await handlers.get('store-safety:loaded')!({}, { status: 'ok', records: 'many' })).toBe('ok');
        expect(safety.loaded).not.toHaveBeenCalled();
        await handlers.get('store-safety:show-folder')!({}, '/etc');
        expect(showFolder.mock.calls).toEqual([['/the/folder']]);
        expect([...handlers.keys()].every(c => c.startsWith('store-safety:'))).toBe(true);
    });
});
