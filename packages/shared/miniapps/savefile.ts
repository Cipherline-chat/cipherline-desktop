import { MiniappLimits } from './limits';

/**
 * Saving a file to the member's own computer (contract §9.8). Only plain data that no system runs when it is opened, and
 * the ending always follows from the kind: an app cannot hand somebody a program, or data dressed up as one.
 */
export const SAVE_FILE_KINDS = { 'text/csv': 'csv', 'text/plain': 'txt', 'application/json': 'json', 'text/calendar': 'ics' } as const;
export type SaveFileMime = keyof typeof SAVE_FILE_KINDS;

// Control characters, invisible marks and the ones that turn writing around ("gpj.exe" read backwards).
const HIDDEN_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const DEVICE_RE = /^(con|prn|aux|nul|com\d|lpt\d)$/i; // names Windows keeps for itself

/** The name the host suggests in the save dialog: the app's wish, made safe on every system, with the one right ending. */
export function saveFileName(wish: string, mime: SaveFileMime): string {
    const ext = SAVE_FILE_KINDS[mime];
    let base = wish.normalize('NFC').replace(HIDDEN_RE, '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (base.toLowerCase().endsWith(`.${ext}`)) base = base.slice(0, -ext.length - 1);
    base = [...base.replace(/^[.\s]+|[.\s]+$/g, '')].slice(0, MiniappLimits.SAVE_FILE_NAME).join('').trim();
    if (!base || DEVICE_RE.test(base.split('.')[0].trim())) base = `file ${base}`.trim();
    return `${base}.${ext}`;
}
