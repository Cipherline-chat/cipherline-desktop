import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveFromApp } from '../files/save';

const from = { releaseId: 'r', installId: 'i', appName: 'App' };
const win = globalThis as unknown as { window?: unknown };
const real = win.window;
afterEach(() => { win.window = real; });

/** The main process as the renderer sees it. */
function bridge() {
    const files = vi.fn(async (op: string, _args: Record<string, unknown>) => ({ ok: true, value: op === 'save-pick' ? { ticket: 't', name: 'x' } : true }));
    win.window = { electronAPI: { miniapps: { files, filesTakeDrop: vi.fn(), onTransfer: vi.fn() } } };
    return files;
}

describe('a file from a helper is saved like every file of an app', () => {
    it('cleans the name before the system window sees it', async () => {
        const files = bridge();
        expect(await saveFromApp(from, '../../a\u202etxt.dat', new Uint8Array(3))).toBe(true);
        expect(files.mock.calls.map(([op]) => op)).toEqual(['save-pick', 'save-bytes']);
        expect(files.mock.calls[0]![1].name).toBe('atxt.dat');
    });

    it('sends a large one in pieces', async () => {
        const files = bridge();
        const size = 101 * 1024 * 1024;
        await saveFromApp(from, 'big.dat', new Uint8Array(size));
        const parts = files.mock.calls.filter(([op]) => op === 'save-part').map(([, a]) => a as { at: number; bytes: Uint8Array; last: boolean });
        expect(parts.reduce((n, p) => n + p.bytes.byteLength, 0)).toBe(size);
        expect(parts.map((p) => p.last).filter(Boolean)).toHaveLength(1);
        expect(parts.at(-1)!.last).toBe(true);
    });
});
