import React, { useRef, useState } from 'react';
import { friendPauseView } from '../utils/modState/joinStates';
import { useCountdown } from '../hooks/useCountdown';
import { ModStateHint } from './modstate/ModState';
import axios from 'axios';
import { API_BASE } from '../constants';
import { useAuth } from '../contexts/AuthContext';
import { UserPlus, CheckCircle2, Bell, Clock } from 'lucide-react';
import { useModalExit } from '../hooks/useModalExit';
import { parseUserTag } from '@cipherline/shared';
import { ClButton, ClInput, ClModal } from './cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError, DialogOk, DialogField } from './dialog/DialogFrame';
import { nudges } from '../utils/firstWeekNudgeStore';
import { isOwnTag, requestMoment } from '../utils/moments';
import { SELF_FRIEND_ERRORS, pickRotating } from '../utils/eggPools';
import { t, tx } from '../i18n';

interface AddFriendModalProps {
    onClose: () => void;
}

export const AddFriendModal: React.FC<AddFriendModalProps> = ({ onClose }) => {
    const { token, user } = useAuth();
    const { closing, handleClose } = useModalExit(onClose, 260);
    const [username, setUsername] = useState('');
    const [isSending, setIsSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState<string | null>(null);
    const selfTries = useRef(0);
    const [pause, setPause] = useState<ReturnType<typeof friendPauseView> | null>(null);
    // Send stays disabled until the date the API named (a live countdown, so it frees itself the moment the pause is over).
    const pauseClock = useCountdown(pause?.disabledUntil ?? null);
    const pauseBlocksSend = !!pause && pause.disabledUntil !== null && !pauseClock.done;

    const handleSendRequest = async (e: React.FormEvent) => {
        e.preventDefault();
        const input = username.trim();
        if (!input) {
            setError(t('Please enter a username'));
            return;
        }
        const parsed = parseUserTag(input);
        if (!parsed) {
            setError(t('Format: Username#1234'));
            return;
        }
        // Your own tag: never sent (the server would only refuse it). The
        // error slot says so plainly; the full-screen moment is the joke.
        if (isOwnTag(parsed, user)) {
            setError(pickRotating(SELF_FRIEND_ERRORS, selfTries.current++));
            requestMoment('self-friend');
            return;
        }

        setIsSending(true);
        setError(null);
        setSuccess(null);

        try {
            await axios.post(`${API_BASE}/friends/request`, {
                target_username: parsed.username,
                target_discriminator: parsed.discriminator,
            }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            nudges.notify({ kind: 'friend_request_sent' });
            setSuccess(t('Friend request sent to {input}!', { input }));
            setUsername('');
            setTimeout(() => { handleClose(); }, 1500);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (err: any) {
            const d = err?.response?.data;
            // A server-imposed pause (newcomer wait / lockdown): a calm hint inside the dialog, never a bare error (SPEC 9.3 rows 13, 13a).
            if (d?.code === 'FRIEND_REQUEST_SERVER_RESTRICTED') setPause(friendPauseView(d, parsed.username, Date.now()));
            else setError(d?.message || t('Failed to send friend request'));
        } finally {
            setIsSending(false);
        }
    };

    return (
        <ClModal open={!closing} onClose={handleClose} width={440} label={t('Add a friend')} cardClassName="dlg-card">
            <form onSubmit={handleSendRequest} className="dlg-form" noValidate>
                <DialogHeader
                    tone={success ? 'ok' : 'default'}
                    icon={success ? <CheckCircle2 size={19} strokeWidth={2.2} /> : <UserPlus size={19} strokeWidth={2.2} />}
                    title={t('Add a friend')}
                    subtitle={t('Send a request using their full tag.')}
                />
                <DialogBody>
                    <DialogField label={t('Their tag')} htmlFor="add-friend-tag" help={<>{tx('Looks like <b>Username#1234</b>', undefined, { b: (chunks) => <b style={{ color: 'var(--cl-text, var(--cl-text))' }}>{chunks}</b> })}</>}>
                        <ClInput
                            id="add-friend-tag"
                            type="text"
                            value={username}
                            onChange={e => { setUsername(e.target.value); setError(null); setPause(null); }}
                            placeholder={t('Username#1234')}
                            autoFocus
                            autoComplete="off"
                            spellCheck={false}
                            disabled={isSending || !!success}
                        />
                    </DialogField>
                </DialogBody>
                {pause && (
                    <div style={{ padding: '0 20px 12px' }}>
                        <ModStateHint icon={<Clock size={16} aria-hidden="true" />} testId="ms-friend-pause">
                            <b>{pause.title}</b><div className="ms-hint__tail">{pause.body}</div>
                        </ModStateHint>
                    </div>
                )}
                {error && <DialogError>{error}</DialogError>}
                {success && <DialogOk>{success}</DialogOk>}
                <DialogFooter hint={<><Bell size={13} /><span>{t('They’ll be notified')}</span></>}>
                    <ClButton type="button" variant="ghost" size="sm" disabled={isSending} onClick={handleClose}>
                        {t('Cancel')}</ClButton>
                    <ClButton type="submit" size="sm" disabled={isSending || !username.trim() || !!success || pauseBlocksSend} loading={isSending}>
                        {t('Send request')}</ClButton>
                </DialogFooter>
            </form>
        </ClModal>
    );
};
