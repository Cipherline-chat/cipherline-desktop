import { Lock } from 'lucide-react';
import { useLockdownState } from './lockdownModStore';
import '../../../styles/mod-lockdown.css';

/**
 * A server's rail tile while it is locked down: a red ring and a small lock (owner 2026-12-01: "the whole server turns red"). Subscribes
 * itself, so the Dashboard's rail map stays a plain render. Known for a server once this device has seen its `server:lockdown` event or
 * opened it (the status GET); a lockdown started while the app was closed shows the moment the server is opened.
 */
export function RailLockdownMark({ serverId }: { serverId: string }) {
    const { on } = useLockdownState(serverId);
    if (!on) return null;
    return (
        <>
            <span className="ld-rail-ring" aria-hidden="true" data-testid="rail-lockdown-ring" />
            <span className="ld-rail-lock" aria-hidden="true"><Lock size={10} strokeWidth={2.6} /></span>
        </>
    );
}
