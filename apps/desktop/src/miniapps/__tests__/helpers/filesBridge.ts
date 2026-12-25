/**
 * The desktop's file bridge (§32) for tests that run the real renderer host: the REAL main-process IPC and engine,
 * with a picker and a save window that answer by themselves, and no network (every site "is not reachable").
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { currentMany, subscribeMany } from '../../abilities/files/many';
import { closeShare, currentShare, subscribeShare } from '../../abilities/files/share';

// The main-process modules, loaded by glob so the renderer's type check does not follow them into `electron/`
// (that project has its own settings).
const main = import.meta.glob<Record<string, any>>('../../../../electron/miniapps/files/{ipc,transfer}.ts', { eager: true });
const { registerFilesIpc } = main['../../../../electron/miniapps/files/ipc.ts'];
const { realTransferDeps } = main['../../../../electron/miniapps/files/transfer.ts'];

export function installFilesBridge(manifest: object): () => void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-bridge-'));
    const picked = path.join(dir, 'notes.txt');
    fs.writeFileSync(picked, 'hello\n');
    const handlers = new Map<string, (e: unknown, a: unknown) => unknown>();
    const listeners = new Set<(v: unknown) => void>();
    const sender = Object.assign(new EventEmitter(), { id: 1, send: (_c: string, v: unknown) => { for (const l of listeners) l(v); } });
    const rec = { release_id: 'test', manifest } as any;
    registerFilesIpc({ handle: (c: string, f: unknown) => handlers.set(c, f as never) }, {
        releaseFor: () => rec,
        isRevoked: () => false,
        showOpen: async () => [picked],
        showSave: async (_s: unknown, o: { name: string }) => path.join(dir, `saved-${o.name}`),
        showFolder: async () => dir,
        transfer: { ...realTransferDeps(async () => {}), guard: async () => { throw new Error('no network in tests'); } },
    });
    const invoke = (channel: string, arg: unknown) => Promise.resolve(handlers.get(channel)!({ sender }, arg));
    // The renderer reads a few other things from `window` once it exists.
    vi.stubGlobal('window', {
        crypto: globalThis.crypto,
        btoa: globalThis.btoa,
        atob: globalThis.atob,
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
        addEventListener: () => {},
        removeEventListener: () => {},
        electronAPI: {
            miniapps: {
                files: (op: string, args?: unknown) => invoke('miniapps:files', { op, args }),
                filesMany: (op: string, args?: unknown) => invoke('miniapps:files-many', { op, args }),
                filesTakeDrop: (frame: unknown) => invoke('miniapps:files-drop', { frame, paths: [] }),
                onTransfer: (cb: (v: unknown) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
            },
        },
    });
    // Nobody is there to choose a chat: the share window closes by itself.
    const offShare = subscribeShare(() => { if (currentShare()) queueMicrotask(closeShare); });
    // And the question about several files is answered yes.
    const offMany = subscribeMany(() => { const v = currentMany(); if (v?.phase === 'ask') queueMicrotask(() => v.answer(true)); });
    return () => { offShare(); offMany(); vi.unstubAllGlobals(); fs.rmSync(dir, { recursive: true, force: true }); };
}
