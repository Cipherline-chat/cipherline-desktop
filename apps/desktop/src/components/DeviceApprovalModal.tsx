/**
 * DeviceApprovalModal — an APPROVED device decides whether a new device may
 * join the account (DEVICE_APPROVAL_REQUIRED=enforce).
 *
 * What makes the decision safe, in the order the user meets it:
 *
 *  - The user must TYPE the six digits the new device is showing. They cannot
 *    be read off this screen (it shows none), so approving needs the new
 *    device in front of you — a stranger's request cannot be approved by
 *    reflex. The digits are re-derived here from the identity key and nonce
 *    the server relayed; if the relay swapped the key, what the human typed
 *    from the new device will not match and approval is refused locally.
 *  - Approving is an Ed25519 signature by THIS device's identity key
 *    (electron/device-approval-keys.ts); the server verifies it against the
 *    key it has pinned for this device. A bearer token alone cannot approve.
 *  - "This wasn't me" denies AND prompts a password change: a request nobody
 *    here made means someone holds the password or a session token.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Monitor, Smartphone, ShieldAlert, ShieldCheck, Clock, AlertTriangle } from 'lucide-react';
import { ClButton } from './ClButton';
import { ClModal } from './cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from './dialog/DialogFrame';
import { DialogForm, DialogStack, DialogNote, DialogCopy } from './dialog/DialogExtras';
import SlottedCodeInput from './SlottedCodeInput';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import {
    approvePendingDevice, codeForRequest, denyPendingDevice, describeApprovalError, formatCountdown,
    networkHint, platformLabel, secondsUntil, type ApprovalOutcome, type PendingDeviceRequest,
} from '../utils/deviceApproval';
import * as i18n from '../i18n';

interface Props {
    request: PendingDeviceRequest;
    /** User closed it without deciding ("Not now"): the request stays pending. */
    onClose: () => void;
    /** The request ended by a decision (or turned out to be over). */
    onResolved: (deviceId: string, outcome: ApprovalOutcome) => void;
    /** "This wasn't me": the request was denied; the host shows the
     *  change-your-password follow-up (it must outlive this dialog, which the
     *  host unmounts as soon as the request leaves its queue). */
    onNotMe: (request: PendingDeviceRequest) => void;
}

function PlatformIcon({ platform }: { platform: string }) {
    const p = (platform || '').toLowerCase();
    return p === 'ios' || p === 'android' ? <Smartphone size={19} strokeWidth={2.2} /> : <Monitor size={19} strokeWidth={2.2} />;
}

type Busy = null | 'approve' | 'deny' | 'notme';

export const DeviceApprovalModal: React.FC<Props> = ({ request, onClose, onResolved, onNotMe }) => {
    const { token, userId, deviceId } = useAuth();
    const toast = useToast();
    const [typed, setTyped] = useState('');
    const [busy, setBusy] = useState<Busy>(null);
    const [error, setError] = useState('');
    const [codeError, setCodeError] = useState(false);
    const [mismatches, setMismatches] = useState(0);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const alive = useRef(true);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

    useEffect(() => {
        const t = setInterval(() => setNowMs(Date.now()), 1000);
        return () => clearInterval(t);
    }, []);

    const remaining = secondsUntil(request.expires_at, nowMs);
    const expired = remaining !== null && remaining <= 0;
    const resetScheduled = !!request.reset_due_at;
    const net = networkHint(request.ip_hint);
    const ctx = useMemo(() => (token && userId && deviceId ? { token, userId, deviceId } : null), [token, userId, deviceId]);

    const flashCodeError = () => {
        setCodeError(true);
        setTimeout(() => { if (alive.current) { setCodeError(false); setTyped(''); } }, 900);
    };

    const handleApprove = async () => {
        if (!ctx || busy || typed.length !== 6) return;
        setError(''); setBusy('approve');
        try {
            const derived = await codeForRequest(ctx.userId, request);
            if (typed !== derived) {
                // Local refusal: nothing is sent. A wrong digit and a swapped key
                // look the same from here, so say what to do about the second.
                const n = mismatches + 1;
                setMismatches(n);
                setError(n >= 3
                    ? i18n.t('That still doesn\'t match. If you\'re reading the code correctly off the new device, deny this request.')
                    : i18n.t('That doesn\'t match the code on the new device. Check the digits and try again.'));
                flashCodeError();
                return;
            }
            await approvePendingDevice(ctx, request, derived);
            toast.push({ kind: 'success', title: i18n.t('Device approved'), message: i18n.t('{device_name} can now use your account.', { device_name: request.device_name }) });
            onResolved(request.device_id, 'approved');
        } catch (e) {
            const d = describeApprovalError(e);
            setError(d.attemptsLeft != null ? i18n.t('{attemptsLeft, plural, one {{message} # try left.} other {{message} # tries left.}}', { message: d.message, attemptsLeft: d.attemptsLeft }) : d.message);
            if (d.kind === 'locked') onResolved(request.device_id, 'denied');
            else if (d.kind === 'expired') onResolved(request.device_id, 'expired');
            else if (d.kind === 'code_mismatch') flashCodeError();
        } finally {
            if (alive.current) setBusy(null);
        }
    };

    const handleDeny = async (notMe: boolean) => {
        if (!ctx || busy) return;
        setError(''); setBusy(notMe ? 'notme' : 'deny');
        try {
            await denyPendingDevice(ctx, request);
            if (notMe) {
                onNotMe(request);
            } else {
                toast.push({ kind: 'info', title: i18n.t('Request denied'), message: i18n.t('{device_name} was signed out.', { device_name: request.device_name }) });
                onResolved(request.device_id, 'denied');
            }
        } catch (e) {
            const d = describeApprovalError(e);
            if (d.kind === 'expired') onResolved(request.device_id, 'expired');
            else setError(d.message);
        } finally {
            if (alive.current) setBusy(null);
        }
    };

    return (
        <ClModal open onClose={busy ? () => undefined : onClose} width={520} label={i18n.t('Approve new device')} closeOnOverlay={false} cardClassName="dlg-card">
            <DialogHeader
                icon={<PlatformIcon platform={request.platform} />}
                title={i18n.t('A new device wants to join')}
                subtitle={i18n.t('Only approve it if you started this sign-in just now.')}
            />
            <DialogForm onSubmit={() => { void handleApprove(); }}>
                <DialogBody className="dlg-body--scroll">
                    <DialogStack>
                        <dl className="dlg-kv">
                            <dt>{i18n.t('Device')}</dt>
                            <dd>{request.device_name}</dd>
                            <dt>{i18n.t('Platform')}</dt>
                            <dd>{platformLabel(request.platform)}</dd>
                            {net && (<>
                                <dt>{i18n.t('Network')}</dt>
                                <dd>{net}</dd>
                            </>)}
                            <dt>{i18n.t('Expires')}</dt>
                            <dd style={expired ? { color: 'var(--cl-flash-text)' } : undefined}>
                                <Clock size={12} style={{ display: 'inline', marginRight: 4, verticalAlign: '-1px' }} />
                                {resetScheduled ? i18n.t('in about a day (reset requested)') : expired ? 'expired' : formatCountdown(remaining ?? 0)}
                            </dd>
                        </dl>

                        {resetScheduled && (
                            <DialogNote tone="warn" icon={<AlertTriangle size={15} aria-hidden />}>
                                {i18n.tx('This device asked to <b>reset your devices</b> — it says it can\'t reach any of them. If you can read this, you can simply deny it, or approve it below. Doing nothing and leaving every device unused for a day would sign them all out.', undefined, { b: (chunks) => <b>{chunks}</b> })}</DialogNote>
                        )}

                        {!expired && (
                            <DialogStack tight>
                                <DialogCopy>{i18n.t('Enter the 6-digit code shown on the new device:')}</DialogCopy>
                                <div style={{ display: 'flex', justifyContent: 'center' }}>
                                    <SlottedCodeInput
                                        value={typed} onChange={setTyped} disabled={!!busy} error={codeError} noAutoPaste
                                    />
                                </div>
                            </DialogStack>
                        )}
                    </DialogStack>
                </DialogBody>
                {error && <DialogError>{error}</DialogError>}
                <DialogFooter hint={
                    <ClButton variant="danger" size="sm" disabled={!!busy || !ctx} loading={busy === 'notme'} onClick={() => handleDeny(true)}>
                        <ShieldAlert size={14} /> {' '}{i18n.t('This wasn\'t me')}</ClButton>
                }>
                    <ClButton variant="ghost" size="sm" disabled={!!busy} onClick={onClose}>{i18n.t('Not now')}</ClButton>
                    <ClButton variant="ghost" size="sm" disabled={!!busy || !ctx} loading={busy === 'deny'} onClick={() => handleDeny(false)}>{i18n.t('Deny')}</ClButton>
                    <ClButton
                        type="submit" variant="primary" size="sm" loading={busy === 'approve'}
                        disabled={!!busy || !ctx || expired || typed.length !== 6}
                    >
                        <ShieldCheck size={14} /> {' '}{i18n.t('Approve')}</ClButton>
                </DialogFooter>
            </DialogForm>
        </ClModal>
    );
};

/**
 * Shown after "This wasn't me": the device is gone and never saw a message,
 * but it only got as far as asking because someone holds the password or a
 * session token — so the next step is a password change (which also revokes
 * every other still-pending device server-side).
 */
export const DeviceRemovedNotice: React.FC<{
    deviceName: string; onChangePassword: () => void; onLater: () => void;
}> = ({ deviceName, onChangePassword, onLater }) => (
    <ClModal open onClose={onLater} width={460} label={i18n.t('Device removed')} closeOnOverlay={false} cardClassName="dlg-card dlg-tone-danger">
        <DialogHeader
            icon={<ShieldAlert size={19} strokeWidth={2.2} />}
            title={i18n.t('We removed that device')}
            subtitle={i18n.t('It was signed out and never saw your messages.')}
        />
        <DialogBody>
            <DialogCopy>
                {i18n.tx('<b>{deviceName}</b> was signed out and never saw any of your messages. Because it got as far as asking, someone may know your password — change it now. That also removes any other device still waiting for approval.', { deviceName }, { b: (chunks) => <b>{chunks}</b> })}</DialogCopy>
        </DialogBody>
        <DialogFooter hint={<>{i18n.t('Recommended: change your password now')}</>}>
            <ClButton variant="ghost" size="sm" onClick={onLater}>{i18n.t('Later')}</ClButton>
            <ClButton variant="primary" size="sm" onClick={onChangePassword}>{i18n.t('Change password')}</ClButton>
        </DialogFooter>
    </ClModal>
);

export default DeviceApprovalModal;
