/**
 * `ui.saveFile` (contract §9.8): an app offers plain data, the member picks the place in the system's own dialog. The router
 * asks for a click first and checks kind and size; the name is made safe here, and the app learns "saved" or not, never where.
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappError } from '../contract';
import type { Handler } from '../bridge/router';

type SaveAs = NonNullable<Window['electronAPI']>['saveFileAs'];
const saveAs = (): SaveAs | undefined => (typeof window === 'undefined' ? undefined : window.electronAPI?.saveFileAs);

/** The website has no such dialog, so it does not announce the feature. */
export const saveFileFeature = (): string[] => (saveAs() ? ['ui.saveFile'] : []);

let open = false;
export const saveFileHandlers: Record<string, Handler> = {
    'ui.saveFile': async p => {
        const save = saveAs();
        if (!save) throw new MiniappError('MINIAPP_UNSUPPORTED', 'saving files is not possible here');
        if (open) throw new MiniappError('MINIAPP_RATE_LIMITED', 'a save window is already open');
        const mime = p.mime as Miniapps.SaveFileMime;
        const raw = p.bytes as ArrayBuffer | ArrayBufferView;
        const data = ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw);
        open = true;
        try {
            const ext = Miniapps.SAVE_FILE_KINDS[mime];
            const r = await save({ defaultPath: Miniapps.saveFileName(p.name as string, mime), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }, data);
            return { saved: !r.canceled };
        } catch {
            throw new MiniappError('MINIAPP_INTERNAL', 'the file could not be saved');
        } finally { open = false; }
    },
};
