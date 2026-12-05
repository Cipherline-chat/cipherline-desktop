import type { SafetySettings } from '../../utils/safety';
import { LiftLockdownSheet, LockdownSheet } from './lockdown/LockdownSheet';

/**
 * The red Lockdown button's sheets. Kept as the stable names every caller already uses (Safety page, Moderation desk quick action,
 * Mod inbox, the Ctrl+Shift+L shortcut); the dialogs themselves live in ./lockdown/LockdownSheet.tsx (mod-mode lockdown upgrade:
 * choose chat and/or joins, exempt roles, "What will change" preview, saved preset, partial lift). Anything that is not already
 * holding these components opens them through `openLockdownDialog(serverId)` (./lockdown/lockdownBus.ts).
 */
interface StartProps {
    open: boolean;
    onClose: () => void;
    serverId: string;
    serverName: string;
    token: string | null;
    /** Unused since the upgrade: the dialog pre-fills from the server's saved preset (the preview call). Kept for callers. */
    settings?: SafetySettings | null;
    onChanged: () => void;
}

export function StartLockdownDialog({ open, onClose, serverId, serverName, token, onChanged }: StartProps) {
    return <LockdownSheet open={open} onClose={onClose} serverId={serverId} serverName={serverName} token={token} onChanged={onChanged} />;
}

interface EndProps { open: boolean; onClose: () => void; serverId: string; token: string | null; onChanged: () => void }

export function EndLockdownDialog({ open, onClose, serverId, token, onChanged }: EndProps) {
    return <LiftLockdownSheet open={open} onClose={onClose} serverId={serverId} token={token} onChanged={onChanged} />;
}
