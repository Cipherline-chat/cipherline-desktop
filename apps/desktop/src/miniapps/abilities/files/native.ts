/** The preload's file bridge (contract §32). Absent in the website and on hosts without it: then nothing is announced. */
import type { TransferView } from '../../../../electron/miniapps/files/types';
import { MiniappError, type MiniappErrorCode } from '../../contract';

export type { TransferView };
export interface FrameRef { owner: string; release_id: string; install_id: string }
export interface PickedInfo { h: string; name: string; size: number; mime: string }

type Answer = { ok: true; value: unknown } | { ok: false; code: string; message: string };
export interface NativeFiles {
    files(op: string, args?: unknown): Promise<Answer>;
    filesTakeDrop(frame: FrameRef): Promise<Answer>;
    /** false = this host cannot take a drop for an app: the drop zone says to use the button. */
    fileDrop?: boolean;
    /** `files.saveMany`. Only a host that has it offers it. */
    filesMany?(op: string, args?: unknown): Promise<Answer>;
    onTransfer(cb: (t: TransferView) => void): () => void;
}

export function nativeFiles(): NativeFiles | null {
    const raw = typeof window === 'undefined' ? undefined : ((window.electronAPI as unknown as { miniapps?: Partial<NativeFiles> } | undefined)?.miniapps);
    return raw?.files && raw.filesTakeDrop && raw.onTransfer ? raw as NativeFiles : null;
}

export function unwrap<T>(r: Answer): T {
    if (r.ok) return r.value as T;
    throw new MiniappError((r.code === 'MINIAPP_BAD_INPUT' ? 'MINIAPP_BAD_REQUEST' : r.code) as MiniappErrorCode, r.message);
}

export async function callFiles<T>(op: string, args?: unknown): Promise<T> {
    const n = nativeFiles();
    if (!n) throw new MiniappError('MINIAPP_UNSUPPORTED', 'files are not available here', 'not_here');
    return unwrap<T>(await n.files(op, args));
}

export async function callMany<T>(op: string, args?: unknown): Promise<T> {
    const n = nativeFiles();
    if (!n?.filesMany) throw new MiniappError('MINIAPP_UNSUPPORTED', 'saving several files is not available here', 'old_version');
    return unwrap<T>(await n.filesMany(op, args));
}
