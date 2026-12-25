/**
 * The ONE way an app writes a file it has the bytes of (`files.save`, `helper.saveFile`, `ui.saveFile`): the name is
 * cleaned, a file that can run is warned about, the member picks the place in the system's window, and the main process
 * writes it and marks it as from the internet. (`net.download` and `files.saveMany` share the warning, the names and the
 * mark, in their own shapes.)
 */
import { Miniapps } from '@cipherline/shared';
import { isExecutableFilename } from '../../../utils/fileSafety';
import { callFiles, type FrameRef } from './native';
import { confirmAppSave } from './warn';

/** The warning, the save dialog, and the warning again if the member typed an ending that runs. Null = they said no. */
export async function savePlace(frame: FrameRef, app: string, wish: string, extra: object = {}): Promise<string | null> {
    const name = Miniapps.cleanSaveName(wish);
    if (!(await confirmAppSave(name, app))) return null;
    const at = await callFiles<{ ticket: string; name: string } | null>('save-pick', { frame, name, ...extra });
    if (!at) return null;
    if (!isExecutableFilename(name) && !(await confirmAppSave(at.name, app))) {
        await callFiles('save-drop', { ticket: at.ticket });
        return null;
    }
    return at.ticket;
}

export interface SaveFrom { releaseId: string; installId: string; appName: string }

let saves = 0;

/** False: the member said no. */
export async function saveFromApp(from: SaveFrom, name: string, bytes: Uint8Array): Promise<boolean> {
    const frame: FrameRef = { owner: `save-${++saves}`, release_id: from.releaseId, install_id: from.installId };
    const ticket = await savePlace(frame, from.appName, name);
    if (!ticket) return false;
    if (bytes.byteLength <= Miniapps.FilesLimits.FILES_SAVE_BYTES) {
        await callFiles('save-bytes', { frame, ticket, bytes });
        return true;
    }
    const step = Miniapps.FilesLimits.FILES_READ_BYTES;
    for (let at = 0; at < bytes.byteLength; at += step) {
        // `slice`, so that each message carries its own piece and not the whole file.
        await callFiles('save-part', { frame, ticket, at, bytes: bytes.slice(at, at + step), last: at + step >= bytes.byteLength });
    }
    return true;
}
