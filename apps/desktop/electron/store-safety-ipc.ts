/**
 * The page's side of store-safety.ts. Sender checks are applied to every
 * channel by ipc-guard.ts; what a page may SAY is checked here, and nothing
 * takes a path from it.
 */
import type { LoadStatus, StoreSafety } from './store-safety';

const STATUSES: ReadonlySet<string> = new Set<LoadStatus>(['ok', 'partial', 'locked', 'unread', 'account_unread']);

/** What the page reports about its load, or null when it is not that. */
export function parseLoadReport(v: unknown): { status: LoadStatus; records: number } | null {
    if (typeof v !== 'object' || v === null) return null;
    const { status, records } = v as { status?: unknown; records?: unknown };
    if (typeof status !== 'string' || !STATUSES.has(status)) return null;
    if (typeof records !== 'number' || !Number.isSafeInteger(records) || records < 0) return null;
    return { status: status as LoadStatus, records };
}

export interface StoreSafetyIpcDeps {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => void;
    safety: () => StoreSafety;
    /** Show a folder in the system's file manager. */
    showFolder: (dir: string) => void;
}

export function registerStoreSafetyIpc({ handle, safety, showFolder }: StoreSafetyIpcDeps): void {
    handle('store-safety:info', async () => { await safety().prepare(); return safety().info(); });
    handle('store-safety:opened', (_e, created) => safety().opened(created === true));
    handle('store-safety:loaded', (_e, report) => {
        const r = parseLoadReport(report);
        return r ? safety().loaded(r) : 'ok';
    });
    handle('store-safety:retry', () => safety().retry());
    handle('store-safety:accept', () => safety().accept());
    handle('store-safety:seen-notice', () => safety().seenNotice());
    handle('store-safety:release-hold', () => safety().releaseHold());
    handle('store-safety:forget', () => safety().forget());
    handle('store-safety:show-folder', () => { showFolder(safety().folderPath()); });
}
