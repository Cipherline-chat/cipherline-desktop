import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Laptop } from 'lucide-react';
import { ClButton } from './ClButton';
import { ClBanner } from './ClBanner';
import type { OwnDeviceAlert as Alert } from '../utils/ownDeviceLedger';
import { t, tx } from '../i18n';

/**
 * The own-device alarm: the Dashboard half of the ghost-device fix
 * (docs/ghost-device.md §2.5).
 *
 * A device on your account that you never confirmed receives every message
 * you send and receive. Nothing else in the app tells you it exists, so this
 * banner stays until each device is answered. "Later" hides it for this
 * session only, never durably.
 *
 * Every new device gets its own row. When the server adds a ghost at the
 * moment you add a real device, you see TWO rows, and that is the whole point.
 */

export interface OwnDeviceName { device_name?: string; platform?: string; created_at?: string }

/**
 * Where a "Not me — remove it" stands. `removed` is set only once a fresh
 * complete listing no longer shows the device, never on the revoke's 200 alone,
 * so "signed out and removed" is never claimed for a device the server still
 * lists. `name` is captured at click time: the device drops out of
 * GET /devices once revoked, so the label would otherwise fall back to an id.
 */
export interface OwnDeviceRemoval { state: 'removing' | 'removed' | 'failed'; name?: OwnDeviceName }

interface Props {
    alerts: Alert[];
    selfKeyMismatch: boolean;
    unreviewedBaseline: string[];
    names: Record<string, OwnDeviceName>;
    onConfirm: (deviceId: string, pub: string) => void;
    onReject: (deviceId: string, pub: string) => void;
    onReviewed: () => void;
    onManage: () => void;
    removals?: Record<string, OwnDeviceRemoval>;
    /** Clears the "signed out and removed" confirmation. */
    onRemovedDone?: () => void;
}

const NO_REMOVALS: Record<string, OwnDeviceRemoval> = {};

function label(id: string, names: Record<string, OwnDeviceName>, removals: Record<string, OwnDeviceRemoval> = NO_REMOVALS): string {
    const n = names[id] ?? removals[id]?.name;
    if (n?.device_name) return n.platform ? `${n.device_name} (${n.platform})` : n.device_name;
    return t('Device •••{replace}', { replace: id.replace(/-/g, '').slice(-4) });
}

function ago(ms: number): string {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 90) return t('just now');
    const m = Math.round(s / 60);
    if (m < 90) return t('{m} minutes ago', { m });
    const h = Math.round(m / 60);
    if (h < 36) return t('{h} hours ago', { h });
    return t('{round} days ago', { round: Math.round(h / 24) });
}

export const OwnDeviceAlert: React.FC<Props> = ({
    alerts, selfKeyMismatch, unreviewedBaseline, names, onConfirm, onReject, onReviewed, onManage,
    removals = NO_REMOVALS, onRemovedDone,
}) => {
    const [hidden, setHidden] = useState(false);
    const danger = alerts.length > 0 || selfKeyMismatch;
    const alertIds = new Set(alerts.map(a => a.device_id));
    const removedIds = Object.keys(removals).filter(id => removals[id].state === 'removed' && !alertIds.has(id));
    const removedText = t('{count, plural, one {{label} was signed out and removed.} other {# devices were signed out and removed.}}', { label: removedIds.length ? label(removedIds[0], names, removals) : '', count: removedIds.length });

    // The confirmation for a removal must show even if "Hide until next launch"
    // was used on the alarm earlier: it is the answer to the click just made.
    if (!danger && removedIds.length > 0) {
        return (
            <ClBanner
                id="own-device-removed"
                tone="success"
                priority={90}
                testId="own-device-removed"
                icon={<CheckCircle2 size={15} />}
                title={removedText}
                description={t('{count, plural, one {It can no longer read your messages. If you didn\'t add it, change your password.} other {They can no longer read your messages. If you didn\'t add them, change your password.}}', { count: removedIds.length })}
                actions={[
                    { key: 'manage', label: t('Manage devices'), variant: 'ghost', onClick: onManage },
                    { key: 'done', label: t('Done'), variant: 'primary', onClick: onRemovedDone },
                ]}
                onDismiss={onRemovedDone}
            />
        );
    }

    if (hidden || (!danger && unreviewedBaseline.length === 0)) return null;

    if (!danger) {
        return (
            <ClBanner
                id="own-device-review"
                tone="info"
                priority={45}
                testId="own-device-review"
                icon={<Laptop size={15} />}
                title={t('Cipherline now alerts you when a device is added to your account.')}
                description={<>
                    {t('These are the')}{' '}{unreviewedBaseline.length + 1} {' '}{t('devices on it today: this device, {map}. If one isn\'t yours, remove it and change your password.', { map: unreviewedBaseline.map(id => label(id, names, removals)).join(', ') })}</>}
                actions={[
                    { key: 'manage', label: t('Manage devices'), variant: 'ghost', onClick: onManage },
                    { key: 'reviewed', label: t('Looks right'), variant: 'primary', onClick: onReviewed },
                ]}
            />
        );
    }

    const alertsHead = alerts.length === 1
        ? 'A device on your account needs your attention.'
        : `${alerts.length} devices on your account need your attention.`;
    const alertsBody = "A device receives every message you send and receive. If one isn't yours, remove it and change your password.";

    return (
        <ClBanner
            id="own-device-alert"
            tone="danger"
            priority={100}
            testId="own-device-alert"
            icon={<AlertTriangle size={15} />}
            title={selfKeyMismatch ? t('The server is publishing a key for this device that this device does not hold.') : alertsHead}
            description={selfKeyMismatch
                ? t('Messages sent to that key are not reaching this device, and could be read by whoever holds it. Don\'t share your verification code or send anything sensitive until this is resolved.')
                : alertsBody}
            dismissLabel="Hide until next launch"
            onDismiss={() => setHidden(true)}
        >
            {selfKeyMismatch && alerts.length > 0 && (
                <p className="m-0 mb-2">
                    <strong className="text-cl-text">{alertsHead}</strong> {alertsBody}
                </p>
            )}
            {alerts.map(a => {
                const removal = removals[a.device_id]?.state;
                return (
                <div key={a.device_id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-1" data-testid="own-device-alert-row">
                    <span className="min-w-0">
                        <strong className="text-cl-text">{label(a.device_id, names, removals)}</strong>
                        {' · '}
                        {removal === 'removing'
                            ? t('signing it out…')
                            : removal === 'failed'
                            ? t('couldn\'t remove it. Check your connection and try again.')
                            : a.kind === 'key_changed'
                            ? t('now presents a different key')
                            : a.kind === 'rejected_still_listed'
                                ? t('you said this is not yours, and it is still on your account')
                                : t('added {first_seen}', { first_seen: ago(a.first_seen) })}
                        {a.gone && ' ' + t('(no longer listed)')}
                    </span>
                    <span className="flex gap-2 shrink-0">
                        <ClButton size="sm" variant="danger" loading={removal === 'removing'} onClick={() => onReject(a.device_id, a.pub)}>
                            {(removal === 'failed' ? t('Try again') : t('Not me — remove it'))}
                        </ClButton>
                        {a.kind !== 'rejected_still_listed' && removal === undefined && (
                            <ClButton size="sm" variant="ghost" onClick={() => onConfirm(a.device_id, a.pub)}>
                                {t('This was me')}</ClButton>
                        )}
                    </span>
                </div>
                );
            })}
            {removedIds.map(id => (
                <div key={id} className="flex items-center gap-2 py-1" data-testid="own-device-removed-row">
                    <CheckCircle2 size={14} className="text-cl-ok shrink-0" aria-hidden />
                    <span className="min-w-0">
                        {tx('<strong>{label}</strong> · signed out and removed', { label: label(id, names, removals) }, { strong: (chunks) => <strong className="text-cl-text">{chunks}</strong> })}</span>
                </div>
            ))}
        </ClBanner>
    );
};
