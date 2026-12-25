/**
 * BackupSection — unified encrypted backup UI (Settings → Storage).
 *
 * One passphrase, one schedule, two destinations (local folder + Google Drive).
 * Everything is encrypted on-device before it's written anywhere; nothing
 * backup-related touches the Cipherline server.
 */
import { takeRestoredThemeName } from '../theme/restoreActiveTheme';
import { trackActivity } from '../utils/freezeLog';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
    Lock, Download, Upload, AlertTriangle, ShieldCheck,
    FolderOpen, Loader2, Clock, Image as ImageIcon, Folder, Info, FileCog,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import {
    runBackup, restoreFromDrive, restoreFromLocalFile, getCachedPassword, setCachedPassword,
    getLastBackupAt, getDriveBackupInfo, notifyBackupStateChanged, getDestinationStamps, backupFileName, DEFAULT_MAX_ATTACHMENT_BYTES, DEFAULT_DRIVE_FOLDER,
    type DriveBackupProgress, type DestinationLabel, type DestinationStamp, type BackupStaleWarning,
    type BackupShrinkWarning,
} from '../services/driveBackup';
import { backupStoreBlock, backupStoreBlockMessage } from '../services/backupStoreGuard';
import { readBackupCfg, writeBackupCfg, type BackupCfg, clearNoPassphraseBlock } from '../hooks/useBackupAutoSchedule';
import { useBackupStateVersion } from '../hooks/useBackupState';
import {
    readBackupIssues, setBackupIssue, checkLocalFolderGrant, BACKUP_ISSUE_COPY, type BackupIssueKind,
} from '../services/backupIssues';
import { RestorePasswordModal } from './RestorePasswordModal';
import { StaleBackupModal } from './StaleBackupModal';
import { ShrinkBackupModal } from './ShrinkBackupModal';
import { DamagedItemsModal, type DamagedItemsAsk } from './DamagedItemsModal';
import secureLocalStore from '../utils/secureLocalStore';
import { recordBackupDiag } from '../utils/backupDiagnostics';
import { BackupProgressBars } from './BackupProgressBars';
import {
    initProgressRows, advanceProgressRows, finishProgressRows, type ProgressRows,
} from '../services/backupProgressState';
import { useStepUp } from '../hooks/useStepUp';
import { BackupWrongPasswordError } from '../utils/backupErrors';
import { loadZxcvbn, useZxcvbn } from '../utils/passwordStrength';
import { judgeBackupPassphrase } from '../utils/backupPassphrasePolicy';
import { ClToggle, ClButton, ClInput, ClSelect, ClNote } from './cl';
import type { ClSelectOption } from './cl';
import { SettingsDisclosure } from './settings/SettingsDisclosure';
import { formatDateTime } from '../utils/a11y/timeFormat';
import { t, tx } from '../i18n';

// Module-level cache — persists across BackupSection remounts within the same
// Electron session. Reset only on explicit disconnect / reconnect.
let _linkedCache: { linked: boolean; email?: string } = { linked: false };
let _linkedCacheLoaded = false;
let _hostnameCache = '';

function sanitizeHostname(h: string): string {
    return h.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase().replace(/-+/g, '-').replace(/^-|-$/, '');
}
function defaultFileBase(hostname: string): string {
    const safe = sanitizeHostname(hostname);
    return safe ? `cipherline-backup-${safe}` : 'cipherline-backup';
}

/* ── Google "G" mark ─────────────────────────────────────────────────────── */
const GoogleMark: React.FC<{ size?: number }> = ({ size = 15 }) => (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden>
        <path fill="#4285F4" d="M45.12 24.5c0-1.56-.14-3.06-.4-4.5H24v8.51h11.84c-.51 2.75-2.06 5.08-4.39 6.64v5.52h7.11c4.16-3.83 6.56-9.47 6.56-16.17z" />
        <path fill="#34A853" d="M24 46c5.94 0 10.92-1.97 14.56-5.33l-7.11-5.52c-1.97 1.32-4.49 2.1-7.45 2.1-5.73 0-10.58-3.87-12.31-9.07H4.34v5.7C7.96 41.07 15.4 46 24 46z" />
        <path fill="#FBBC05" d="M11.69 28.18c-.44-1.32-.69-2.73-.69-4.18s.25-2.86.69-4.18v-5.7H4.34A21.98 21.98 0 0 0 2 24c0 3.55.85 6.91 2.34 9.88l7.35-5.7z" />
        <path fill="#EA4335" d="M24 10.75c3.23 0 6.13 1.11 8.41 3.29l6.31-6.31C34.91 4.18 29.93 2 24 2 15.4 2 7.96 6.93 4.34 14.12l7.35 5.7z" />
    </svg>
);

const reveal = {
    initial: { height: 0, opacity: 0 },
    animate: { height: 'auto' as const, opacity: 1 },
    exit: { height: 0, opacity: 0 },
    transition: { duration: 0.22, ease: [0.16, 1, 0.3, 1] as const },
};

type IntervalKey = '6h' | '12h' | '24h' | '3d' | '7d' | '30d';
const INTERVALS: Record<IntervalKey, { label: string; ms: number }> = {
    '6h': { get label() { return t('Every 6 hours'); }, ms: 6 * 3600_000 },
    '12h': { get label() { return t('Every 12 hours'); }, ms: 12 * 3600_000 },
    '24h': { get label() { return t('Every 24 hours'); }, ms: 24 * 3600_000 },
    '3d': { get label() { return t('Every 3 days'); }, ms: 3 * 86400_000 },
    '7d': { get label() { return t('Every 7 days'); }, ms: 7 * 86400_000 },
    '30d': { get label() { return t('Every 30 days'); }, ms: 30 * 86400_000 },
};
const INTERVAL_OPTIONS: ClSelectOption<IntervalKey>[] = (Object.keys(INTERVALS) as IntervalKey[]).map(k => ({
    value: k, label: INTERVALS[k].label,
}));
const msToKey = (ms: number): IntervalKey => {
    const keys = Object.keys(INTERVALS) as IntervalKey[];
    return keys.find(k => ms <= INTERVALS[k].ms) ?? '30d';
};
type AttachmentCapKey = '10m' | '25m' | '100m' | '500m' | 'none';
const ATTACHMENT_CAPS: Record<AttachmentCapKey, { label: string; bytes: number }> = {
    '10m': { get label() { return t('10 MB'); }, bytes: 10 * 1024 * 1024 },
    '25m': { get label() { return t('25 MB'); }, bytes: 25 * 1024 * 1024 },
    '100m': { get label() { return t('100 MB'); }, bytes: 100 * 1024 * 1024 },
    '500m': { get label() { return t('500 MB'); }, bytes: 500 * 1024 * 1024 },
    'none': { get label() { return t('No limit'); }, bytes: 0 },
};
const ATTACHMENT_CAP_OPTIONS: ClSelectOption<AttachmentCapKey>[] = (Object.keys(ATTACHMENT_CAPS) as AttachmentCapKey[]).map(k => ({
    value: k, label: ATTACHMENT_CAPS[k].label,
}));
const bytesToCapKey = (bytes: number): AttachmentCapKey => {
    if (bytes <= 0) return 'none';
    const keys = (Object.keys(ATTACHMENT_CAPS) as AttachmentCapKey[]).filter(k => k !== 'none');
    return keys.find(k => bytes <= ATTACHMENT_CAPS[k].bytes) ?? '500m';
};
const fmtTime = (iso: string | null): string => {
    if (!iso) return t('Never');
    try { return formatDateTime(new Date(iso), undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch { return t('Unknown'); }
};
const fmtBytes = (n: number): string => {
    if (n >= 1024 ** 3) return t('{value} GB', { value: (n / 1024 ** 3).toFixed(1) });
    if (n >= 1024 ** 2) return t('{value} MB', { value: (n / 1024 ** 2).toFixed(n >= 100 * 1024 ** 2 ? 0 : 1) });
    if (n >= 1024) return t('{round} KB', { round: Math.round(n / 1024) });
    return `${n} B`;
};
const PROGRESS_LABEL: Record<string, string> = {
    get export() { return t('Gathering your data…'); }, get encrypt() { return t('Encrypting…'); }, get local() { return t('Writing local copy…'); },
    get upload() { return t('Uploading to Drive…'); }, get verify() { return t('Verifying…'); }, get download() { return t('Downloading…'); }, get decrypt() { return t('Decrypting…'); }, get apply() { return t('Restoring…'); },
};

/** What a backup that had to keep records from the previous one says about them (HeldOutcome). */
function heldNote(held: { unreadable: number; kept: number; lost: number } | undefined): string {
    if (!held || held.unreadable === 0) return '';
    const kept = held.kept > 0 ? ' Some data on this device couldn’t be read, so your previous backup’s copy of it was kept.' : ' Some data on this device couldn’t be read.';
    const lost = held.lost > 0 ? ` ${held.lost} part${held.lost === 1 ? '' : 's'} of it weren’t in your previous backup, so ${held.lost === 1 ? 'it isn’t' : 'they aren’t'} in this one.` : '';
    return kept + lost;
}

export const BackupSection: React.FC = () => {
    const { user, token } = useAuth();
    const toast = useToast();
    const userId = user?.user_id;

    const [linked, setLinked] = useState<{ linked: boolean; email?: string }>(_linkedCache);
    // Re-render whenever a backup run / the scheduler records or clears an issue.
    useBackupStateVersion();
    const [connecting, setConnecting] = useState(false);
    const [password, setPassword] = useState('');
    const [hasSavedPw, setHasSavedPw] = useState(false);
    /** The keystore has answered, so "no saved passphrase" is real. */
    const [pwLoaded, setPwLoaded] = useState(false);
    const pwFieldRef = useRef<HTMLDivElement>(null);
    /** Bring the required passphrase into view after a folder / Drive is chosen without one. */
    const showPwRequired = useCallback(() => {
        pwFieldRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        pwFieldRef.current?.querySelector('input')?.focus({ preventScroll: true });
    }, []);
    const [showPw, setShowPw] = useState(false);
    /** F9: the passphrase already saved on this device (null when none). A
     *  different one is a NEW passphrase and must meet the strength bar. */
    const [savedPw, setSavedPw] = useState<string | null>(null);
    const zxcvbn = useZxcvbn(!!password && password !== savedPw);
    // Account words zxcvbn should treat as guessable.
    const accountName = user?.username ?? '';
    const accountEmail = user?.email ?? '';
    const pwVerdict = password && zxcvbn
        ? judgeBackupPassphrase(password, savedPw, zxcvbn, [accountName, accountEmail])
        : null;
    /** Gate for anything that saves / uses a passphrase to write a backup. */
    const checkNewPassphrase = useCallback(async (): Promise<string | null> => {
        try {
            const z = await loadZxcvbn();
            return judgeBackupPassphrase(password, savedPw, z, [accountName, accountEmail]).message;
        } catch {
            return t('Could not check passphrase strength — try again.');
        }
    }, [password, savedPw, accountName, accountEmail]);
    /**
     * Revealing a STORED passphrase needs a fresh "Confirm it's you" (2FA code,
     * backup code, or the account password if 2FA is off); hiding never does.
     * The unlocked window is in-memory only, lasts 5 minutes or until this
     * section unmounts, and re-masks the field when it lapses. Typing into a
     * field with nothing stored yet (backup setup) is never gated.
     */
    const stepUp = useStepUp({ subject: 'your backup passphrase', onExpire: () => setShowPw(false) });
    const [cfg, setCfg] = useState<BackupCfg>(() => ({
        enabled: false, intervalMs: 24 * 3600_000, driveIntervalMs: 7 * 86400_000, localEnabled: false, localDir: null,
        driveEnabled: false, driveFolderName: 'Cipherline Backups', driveFolderId: null,
        backupFileBase: 'cipherline-backup',
        includeAttachments: true, maxAttachmentBytes: DEFAULT_MAX_ATTACHMENT_BYTES,
    }));
    const [stamps, setStamps] = useState<Partial<Record<DestinationLabel, DestinationStamp>>>(
        () => (userId ? getDestinationStamps(userId) : {}),
    );
    const [busy, setBusy] = useState<'backup' | 'restore' | null>(null);
    const [progress, setProgress] = useState<DriveBackupProgress | null>(null);
    // Per-destination bars for a manual "Back up now". Kept on screen for a few
    // seconds after the run so the result (done / failed) is actually seen.
    const [rows, setRows] = useState<ProgressRows | null>(null);
    const rowsHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (rowsHideTimer.current) clearTimeout(rowsHideTimer.current); }, []);
    const [lastBackup, setLastBackup] = useState<string | null>(null);
    /**
     * The active restore session: which source, the picked file (local), and
     * the inline wrong-password error. The password itself is NOT held here —
     * RestorePasswordModal owns it and hands it straight to `doRestore`, so it
     * is never in this component's state, never cached, never persisted.
     */
    const [restorePrompt, setRestorePrompt] = useState<null | { source: 'drive' | 'local'; filePath?: string; error: string | null }>(null);
    /**
     * Advisory "this file is older than the last backup this device wrote"
     * prompt. It is NOT a block: the primary button proceeds, one click, and
     * it is deliberately styled like the ordinary restore confirmation rather
     * than like an error — the likely cause is that the user went back to an
     * earlier Drive revision on purpose. It never appears without a recorded
     * floor to compare against (a new device sees nothing at all).
     */
    const [staleAsk, setStaleAsk] = useState<null | { warning: BackupStaleWarning; decide: (ok: boolean) => void }>(null);
    // "Replace your backup with a much smaller one?" (services/backupShrinkGuard.ts).
    const [shrinkAsk, setShrinkAsk] = useState<null | { warning: BackupShrinkWarning; decide: (ok: boolean) => void }>(null);
    const shrinkDeclined = useRef(false);
    const askAboutShrink = useCallback(
        (warning: BackupShrinkWarning) => new Promise<boolean>(resolve => {
            setShrinkAsk({ warning, decide: (ok) => { setShrinkAsk(null); if (!ok) shrinkDeclined.current = true; resolve(ok); } });
        }),
        [],
    );
    // Records this device could not read (secureLocalStore: UNREADABLE RECORDS). Backups still
    // run and keep the previous backup's copy of them (services/backupHold.ts); the user can
    // remove them, and a restore asks first because it has to.
    const [damagedCount, setDamagedCount] = useState(() => { try { return secureLocalStore.unreadableRecordCount(); } catch { return 0; } });
    useEffect(() => secureLocalStore.onUnreadableRecords(() => { try { setDamagedCount(secureLocalStore.unreadableRecordCount()); } catch { /* not hydrated */ } }), []);
    const [damagedAsk, setDamagedAsk] = useState<null | { ask: DamagedItemsAsk; decide: (ok: boolean) => void }>(null);
    const askAboutDamaged = useCallback(
        (ask: DamagedItemsAsk) => new Promise<boolean>(resolve => {
            setDamagedAsk({ ask, decide: (ok) => { setDamagedAsk(null); resolve(ok); } });
        }),
        [],
    );
    /** Remove the damaged records, after the user says so. Reports and toasts either way. */
    const removeDamaged = useCallback(async (): Promise<boolean> => {
        const held = secureLocalStore.unreadableRecordCount();
        try {
            const removed = await secureLocalStore.discardUnreadableRecords();
            recordBackupDiag('repair', { ok: true, step: 'done', held: removed });
            setDamagedCount(secureLocalStore.unreadableRecordCount());
            if (removed > 0) toast.push({ kind: 'success', title: t('Damaged items removed'), message: t('Cipherline can save there again. Restore from your backup to bring their contents back.') });
            return true;
        } catch (err) {
            recordBackupDiag('repair', { ok: false, step: 'delete', err, held });
            toast.push({ kind: 'error', title: t('Couldn’t remove the damaged items'), message: t('Nothing was changed. Restart Cipherline and try again.') });
            return false;
        }
    }, [toast]);
    const onRemoveDamaged = useCallback(async () => {
        const n = secureLocalStore.unreadableRecordCount();
        if (n === 0) { setDamagedCount(0); return; }
        if (!(await askAboutDamaged({ mode: 'remove', count: n }))) return;
        await removeDamaged();
    }, [askAboutDamaged, removeDamaged]);
    const askAboutStaleBackup = useCallback(
        (warning: BackupStaleWarning) => new Promise<boolean>(resolve => {
            setStaleAsk({ warning, decide: (ok) => { setStaleAsk(null); resolve(ok); } });
        }),
        [],
    );

    useEffect(() => {
        if (!window.electronAPI) return;
        // Asked on EVERY mount, not once per session: the main process drops the
        // Drive link on its own when Google revokes the sign-in, and a cache that
        // is only filled once kept showing "connected" for the rest of the session.
        window.electronAPI.gdriveAuthStatus?.().then(s => {
            _linkedCache = s; _linkedCacheLoaded = true; setLinked(s);
        }).catch((err: unknown) => {
            console.error('[BackupSection] gdriveAuthStatus failed:', err);
        });
        if (!_hostnameCache) {
            window.electronAPI.getDeviceName?.().then(h => { _hostnameCache = h || ''; }).catch(() => {});
        }
        getCachedPassword().then(pw => { if (pw) { setSavedPw(pw); setPassword(pw); setHasSavedPw(true); setShowPw(false); } setPwLoaded(true); }).catch(() => {});
        if (userId) {
            const c = readBackupCfg(userId);
            if (!c.backupFileBase || c.backupFileBase === 'cipherline-backup') {
                const host = _hostnameCache;
                if (host) {
                    const seeded = { ...c, backupFileBase: defaultFileBase(host) };
                    writeBackupCfg(userId, seeded);
                    setCfg(seeded);
                } else {
                    setCfg(c);
                    window.electronAPI.getDeviceName?.().then(h => {
                        _hostnameCache = h || '';
                        if (h) {
                            const seeded2 = { ...c, backupFileBase: defaultFileBase(h) };
                            writeBackupCfg(userId, seeded2);
                            setCfg(seeded2);
                        }
                    }).catch(() => {});
                }
            } else {
                setCfg(c);
            }
            setLastBackup(getLastBackupAt(userId));
            // Is the saved folder one THIS install may write to? A restored backup
            // brings back a path nobody picked here; say so now, not at the next run.
            if (c.localEnabled && c.localDir) {
                void checkLocalFolderGrant(userId, c.localDir).then(r => { if (r.changed) notifyBackupStateChanged(); });
            }
            getDriveBackupInfo(c.driveFolderId, c.backupFileBase).then(info => {
                if (info?.exists && info.modifiedTime) {
                    setLastBackup(prev => prev ?? info.modifiedTime!);
                    // No local record of a Drive backup (fresh install, restored
                    // config) — show what's actually sitting in Drive.
                    setStamps(prev => prev.drive ? prev : { ...prev, drive: { at: info.modifiedTime!, bytes: info.sizeBytes ?? 0 } });
                }
            }).catch(() => {});
        }
    }, [userId]);

    const persist = useCallback((next: Partial<BackupCfg>) => {
        setCfg(prev => { const m = { ...prev, ...next }; if (userId) writeBackupCfg(userId, m); return m; });
    }, [userId]);

    const onConnect = useCallback(async () => {
        if (!window.electronAPI?.gdriveAuthStart) {
            toast.push({ kind: 'error', title: 'Google Drive', message: t('Desktop bridge not loaded. Fully quit and re-run the app.') });
            return;
        }
        setConnecting(true);
        try {
            const info = await window.electronAPI.gdriveAuthStart();
            if (info) {
                const s = { linked: true as const, email: info.email };
                _linkedCache = s; _linkedCacheLoaded = true; setLinked(s);
                persist({ driveEnabled: true });
                if (!savedPw) showPwRequired();
                if (userId && setBackupIssue(userId, 'drive', null)) notifyBackupStateChanged();
            }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (err: any) {
            // Electron prefixes errors thrown in the main process with
            // "Error invoking remote method '…': Error: " — strip it so the
            // message (e.g. "tick the Drive box") reads as written.
            const msg = typeof err?.message === 'string'
                ? err.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '')
                : '';
            toast.push({ kind: 'error', title: 'Google Drive', message: msg || t('Connection failed or was canceled.') });
        } finally { setConnecting(false); }
    }, [toast, persist, userId, savedPw, showPwRequired]);

    const onDisconnect = useCallback(async () => {
        await window.electronAPI?.gdriveDisconnect?.().catch(() => {});
        _linkedCache = { linked: false }; _linkedCacheLoaded = true;
        setLinked({ linked: false });
        persist({ driveEnabled: false });
        if (userId && setBackupIssue(userId, 'drive', null)) notifyBackupStateChanged();
    }, [persist, userId]);

    const onPickFolder = useCallback(async () => {
        const r = await window.electronAPI?.showOpenDialog?.({ title: 'Choose backup folder', properties: ['openDirectory', 'createDirectory'] });
        if (r && !r.canceled && r.filePaths[0]) {
            persist({ localDir: r.filePaths[0], localEnabled: true });
            if (!savedPw) showPwRequired();
            // The picker just granted this folder to this install.
            if (userId && setBackupIssue(userId, 'local', null)) notifyBackupStateChanged();
        }
    }, [persist, userId, savedPw, showPwRequired]);

    // Accounts that picked their own folder under the old folder browser keep
    // writing their existing backup there (see resolveDriveBackupTarget); say
    // so rather than implying everything lives in the default folder.
    const legacyDriveFolder = cfg.driveFolderId && cfg.driveFolderName && cfg.driveFolderName !== DEFAULT_DRIVE_FOLDER
        ? cfg.driveFolderName : null;
    const wantLocal = cfg.localEnabled && !!cfg.localDir;
    const wantDrive = cfg.driveEnabled && linked.linked;
    const destinationsReady = wantLocal || wantDrive;
    // Backups need a SAVED passphrase. Red once a folder / Drive / the schedule is chosen without one.
    const passphraseMissing = pwLoaded && !hasSavedPw && (destinationsReady || cfg.enabled);
    // What the last runs recorded, plus the one thing visible from here: Drive
    // switched on but no longer linked (the main process drops a revoked link).
    const stored = userId ? readBackupIssues(userId) : {};
    const driveIssue: BackupIssueKind | null = cfg.driveEnabled ? (stored.drive ?? (_linkedCacheLoaded && !linked.linked ? 'reconnect' : null)) : null;
    const localIssue: BackupIssueKind | null = cfg.localEnabled && cfg.localDir ? (stored.local ?? null) : null;

    const onBackupNow = useCallback(async () => {
        if (!userId || !token) return;
        // Before anything else — even caching the passphrase: this device's data
        // didn't load, so a backup now would write stand-in empty state over the
        // good backup. runBackup refuses as well (backupStoreGuard.ts).
        const block = backupStoreBlock(userId);
        if (block) {
            toast.push({ kind: 'error', title: t('Backup not started'), message: backupStoreBlockMessage(block), durationMs: 0 });
            return;
        }
        if (!password) { toast.push({ kind: 'error', title: t('Backup'), message: t('Enter a backup passphrase first.') }); return; }
        if (!wantLocal && !wantDrive) { toast.push({ kind: 'error', title: t('Backup'), message: t('Pick a local folder and/or connect Google Drive.') }); return; }
        // F9: a newly chosen passphrase must be strong; a saved one keeps working.
        const weak = await checkNewPassphrase();
        if (weak) { toast.push({ kind: 'error', title: t('Backup'), message: weak }); return; }
        // A saved folder this install may not write to (it came back inside a
        // restored backup) fails in main with "Path outside allowed root" after a
        // full export + encrypt. Find out first, and tell the user what to do.
        let runLocal = wantLocal;
        if (wantLocal && cfg.localDir) {
            const { grant, changed } = await checkLocalFolderGrant(userId, cfg.localDir);
            if (changed) notifyBackupStateChanged();
            if (grant === 'denied') {
                runLocal = false;
                toast.push({
                    kind: wantDrive ? 'warning' : 'error',
                    title: BACKUP_ISSUE_COPY['folder-denied'].title,
                    message: wantDrive ? t('Skipped the local folder; backing up to Google Drive. Choose the folder again to include it.') : t('Choose the backup folder again, then back up.'),
                });
                if (!wantDrive) return;
            }
        }
        setBusy('backup'); setProgress(null);
        shrinkDeclined.current = false;
        if (rowsHideTimer.current) { clearTimeout(rowsHideTimer.current); rowsHideTimer.current = null; }
        setRows(initProgressRows([...(runLocal ? ['local' as const] : []), ...(wantDrive ? ['drive' as const] : [])]));
        try {
            await setCachedPassword(password); setSavedPw(password); setHasSavedPw(true); setShowPw(false);
            // Labelled for Settings → Advanced → Performance log, like backup:auto.
            const res = await trackActivity('backup:manual', () => runBackup({
                userId, token, password,
                includeAttachments: cfg.includeAttachments, maxAttachmentBytes: cfg.maxAttachmentBytes,
                destinations: { localDir: runLocal ? cfg.localDir : null, drive: wantDrive, driveFolderId: cfg.driveFolderId, fileName: cfg.backupFileBase },
                onProgress: ev => { setProgress(ev); setRows(r => (r ? advanceProgressRows(r, ev) : r)); },
                confirmShrink: askAboutShrink,
            }));
            setRows(r => (r ? finishProgressRows(r, res) : r));
            // No timestamp write here — runBackup stamps both keys itself, so
            // every caller (and every future one) is covered by construction.
            setLastBackup(res.at);
            setStamps(getDestinationStamps(userId));
            // Remember which folder the backup went to so later runs find it
            // by id — that keeps working even if the user moves or renames
            // it in Drive. (First backup: the app folder was just created.)
            if (res.driveFolder) {
                persist({ driveFolderId: res.driveFolder.folderId, driveFolderName: res.driveFolder.folderName });
            }
            // The stored Drive folder had gone stale (deleted, trashed, or no
            // longer reachable by this app) and this run fell back to the app
            // folder instead of failing — say so, distinctly from the normal
            // success toast.
            if (res.driveFolderRecovered) {
                toast.push({
                    kind: 'warning',
                    title: t('Google Drive folder changed'),
                    message: t('The Drive folder Cipherline was using is no longer accessible — backed up to the "{folderName}" folder in your Google Drive instead.', { folderName: res.driveFolderRecovered.folderName }),
                });
            }
            // Say what actually happened per destination: an in-place update
            // reports the few bytes appended, a fresh write the whole file.
            const parts: string[] = [];
            if (res.local && !res.local.skipped) {
                parts.push(res.local.mode === 'update'
                    ? `local folder updated in place (+${fmtBytes(res.local.bytesWritten)})`
                    : `local folder written (${fmtBytes(res.local.bytes)})`);
            }
            if (res.drive && !res.drive.skipped) parts.push(t('Google Drive uploaded ({bytes})', { bytes: fmtBytes(res.drive.bytes) }));
            const skippedAtt = res.attachments?.attachmentsSkipped ?? 0;
            const attNote = (skippedAtt > 0 ? ` ${skippedAtt} file${skippedAtt === 1 ? '' : 's'} over the size limit left out.` : '')
                + heldNote(res.held);

            // Each destination is reported on its own — a Drive failure
            // (auth expired, network down, 403/SCOPE_MISSING) never masks
            // whether the local destination actually ran, and vice versa.
            const failParts: string[] = [];
            if (res.errors?.local) failParts.push(t('Local backup failed: {local}', { local: res.errors.local }));
            if (res.errors?.drive) failParts.push(t('Google Drive backup failed: {drive}', { drive: res.errors.drive }));

            if (shrinkDeclined.current && !parts.length) {
                toast.push({ kind: 'info', title: t('Backup not replaced'), message: t('Your existing backup was kept as it was.') });
            } else if (failParts.length && parts.length) {
                toast.push({ kind: 'error', title: t('Backup partially failed'), message: `${parts.join('; ')}. ${failParts.join(' ')}` });
            } else if (failParts.length) {
                toast.push({ kind: 'error', title: t('Backup failed'), message: failParts.join(' ') });
            } else {
                toast.push(parts.length
                    ? { kind: res.held && res.held.lost > 0 ? 'warning' : 'success', title: t('Backed up'), message: `${res.fileName}: ${parts.join('; ')}.${attNote}` }
                    : { kind: 'success', title: t('Already up to date'), message: t('Nothing changed since your last backup.') });
            }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (err: any) {
            setRows(r => (r ? finishProgressRows(r, null) : r));
            if (shrinkDeclined.current && err?.name === 'AllDestinationsFailedError') {
                // Every destination was one the user chose to keep: not a failure.
                toast.push({ kind: 'info', title: t('Backup not replaced'), message: t('Your existing backup was kept as it was.') });
            } else {
                toast.push({ kind: 'error', title: t('Backup failed'), message: err?.message || t('Unknown error.') });
            }
        } finally {
            setBusy(null); setProgress(null);
            rowsHideTimer.current = setTimeout(() => { setRows(null); rowsHideTimer.current = null; }, 5000);
        }
    }, [userId, token, password, cfg, wantLocal, wantDrive, toast, persist, checkNewPassphrase, askAboutShrink]);

    /**
     * Turning automatic backups on has to cache the passphrase, otherwise the
     * scheduler bails on `!password` at every tick and never runs — which is
     * exactly what happened to anyone who configured backups and enabled the
     * schedule without ever pressing "Back up now" (the only thing that used
     * to call setCachedPassword). Refuse to enable rather than pretend to.
     */
    const handleToggleAuto = useCallback(async (next: boolean) => {
        if (!next) { persist({ enabled: false }); return; }
        if (!password) {
            toast.push({
                kind: 'error',
                title: t('Automatic backups'),
                message: t('Enter a backup passphrase first — scheduled backups need it to encrypt.'),
            });
            showPwRequired();
            return;
        }
        const weak = await checkNewPassphrase();
        if (weak) { toast.push({ kind: 'error', title: t('Automatic backups'), message: weak }); return; }
        try {
            await setCachedPassword(password);
            setSavedPw(password);
            setHasSavedPw(true); setShowPw(false);
            if (userId) clearNoPassphraseBlock(userId);
        } catch {
            toast.push({ kind: 'error', title: t('Automatic backups'), message: t('Couldn\'t save the passphrase securely.') });
            return;
        }
        persist({ enabled: true });
    }, [password, persist, toast, checkNewPassphrase, showPwRequired, userId]);

    /** Save a typed passphrase without having to run a backup or flip the schedule. */
    const onSavePassphrase = useCallback(async () => {
        const weak = await checkNewPassphrase();
        if (weak) { toast.push({ kind: 'error', title: t('Backup'), message: weak }); return; }
        try {
            await setCachedPassword(password);
        } catch {
            toast.push({ kind: 'error', title: t('Backup'), message: t('Couldn\'t save the passphrase securely.') });
            return;
        }
        setSavedPw(password); setHasSavedPw(true); setShowPw(false);
        if (userId) clearNoPassphraseBlock(userId);
        toast.push({ kind: 'success', title: t('Backup'), message: t('Passphrase saved.') });
    }, [password, toast, checkNewPassphrase, userId]);

    /** Local restore: pick the file first, THEN ask for that file's password. */
    const startRestore = useCallback(async (source: 'drive' | 'local') => {
        if (source === 'drive') { setRestorePrompt({ source, error: null }); return; }
        const r = await window.electronAPI?.showOpenDialog?.({ title: 'Choose backup file', filters: [{ name: 'Cipherline backup', extensions: ['enc'] }], properties: ['openFile'] });
        if (!r || r.canceled || !r.filePaths[0]) return;
        setRestorePrompt({ source, filePath: r.filePaths[0], error: null });
    }, []);

    /**
     * Restore with the password typed into the restore prompt. This
     * deliberately does not read the Settings passphrase field (that sets up
     * backups; the file being restored may be under a different password) and
     * does not call setCachedPassword — a restore password is never persisted.
     */
    /** Once the backup has opened, before the first write: damaged records would swallow the restore, so they go first, with a yes. */
    const beforeRestoreApply = useCallback(async (): Promise<boolean> => {
        const n = secureLocalStore.unreadableRecordCount();
        if (n === 0) return true;
        if (!(await askAboutDamaged({ mode: 'restore', count: n }))) return false;
        return removeDamaged();
    }, [askAboutDamaged, removeDamaged]);
    const doRestore = useCallback(async (restorePassword: string) => {
        if (!userId || !restorePrompt || !restorePassword) return;
        const { source, filePath } = restorePrompt;
        setRestorePrompt({ source, filePath, error: null }); setBusy('restore'); setProgress(null);
        try {
            let applied = true;
            if (source === 'drive') {
                const res = await restoreFromDrive({ userId, password: restorePassword, folderId: cfg.driveFolderId, fileBase: cfg.backupFileBase, onProgress: setProgress, onStaleBackup: askAboutStaleBackup, beforeApply: beforeRestoreApply });
                // Same stale-folder recovery as backing up: the stored folder
                // ID no longer worked, so this restored from the app folder
                // instead — stop pointing at the dead one.
                if (res.folderRecovered) {
                    persist({ driveFolderId: res.folderRecovered.folderId, driveFolderName: res.folderRecovered.folderName });
                }
                applied = res.restored;
            } else {
                if (!filePath) throw new Error('No backup file selected.');
                // Read by path: the main process serves the file by range, so a
                // large backup isn't pulled into memory just to check the index.
                const res = await restoreFromLocalFile({ userId, filePath, password: restorePassword, onProgress: setProgress, onStaleBackup: askAboutStaleBackup, beforeApply: beforeRestoreApply });
                applied = res.restored;
            }
            setRestorePrompt(null);
            // The user looked at the "older than the last one" prompt and
            // backed out. Nothing was written; that's a normal outcome, not a
            // failure, so it gets no error toast and no reload.
            if (!applied) return;
            const themeName = takeRestoredThemeName();
            toast.push({ kind: 'success', title: t('Restored'), message: (themeName ? t('Backup applied. Theme restored: {themeName} — reloading…', { themeName }) : t('Backup applied — reloading…')) });
            setTimeout(() => window.location.reload(), 1400);
        } catch (err: unknown) {
            if (err instanceof BackupWrongPasswordError) {
                // Keep the prompt open (and the typed password editable) so the
                // user can correct it.
                setRestorePrompt({ source, filePath, error: t('That password didn\'t unlock this backup') });
            } else {
                setRestorePrompt(null);
                toast.push({ kind: 'error', title: t('Restore failed'), message: (err instanceof Error && err.message) || t('No backup found, or it could not be read.') });
            }
        } finally { setBusy(null); setProgress(null); }
    }, [userId, restorePrompt, cfg.driveFolderId, cfg.backupFileBase, toast, persist, askAboutStaleBackup, beforeRestoreApply]);

    /** Hide is always free; show is gated once a passphrase is actually stored. */
    const onToggleShowPw = async () => {
        if (showPw) { setShowPw(false); return; }
        if (!hasSavedPw || await stepUp.request()) setShowPw(true);
    };

    const progressLabel = progress
        ? progress.transfer && progress.transfer.total > 0
            ? `${PROGRESS_LABEL[progress.phase] ?? ''} ${Math.min(100, Math.round(progress.transfer.done / progress.transfer.total * 100))}%`
            : PROGRESS_LABEL[progress.phase]
        : null;

    return (
        <div className="sd-card overflow-hidden" style={{ padding: 0 }} data-labels="Encrypted backups">
            {/* Header */}
            <div className="flex items-start gap-3.5 p-5 pb-4">
                <span className="sd-tile"><ShieldCheck size={17} /></span>
                <div className="min-w-0">
                    <h3 className="text-[16px] leading-tight" style={{ color: 'var(--cl-text)', fontFamily: 'var(--cl-font-display)', fontWeight: 500, margin: 0 }}>{t('Encrypted backup')}</h3>
                    <p className="text-[12.5px] leading-relaxed mt-1" style={{ color: 'var(--cl-faint)' }}>
                        {t('Encrypted on this device with your passphrase, then saved where you choose. Nothing is stored on Cipherline\'s servers. Forget the passphrase and it\'s unrecoverable.')}</p>
                </div>
            </div>

            <div className="px-5 pb-5 space-y-4">
                {/* Passphrase */}
                <div>
                    <label className="text-[12px] font-bold" style={{ color: 'var(--cl-muted)' }}>{t('Passphrase')}</label>
                    {/* The field draws the box; the input and Show sit side by side inside it, so a long
                        "Show" in any language never covers the passphrase being typed. */}
                    <div ref={pwFieldRef} className={passphraseMissing ? 'bk-pw bk-pw--required mt-1.5' : 'bk-pw mt-1.5'}>
                        <span className="bk-pw-lock" aria-hidden="true">
                            <Lock size={15} />
                        </span>
                        <ClInput
                            type={showPw ? 'text' : 'password'}
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter' && password && password !== savedPw) void onSavePassphrase(); }}
                            error={passphraseMissing}
                            aria-label={t('Passphrase')}
                            placeholder={hasSavedPw ? t('•••••••••••• (saved on this device)') : t('Choose a strong passphrase')}
                        />
                        <ClButton
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => { void onToggleShowPw(); }}
                        >
                            {(showPw ? t('Hide') : t('Show'))}
                        </ClButton>
                        {pwLoaded && password && password !== savedPw && (
                            <ClButton type="button" size="sm" onClick={() => { void onSavePassphrase(); }}>{t('Save')}</ClButton>
                        )}
                    </div>
                    {passphraseMissing && (
                        <p className="text-[12px] font-bold mt-1.5" role="alert" data-testid="backup-passphrase-required" style={{ color: 'var(--cl-danger-text)' }}>
                            {t('Passphrase required. Backups are off until you enter one and press Save.')}
                        </p>
                    )}
                    {/* F9: only for a passphrase being chosen, never for the saved one. */}
                    {pwVerdict && !pwVerdict.existing && (
                        <p className="text-[11.5px] mt-1.5" role="status" style={{ color: pwVerdict.ok ? 'var(--cl-faint)' : 'var(--cl-glow)' }}>
                            {(pwVerdict.ok ? t('Strong enough. Keep it somewhere safe — it can’t be recovered.') : t('Too easy to guess for a backup file. Use a few unrelated words.'))}
                        </p>
                    )}
                </div>

                {/* Destinations */}
                <div className="space-y-2.5">
                    <label className="text-[12px] font-bold" style={{ color: 'var(--cl-muted)' }}>{t('Back up to')}</label>

                    {/* Local folder */}
                    <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--cl-border)', background: 'rgb(var(--cl-shade-rgb) / .15)' }}>
                        <div className="flex items-center gap-3 p-3.5">
                            <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'rgb(var(--cl-bright-rgb) / .05)' }}>
                                <Folder size={15} style={{ color: 'var(--cl-muted)' }} />
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="text-[13.5px] font-medium" style={{ color: 'var(--cl-text)' }}>{t('Local folder')}</div>
                                <div className="text-[11.5px]" style={{ color: 'var(--cl-faint)' }}>{t('One encrypted file, updated in place — only what changed is written')}</div>
                            </div>
                            <ClToggle checked={cfg.localEnabled} onChange={v => persist({ localEnabled: v })} />
                        </div>
                        {localIssue && (
                            <div className="px-3.5 pb-3.5" data-testid="backup-local-issue">
                                <ClNote
                                    tone="warn"
                                    action={<ClButton size="sm" variant="ghost" onClick={onPickFolder}><FolderOpen size={13} /> {BACKUP_ISSUE_COPY[localIssue].action}</ClButton>}
                                >
                                    <strong style={{ color: 'var(--cl-text)', fontWeight: 600 }}>{BACKUP_ISSUE_COPY[localIssue].title}.</strong>{' '}
                                    {BACKUP_ISSUE_COPY[localIssue].body}
                                </ClNote>
                            </div>
                        )}
                        <AnimatePresence initial={false}>
                            {cfg.localEnabled && (
                                <motion.div {...reveal} className="overflow-hidden">
                                    <div className="px-3.5 pb-3.5 flex items-center gap-2">
                                        <div className="flex-1 min-w-0 text-[12px] truncate rounded-lg px-3 py-2" title={cfg.localDir || undefined} style={{ color: 'var(--cl-muted)', background: 'rgb(var(--cl-shade-rgb) / .25)', border: '1px solid var(--cl-border)' }}>
                                            {cfg.localDir || <span style={{ fontStyle: 'italic', color: 'var(--cl-faint)' }}>{t('No folder selected')}</span>}
                                        </div>
                                        <ClButton size="sm" variant="ghost" onClick={onPickFolder}>
                                            <FolderOpen size={13} /> {' '}{t('Choose')}</ClButton>
                                    </div>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                    {/* Google Drive */}
                    <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--cl-border)', background: 'rgb(var(--cl-shade-rgb) / .15)' }}>
                        <div className="flex items-center gap-3 p-3.5">
                            <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'rgb(var(--cl-bright-rgb) / .05)' }}>
                                <GoogleMark size={15} />
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="text-[13.5px] font-medium" style={{ color: 'var(--cl-text)' }}>Google Drive</div>
                                <div className="text-[11.5px] leading-snug break-words" style={{ color: 'var(--cl-faint)' }}>
                                    {(linked.linked ? t('{email} · one file; Drive keeps earlier versions ~30 days', { email: linked.email }) : t('Encrypted before upload — Google can\'t read it'))}
                                </div>
                                {/* In-product privacy notice (Google API user-data policy):
                                    what connecting grants, in one breath. */}
                                {!linked.linked && (
                                    <div className="text-[11px] mt-1 leading-snug" style={{ color: 'var(--cl-faint)', whiteSpace: 'normal' }}>
                                        {t('Connecting creates a “Cipherline Backups” folder in your Drive; the app only ever reads files it created there. Your Google account stays on this device — never on our servers.')}</div>
                                )}
                            </div>
                            {linked.linked
                                ? <ClToggle checked={cfg.driveEnabled} onChange={v => persist({ driveEnabled: v })} />
                                : (
                                    /* Kit ghost button; the colored G sits on a white disc per
                                       Google's dark-theme branding (never a white button face —
                                       and never a background on the .clb wrapper, which paints
                                       OUTSIDE the kit cap and reads as a broken white box). */
                                    <ClButton
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={onConnect}
                                        disabled={connecting}
                                        loading={connecting}
                                        style={{ flexShrink: 0 }}
                                    >
                                        {!connecting && (
                                            <span
                                                className="inline-flex items-center justify-center rounded-full shrink-0"
                                                style={{ width: 18, height: 18, background: '#fff' }}
                                            >
                                                <GoogleMark size={11} />
                                            </span>
                                        )}
                                        {(connecting ? t('Connecting…') : t('Connect'))}
                                    </ClButton>
                                )}
                        </div>
                        {driveIssue && (
                            <div className="px-3.5 pb-3.5" data-testid="backup-drive-issue">
                                <ClNote
                                    tone="warn"
                                    action={<ClButton size="sm" variant="ghost" onClick={onConnect} disabled={connecting} loading={connecting}>{BACKUP_ISSUE_COPY[driveIssue].action}</ClButton>}
                                >
                                    <strong style={{ color: 'var(--cl-text)', fontWeight: 600 }}>{BACKUP_ISSUE_COPY[driveIssue].title}.</strong>{' '}
                                    {BACKUP_ISSUE_COPY[driveIssue].body}
                                </ClNote>
                            </div>
                        )}
                        <AnimatePresence initial={false}>
                            {linked.linked && cfg.driveEnabled && (
                                <motion.div {...reveal} className="overflow-hidden">
                                    <div className="px-3.5 pb-3.5 space-y-2.5">
                                        <div className="flex items-start gap-2 rounded-lg px-3 py-2" style={{ background: 'rgb(var(--cl-shade-rgb) / .25)', border: '1px solid var(--cl-border)' }}>
                                            <Folder size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--cl-faint)' }} />
                                            <div className="text-[11.5px] leading-relaxed min-w-0" style={{ color: 'var(--cl-muted)' }}>
                                                <p>
                                                    {t('Backups are saved to the ‘Cipherline Backups’ folder in your Google Drive. You can move or rename it in Drive; Cipherline will keep finding it.')}</p>
                                                {legacyDriveFolder && (
                                                    <p className="mt-1" style={{ color: 'var(--cl-faint)' }}>
                                                        {tx('Your existing backup stays in the folder you chose earlier (<span>{legacyDriveFolder}</span>) and keeps being updated there.', { legacyDriveFolder }, { span: (chunks) => <span className="break-all">{chunks}</span> })}</p>
                                                )}
                                            </div>
                                        </div>
                                        <div className="flex items-start gap-2 rounded-lg px-3 py-2" style={{ background: 'rgb(var(--cl-bright-rgb) / .04)', border: '1px solid var(--cl-border)' }}>
                                            <Info size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--cl-lume-text)' }} />
                                            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--cl-faint)' }}>
                                                {t('Drive can\'t update part of a file, so every backup uploads the whole file again')}{stamps.drive?.bytes ? <> {' '}{tx('(last upload <span>{bytes}</span>)', { bytes: fmtBytes(stamps.drive.bytes) }, { span: (chunks) => <span style={{ color: 'var(--cl-muted)' }}>{chunks}</span> })}</> : null}{t('. Nothing is uploaded when nothing has changed. If it\'s large, give Drive its own, less frequent schedule below.')}</p>
                                        </div>
                                        <ClButton variant="ghost" size="sm" onClick={onDisconnect}>
                                            {t('Disconnect Google Drive')}</ClButton>
                                    </div>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>
                </div>

                {/* File name + attachments: set once, rarely revisited. Folded
                    with the current file name on the row so nothing is hidden. */}
                <SettingsDisclosure
                    id="storage.backup-options"
                    title={t('File name & attachments')}
                    summary={(cfg.includeAttachments ? t('{backupFileName}, images and files included', { backupFileName: backupFileName(cfg.backupFileBase) }) : t('{backupFileName}, messages only', { backupFileName: backupFileName(cfg.backupFileBase) }))}
                    icon={<FileCog size={15} />}
                    labels={['Include images & files', 'Filename']}
                >
                    <div className="space-y-4 pt-2 pb-1">
                        {/* Filename */}
                        <div>
                            <label className="text-[12px] font-bold" style={{ color: 'var(--cl-muted)' }}>{t('Filename')}</label>
                            <div className="mt-1.5 space-y-1.5">
                                <ClInput
                                    type="text"
                                    value={cfg.backupFileBase}
                                    onChange={e => persist({ backupFileBase: e.target.value })}
                                    placeholder="cipherline-backup"
                                    style={{ width: '100%' }}
                                />
                                <p className="text-[11px]" style={{ color: 'var(--cl-faint)' }}>
                                    {tx('One file, kept up to date: <span>{backupFileName}</span>', { backupFileName: backupFileName(cfg.backupFileBase) }, { span: (chunks) => <span className="font-mono" style={{ color: 'var(--cl-muted)' }}>{chunks}</span> })}
                                </p>
                            </div>
                        </div>

                        {/* Include attachments + per-file size limit */}
                        <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--cl-border)', background: 'rgb(var(--cl-shade-rgb) / .1)' }}>
                            <div className="flex items-center gap-3 px-3.5 py-3">
                                <ImageIcon size={15} style={{ color: 'var(--cl-faint)', flexShrink: 0 }} />
                                <span className="text-[13px] flex-1" style={{ color: 'var(--cl-muted)' }}>{t('Include images & files')}</span>
                                <ClToggle checked={cfg.includeAttachments} onChange={v => persist({ includeAttachments: v })} />
                            </div>
                            <AnimatePresence initial={false}>
                                {cfg.includeAttachments && (
                                    <motion.div {...reveal} className="overflow-hidden">
                                        <div className="px-3.5 pb-3.5 flex items-center gap-3">
                                            <span className="text-[12px] flex-1" style={{ color: 'var(--cl-faint)' }}>{t('Skip files larger than')}</span>
                                            <ClSelect<AttachmentCapKey>
                                                value={bytesToCapKey(cfg.maxAttachmentBytes)}
                                                onChange={k => persist({ maxAttachmentBytes: ATTACHMENT_CAPS[k].bytes })}
                                                options={ATTACHMENT_CAP_OPTIONS}
                                                style={{ width: 160 }}
                                            />
                                        </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>

                    </div>
                </SettingsDisclosure>

                {/* Records this device could not read (a crash, a power loss). Backups still run. */}
                {damagedCount > 0 && (
                    <div className="rounded-xl px-3.5 py-3 text-[12.5px] leading-relaxed" role="status" style={{ border: '1px solid var(--cl-border)', background: 'var(--cl-raise)', color: 'var(--cl-muted)' }}>
                        <div className="font-bold" style={{ color: 'var(--cl-text)' }}>
                            {t('{damagedCount, plural, one {# item on this device couldn’t be read} other {# items on this device couldn’t be read}}', { damagedCount })}</div>
                        <p style={{ margin: '4px 0 0' }}>
                            {t('{damagedCount, plural, one {This usually follows a crash or a power loss. Backups still run and keep your previous backup’s copy of it. To get it back, restore from your backup; Cipherline asks before removing anything.} other {This usually follows a crash or a power loss. Backups still run and keep your previous backup’s copy of them. To get them back, restore from your backup; Cipherline asks before removing anything.}}', { damagedCount })}</p>
                        <div className="mt-2">
                            <ClButton variant="ghost" size="sm" onClick={() => { void onRemoveDamaged(); }} disabled={busy !== null}>{t('Remove damaged items…')}</ClButton>
                        </div>
                    </div>
                )}

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2.5">
                    <ClButton
                        onClick={onBackupNow}
                        disabled={busy !== null || !destinationsReady}
                        loading={busy === 'backup'}
                    >
                        <Upload size={15} />
                        {busy === 'backup' ? (progressLabel || t('Backing up…')) : t('Back up now')}
                    </ClButton>
                    {linked.linked && (
                        <ClButton variant="ghost" onClick={() => { void startRestore('drive'); }} disabled={busy !== null}>
                            <Download size={14} /> {' '}{t('Restore from Drive')}</ClButton>
                    )}
                    <ClButton variant="ghost" onClick={() => { void startRestore('local'); }} disabled={busy !== null}>
                        <FolderOpen size={14} /> {' '}{t('Restore from file')}</ClButton>
                </div>

                {/* Progress / attachments */}
                <AnimatePresence>
                    {busy && progress?.attachments && (
                        <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="text-[11.5px] flex items-center gap-1.5" style={{ color: 'var(--cl-lume-text)', opacity: .8 }}>
                            <Loader2 size={12} className="animate-spin" /> {' '}{t('Bundling attachments {done}/{total}', { done: progress.attachments.done, total: progress.attachments.total })}
                        </motion.div>
                    )}
                </AnimatePresence>

                {/* One bar per destination while "Back up now" runs, then its result for a few seconds */}
                {rows && <BackupProgressBars rows={rows} />}

                {/* Schedule */}
                <div className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--cl-border)', background: 'rgb(var(--cl-shade-rgb) / .15)' }}>
                    <div className="flex items-center gap-3 p-3.5">
                        <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'rgb(var(--cl-bright-rgb) / .05)' }}>
                            <Clock size={15} style={{ color: 'var(--cl-muted)' }} />
                        </div>
                        <div className="flex-1 min-w-0">
                            <div className="text-[13.5px] font-medium" style={{ color: 'var(--cl-text)' }}>{t('Automatic backups')}</div>
                            <div className="text-[11.5px]" style={{ color: 'var(--cl-faint)' }}>{t('Last backup: {lastBackup}', { lastBackup: fmtTime(lastBackup) })}</div>
                        </div>
                        <ClToggle checked={cfg.enabled && !passphraseMissing} onChange={v => handleToggleAuto(v)} />
                    </div>
                    <AnimatePresence initial={false}>
                        {cfg.enabled && (
                            <motion.div {...reveal} className="overflow-hidden">
                                <div className="px-3.5 pb-3.5 space-y-2.5">
                                    {wantLocal && (
                                        <div>
                                            <div className="flex items-center justify-between mb-1">
                                                <label className="text-[11px] flex items-center gap-1.5" style={{ color: 'var(--cl-faint)' }}><Folder size={11} /> {' '}{t('Local folder')}</label>
                                                <span className="text-[10.5px]" style={{ color: 'var(--cl-faint)' }}>
                                                    {(stamps.local?.bytes ? t('Last: {time} · {bytes}', { time: fmtTime(stamps.local?.at ?? null), bytes: fmtBytes(stamps.local.bytes) }) : t('Last: {time}', { time: fmtTime(stamps.local?.at ?? null) }))}
                                                </span>
                                            </div>
                                            <ClSelect<IntervalKey>
                                                value={msToKey(cfg.intervalMs)}
                                                onChange={k => persist({ intervalMs: INTERVALS[k].ms })}
                                                options={INTERVAL_OPTIONS}
                                                style={{ width: '100%' }}
                                            />
                                        </div>
                                    )}
                                    {wantDrive && (
                                        <div>
                                            <div className="flex items-center justify-between mb-1">
                                                <label className="text-[11px] flex items-center gap-1.5" style={{ color: 'var(--cl-faint)' }}><GoogleMark size={11} /> Google Drive</label>
                                                <span className="text-[10.5px]" style={{ color: 'var(--cl-faint)' }}>
                                                    {(stamps.drive?.bytes ? t('Last: {time} · {bytes}', { time: fmtTime(stamps.drive?.at ?? null), bytes: fmtBytes(stamps.drive.bytes) }) : t('Last: {time}', { time: fmtTime(stamps.drive?.at ?? null) }))}
                                                </span>
                                            </div>
                                            <ClSelect<IntervalKey>
                                                value={msToKey(cfg.driveIntervalMs)}
                                                onChange={k => persist({ driveIntervalMs: INTERVALS[k].ms })}
                                                options={INTERVAL_OPTIONS}
                                                style={{ width: '100%' }}
                                            />
                                            <p className="text-[10.5px] mt-1" style={{ color: 'var(--cl-faint)' }}>{t('Uploads the whole file each time — weekly is a sensible default for large backups.')}</p>
                                        </div>
                                    )}
                                    {!destinationsReady && (
                                        <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--cl-glow-text)' }}>
                                            <AlertTriangle size={12} /> {' '}{t('Pick a destination above for scheduled backups to run.')}</div>
                                    )}
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>

            {/* Restore: warning + this backup's password, in one dialog. While
                the stale-backup question is up it steps aside (the password is
                already proven by then) and returns if it needs to. */}
            {stepUp.modal}

            <RestorePasswordModal
                open={!!restorePrompt}
                hidden={!!staleAsk}
                source={restorePrompt?.source ?? 'drive'}
                fileName={restorePrompt?.filePath ? restorePrompt.filePath.split(/[\\/]/).pop() : undefined}
                busy={busy === 'restore'}
                progressLabel={progressLabel ?? undefined}
                progress={progress}
                error={restorePrompt?.error ?? null}
                currentPassword={hasSavedPw ? password : null}
                onSubmit={pw => { void doRestore(pw); }}
                onCancel={() => setRestorePrompt(null)}
                onEdit={() => setRestorePrompt(p => (p && p.error ? { ...p, error: null } : p))}
            />

            {/* Advisory: the file is older than the last backup this device
                wrote here. Info-styled, primary action proceeds. Closing it
                any other way (backdrop, Esc) is a decline, which leaves the
                device untouched — never a silent restore. */}
            <StaleBackupModal warning={staleAsk?.warning ?? null} onDecide={ok => staleAsk?.decide(ok)} />

            {/* Before a backup replaces one holding far more conversations.
                Keeping the existing backup is the default and the dismiss. */}
            <ShrinkBackupModal warning={shrinkAsk?.warning ?? null} onDecide={ok => shrinkAsk?.decide(ok)} />
            <DamagedItemsModal ask={damagedAsk?.ask ?? null} onDecide={ok => damagedAsk?.decide(ok)} />
        </div>
    );
};
