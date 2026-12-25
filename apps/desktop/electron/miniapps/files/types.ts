/** What the main process tells the window about a transfer (contract §32). Shared with the renderer by type only. */
export type TransferState = 'running' | 'done' | 'failed' | 'canceled';
/** Why one failed; the window puts it in plain words. */
export type TransferFail =
    | 'connection' | 'stalled' | 'status' | 'redirect' | 'not_approved' | 'too_large' | 'no_space'
    | 'length' | 'encoding' | 'changed' | 'disk';

export interface TransferView {
    id: string;
    installId: string;
    appName: string;
    name: string;
    direction: 'up' | 'down';
    /** The site the bytes go to or come from. */
    site: string;
    state: TransferState;
    /** No answer from the site yet. */
    waiting: boolean;
    done: number;
    total: number | null;
    status?: number;
    body?: string;
    fail?: TransferFail;
    resumable: boolean;
    /** The member said it may go on when the app is closed. */
    keep: boolean;
}
