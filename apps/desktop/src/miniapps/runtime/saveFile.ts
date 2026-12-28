/**
 * `ui.saveFile` (contract §9.8): an app offers plain data, the member picks the place in the system's own dialog. The router
 * asks for a click first and checks kind and size; the name is made safe here, and the app learns "saved" or not, never where.
 *
 * It writes the way every app file is written (`abilities/files/save.ts`, marked as from the internet). Only a host without
 * the file bridge uses its plain save dialog, and only ever for these data kinds, with their own endings.
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappError } from '../contract';
import type { Handler } from '../bridge/router';
import { nativeFiles } from '../abilities/files/native';
import type { SaveFrom } from '../abilities/files/save';

type SaveAs = NonNullable<Window['electronAPI']>['saveFileAs'];
const saveAs = (): SaveAs | undefined => (typeof window === 'undefined' ? undefined : window.electronAPI?.saveFileAs);

/** The website has no such dialog, so it does not announce the feature. */
export const saveFileFeature = (): string[] => (saveAs() ? ['ui.saveFile'] : []);

let open = false;
/** `from`: the open frame the file comes from. */
export const saveFileHandlers = (from: SaveFrom): Record<string, Handler> => ({
    'ui.saveFile': async p => {
        const save = saveAs();
        if (!save) throw new MiniappError('MINIAPP_UNSUPPORTED', 'saving files is not possible here', 'not_here');
        if (open) throw new MiniappError('MINIAPP_RATE_LIMITED', 'a save window is already open');
        const mime = p.mime as Miniapps.SaveFileMime;
        const raw = p.bytes as ArrayBuffer | ArrayBufferView;
        const data = ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw);
        open = true;
        try {
            const ext = Miniapps.SAVE_FILE_KINDS[mime];
            const name = Miniapps.saveFileName(p.name as string, mime);
            if (nativeFiles()) return { saved: await (await import('../abilities/files/save')).saveFromApp(from, name, data) };
            const r = await save({ defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }, data);
            return { saved: !r.canceled };
        } catch {
            throw new MiniappError('MINIAPP_INTERNAL', 'the file could not be saved');
        } finally { open = false; }
    },
});
