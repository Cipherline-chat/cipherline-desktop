import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivationTracker } from '../bridge/limits';
import { createBridgeRouter } from '../bridge/router';
import { saveFileFeature, saveFileHandlers } from '../runtime/saveFile';

const bytes = new TextEncoder().encode('a,b').buffer;
const win = globalThis as unknown as { window?: { electronAPI?: { saveFileAs?: unknown; miniapps?: unknown } } };
const real = win.window;
const withDialog = (saveFileAs: unknown) => { win.window = { electronAPI: { saveFileAs } }; return saveFileAs as ReturnType<typeof vi.fn>; };
afterEach(() => { win.window = real; });
const router = (clicked: boolean) => {
    const activation = new ActivationTracker();
    if (clicked) activation.note(1_000);
    return createBridgeRouter({ capabilities: [], handlers: saveFileHandlers({ releaseId: 'r', installId: 'i', appName: 'App' }), stripKeyFragments: async v => v, now: () => 1_500, activation });
};
const ask = (r: ReturnType<typeof router>, p: object = {}, id = 1) => r.handle({ v: 1, id, m: 'ui.saveFile', p: { name: '../Answers.exe', mime: 'text/csv', bytes, ...p } }) as Promise<{ ok: boolean; r?: unknown; e?: { code: string } }>;

describe('ui.saveFile on the desktop (contract §9.8)', () => {
    it('opens the system dialog with a safe name and tells the app only that it was saved', async () => {
        const save = withDialog(vi.fn(async () => ({ canceled: false, filePath: 'C:\\Users\\me\\Answers.csv' })));
        expect(await ask(router(true))).toMatchObject({ ok: true, r: { saved: true } });
        expect(JSON.stringify(await ask(router(true)))).not.toContain('Users');
        const [opts, data] = save.mock.calls[0] as unknown as [{ defaultPath: string; filters: unknown }, Uint8Array];
        expect(opts.defaultPath).toBe('Answers.exe.csv');
        expect(opts.filters).toEqual([{ name: 'CSV', extensions: ['csv'] }]);
        expect(new TextDecoder().decode(data)).toBe('a,b');
    });
    it('needs a click, used up by the call', async () => {
        const save = withDialog(vi.fn(async () => ({ canceled: true })));
        expect(await ask(router(false))).toMatchObject({ ok: false, e: { code: 'MINIAPP_NOT_ALLOWED' } });
        expect(save).not.toHaveBeenCalled();
        const r = router(true);
        expect(await ask(r)).toMatchObject({ ok: true, r: { saved: false } });
        expect(await ask(r, {}, 2)).toMatchObject({ ok: false, e: { code: 'MINIAPP_NOT_ALLOWED' } });
    });
    it('refuses anything but plain data before a dialog opens', async () => {
        const save = withDialog(vi.fn());
        for (const p of [{ mime: 'text/html' }, { mime: 'application/octet-stream' }, { bytes: 'x' }, { path: '/tmp/x' }]) expect(await ask(router(true), p)).toMatchObject({ ok: false, e: { code: 'MINIAPP_BAD_REQUEST' } });
        expect(save).not.toHaveBeenCalled();
    });
    it('one dialog at a time; a failed write is an error, and the next try works', async () => {
        let done: (v: unknown) => void = () => undefined;
        const save = withDialog(vi.fn(() => new Promise(r => { done = r; })));
        const first = ask(router(true));
        await vi.waitFor(() => expect(save).toHaveBeenCalled());
        expect(await ask(router(true))).toMatchObject({ ok: false, e: { code: 'MINIAPP_RATE_LIMITED' } });
        done({ canceled: false });
        expect(await first).toMatchObject({ ok: true });
        withDialog(vi.fn(async () => { throw new Error('EACCES C:\\secret'); }));
        const bad = await ask(router(true));
        expect(bad).toMatchObject({ ok: false, e: { code: 'MINIAPP_INTERNAL' } });
        expect(JSON.stringify(bad)).not.toContain('secret');
    });
    it('takes the one route of app files where the host has it: its own window, written and marked by the main process', async () => {
        const old = withDialog(vi.fn());
        const files = vi.fn(async (op: string) => ({ ok: true, value: op === 'save-pick' ? { ticket: 't', name: 'Answers.exe.csv' } : true }));
        win.window = { electronAPI: { saveFileAs: old, miniapps: { files, filesTakeDrop: vi.fn(), onTransfer: vi.fn() } } };
        expect(await ask(router(true))).toMatchObject({ ok: true, r: { saved: true } });
        expect(files.mock.calls.map(([op]) => op)).toEqual(['save-pick', 'save-bytes']);
        expect(old).not.toHaveBeenCalled();
    });
    it('is announced only where the dialog exists', () => {
        win.window = {};
        expect(saveFileFeature()).toEqual([]);
        withDialog(vi.fn());
        expect(saveFileFeature()).toEqual(['ui.saveFile']);
    });
});
