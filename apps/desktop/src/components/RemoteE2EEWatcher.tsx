import { useEffect, useRef } from 'react';
import { useRoomContext } from '@livekit/components-react';
import axios from 'axios';
import { API_BASE } from '../constants';
import { watchRemoteE2EE, type RemoteEncryptionSnapshot } from '../utils/remoteE2EEWatch';

/**
 * Reports which REMOTE participants are publishing unencrypted media.
 *
 * Sibling to `E2EEActivator`, and deliberately its opposite number:
 * `E2EEActivator` enforces (and ends the call on a local failure), this only
 * observes. See utils/remoteE2EEWatch.ts for why remote plaintext must not be
 * fatal — refusing would make calling anyone on an older build impossible,
 * and our builds are unsigned so "they'll have auto-updated" is not safe.
 *
 * Must live inside <LiveKitRoom> for useRoomContext. Unlike E2EEActivator it
 * has no ordering requirement — it reads state the SDK already maintains, and
 * seeds itself from the current roster on mount, so mounting late only costs
 * a render, never a missed participant.
 *
 * Mounted UNCONDITIONALLY, including on a keyless call. A keyless call is one
 * where WE are the unencrypted party, and the peers we can still observe are
 * worth reporting either way; gating this on `keyB64` would blind the one
 * case where the local side is already known-bad.
 */
/** Re-report the same peer at most this often (the server keeps reports for 2 minutes and counts each reporter once). */
const REPORT_EVERY_MS = 90_000;

export const RemoteE2EEWatcher = ({ onChange, apiToken }: {
    onChange: (snapshot: RemoteEncryptionSnapshot) => void;
    /** Account token: when present, a peer whose frames stay unreadable is reported to the server's decrypt-failure quorum. */
    apiToken?: string;
}) => {
    const room = useRoomContext();
    // Latest-value ref so a re-render of CallPane (which recreates the inline
    // callback) never re-subscribes — the watch is keyed on the Room alone.
    const onChangeRef = useRef(onChange);
    useEffect(() => { onChangeRef.current = onChange; });

    const tokenRef = useRef(apiToken);
    useEffect(() => { tokenRef.current = apiToken; });
    const snapRef = useRef<RemoteEncryptionSnapshot | null>(null);
    const lastReportRef = useRef(new Map<string, number>());

    useEffect(() => {
        const reportNow = () => {
            const snapshot = snapRef.current;
            if (!snapshot) return;
            const token = tokenRef.current;
            if (token && snapshot.undecryptableIdentities.length > 0) {
                const others = [...room.remoteParticipants.values()].filter(p => !snapshot.undecryptableIdentities.includes(p.identity)).length;
                const now = Date.now();
                if (others >= 1) {
                    for (const id of snapshot.undecryptableIdentities) {
                        if (now - (lastReportRef.current.get(id) ?? 0) < REPORT_EVERY_MS) continue;
                        lastReportRef.current.set(id, now);
                        void axios.post(`${API_BASE}/calls/decrypt-report`, { room: room.name, publisher_id: id, ok_peers: others },
                            { headers: { Authorization: `Bearer ${token}` }, timeout: 8000 }).catch(() => undefined);
                    }
                }
            }
        };
        // A failure that persists never changes the snapshot again, so re-evaluate on a slow timer too.
        const timer = window.setInterval(reportNow, REPORT_EVERY_MS);
        const stop = watchRemoteE2EE(room, (snapshot) => {
            // Decrypt-failure report (server flag CALL_DECRYPT_QUORUM, off by default, so this is a no-op until it is on).
            // The snapshot lists a peer only after the watch has held the failure for ~75 s. Report only while we
            // still read at least one OTHER peer: if everything fails, the problem is OUR key, not one publisher.
            // Fire-and-forget: nothing about the call depends on the answer, and the server never reveals its verdict.
            snapRef.current = snapshot;
            reportNow();
            if (snapshot.anyUnencrypted) {
                // One line per state change, not per frame — the watch
                // de-duplicates, so this cannot spam.
                console.warn(
                    '[CallPane] participant(s) publishing UNENCRYPTED media:',
                    snapshot.unencryptedIdentities.join(', '),
                );
            }
            onChangeRef.current(snapshot);
        });
        return () => { window.clearInterval(timer); stop(); };
    }, [room]);

    return null;
};
