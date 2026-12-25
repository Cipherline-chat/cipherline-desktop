/**
 * Settings → Storage → "Where your data is kept": renderer-side types and the
 * words the card and dialogs show. Main-process side:
 * electron/storage-location-ipc.ts; design: docs/plans/desktop-storage-location.md.
 *
 * Shapes are restated here (not imported from electron/) so the renderer does
 * not pull main-process modules into its graph.
 */

export type StorageLocationKind = 'local' | 'network' | 'removable' | 'unknown';
export type StorageKeyProtection = 'os_keystore' | 'obfuscated' | 'plaintext' | 'unknown';

export interface StorageLocationInfo {
    current: string;
    defaultDir: string;
    isDefault: boolean;
    kind: StorageLocationKind;
    fsType: string | null;
    reachable: boolean;
    keyProtection: StorageKeyProtection;
    sizeBytes: number | null;
}

export type StoragePreflightProblem =
    | 'not-absolute' | 'same-as-current' | 'inside-current' | 'contains-current' | 'inside-bootstrap'
    | 'not-empty' | 'not-writable' | 'no-space' | 'weak-key-network' | 'already-default';

export interface StoragePreflight {
    token: string | null;
    picked: string | null;
    target: string;
    toDefault: boolean;
    problem: StoragePreflightProblem | null;
    kind: StorageLocationKind;
    fsType: string | null;
    writeMBps: number | null;
    slow: boolean;
    neededBytes: number;
    freeBytes: number | null;
    keyProtection: StorageKeyProtection;
}

export interface StorageStatusEvent {
    reachable: boolean;
    check: 'ok' | 'missing-dir' | 'missing-marker' | 'other-store' | 'error' | 'timeout';
}

export interface StorageAttachPreflight {
    token: string | null;
    dir: string;
    problem: 'no-data' | 'already-open' | 'inside-bootstrap' | 'newer-app' | 'not-empty' | null;
    /** The folder has to be converted now and this computer can't unlock it: ask for the recovery key first. */
    needsKey?: boolean;
}

export interface StorageLocationApi {
    /** Restore from an existing data folder. Absent on hosts without it. */
    attachChoose?: () => Promise<StorageAttachPreflight | null>;
    attachConfirm?: (token: string, recoveryKey?: string) => Promise<{ ok: boolean; reason?: 'wrong-key' | 'failed' | 'expired' }>;
    /** Stop using a chosen folder and go back to the default one (nothing is deleted). */
    detach?: () => Promise<{ ok: boolean }>;
    get: () => Promise<StorageLocationInfo>;
    choose: () => Promise<StoragePreflight | null>;
    preflightDefault: () => Promise<StoragePreflight>;
    startMove: (token: string) => Promise<{ ok: boolean }>;
    recheck: () => Promise<StorageStatusEvent>;
    restart: () => Promise<void>;
    onStatus: (cb: (e: StorageStatusEvent) => void) => () => void;
    /** The app did not quit after "Restart and move" (a quit guard cancelled it); nothing was moved. */
    onMoveAborted?: (cb: () => void) => () => void;
}

/** The bridge, or null outside Electron (website, tests). */
export function storageLocationApi(): StorageLocationApi | null {
    if (typeof window === 'undefined') return null;
    return window.electronAPI?.storageLocation ?? null;
}

export function formatBytes(n: number | null | undefined): string {
    if (n == null || !Number.isFinite(n) || n < 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

/** Why a chosen folder can't be used, in plain words. */
export function preflightProblemText(p: StoragePreflightProblem, pf?: Pick<StoragePreflight, 'neededBytes' | 'freeBytes'>): string {
    switch (p) {
        case 'not-absolute': return 'Pick a full folder path.';
        case 'same-as-current': return 'Your data is already in that folder.';
        case 'inside-current': return 'That folder is inside your current data folder. Pick a folder somewhere else.';
        case 'contains-current': return 'Your current data is inside that folder. Pick a different folder.';
        case 'inside-bootstrap': return 'That folder is part of Cipherline’s default data folder. To go back to the default, use “Move back to default”.';
        case 'not-empty': return 'That folder already has a “Cipherline” folder with files in it. Pick another folder, or empty it first.';
        case 'not-writable': return 'Cipherline can’t write to that folder. Check that the drive is connected and that you have permission.';
        case 'no-space': return pf
            ? `There isn’t enough free space there: about ${formatBytes(pf.neededBytes)} is needed and ${formatBytes(pf.freeBytes)} is free.`
            : 'There isn’t enough free space there.';
        case 'weak-key-network': return 'This computer has no secure keyring, so the key that unlocks your data would sit next to it on the share, readable by anyone who can open the share. Set up a keyring (GNOME Keyring or KWallet) first, or choose a drive on this computer.';
        case 'already-default': return 'Your data is already in the default folder.';
    }
}

export type PreflightWarning = 'network' | 'slow' | 'removable' | 'unknown-kind' | 'weak-key';

/** Warnings to show before a move that is allowed to go ahead. */
export function preflightWarnings(pf: StoragePreflight): PreflightWarning[] {
    if (pf.toDefault) return [];
    const out: PreflightWarning[] = [];
    if (pf.kind === 'network') out.push('network');
    if (pf.slow && pf.kind !== 'network') out.push('slow');
    if (pf.kind === 'removable') out.push('removable');
    if (pf.kind === 'unknown') out.push('unknown-kind');
    if (pf.keyProtection === 'obfuscated' || pf.keyProtection === 'plaintext') out.push('weak-key');
    return out;
}

export function warningText(w: PreflightWarning, pf: StoragePreflight): { title: string; body: string } {
    const speed = pf.writeMBps !== null ? ` Writing a test file there ran at about ${Math.max(1, Math.round(pf.writeMBps))} MB/s.` : '';
    switch (w) {
        case 'network': return {
            title: 'This is a network location',
            body: `${pf.fsType && !/network/i.test(pf.fsType) ? `It looks like a network share (${pf.fsType}). ` : ''}Cipherline reads and writes your history all the time, so a share can make the app slow to open and sluggish to use.${speed} If the share goes offline, Cipherline can’t save messages until it’s back, and won’t open until you reconnect it or choose another folder.`,
        };
        case 'slow': return {
            title: 'This drive is slow',
            body: `Cipherline reads and writes your history all the time, so a slow drive makes the app slow to open and sluggish to use.${speed}`,
        };
        case 'removable': return {
            title: 'This is a removable drive',
            body: 'If it’s unplugged, Cipherline can’t save messages and won’t open until you plug it back in or choose another folder.',
        };
        case 'unknown-kind': return {
            title: 'Cipherline couldn’t tell what kind of drive this is',
            body: 'If it’s a network share or a drive you unplug, Cipherline won’t open while it’s disconnected.',
        };
        case 'weak-key': return {
            title: 'This computer has no secure keyring',
            body: 'The key that unlocks your data is stored next to it without OS protection. Anyone who gets a copy of the folder can read your history.',
        };
    }
}

export function kindLabel(kind: StorageLocationKind, fsType: string | null): string {
    switch (kind) {
        // Windows already says "network share" / "network drive"; a mount type ("nfs4", "smbfs") goes in brackets.
        case 'network': return !fsType ? 'Network' : /network/i.test(fsType) ? fsType[0].toUpperCase() + fsType.slice(1) : `Network (${fsType})`;
        case 'removable': return 'Removable drive';
        case 'local': return 'This computer';
        case 'unknown': return 'Unknown drive type';
    }
}
