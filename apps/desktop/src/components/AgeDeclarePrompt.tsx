/**
 * AgeDeclarePrompt: the one-time "Confirm your date of birth" dialog for accounts made before the under-18
 * flag (owner decision A6, 2026-12-11; contract docs/specs/under18-flag-contract.md).
 *
 * Shown when /auth/me says `age_status: 'unknown'`, after the app has settled and nothing else owns the
 * screen (`blocked`). "Not now" hides it for the rest of this launch; it comes back next launch, and right
 * away when something calls `requestAgePrompt()` (utils/ageDeclare.ts) (an adults-only action answered AGE_ADULT_REQUIRED
 * with `age_status: 'unknown'`). Until it is answered the server applies the under-18 rules.
 *
 * The date of birth lives only in this component's state and the one POST; it is cleared when the dialog
 * closes and never written anywhere on the device. The server keeps no date of birth either.
 */
import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Calendar, ShieldCheck, Lock } from 'lucide-react';
import { ClModal } from './cl';
import { ClButton } from './ClButton';
import { DialogHeader, DialogBody, DialogFooter } from './dialog/DialogFrame';
import { DialogForm } from './dialog/DialogExtras';
import { DatePicker } from './DatePicker';
import { useAuth } from '../contexts/AuthContext';
import { apiUrl } from '../utils/apiPath';
import { t } from '../i18n';
import { AGE_PROMPT_EVENT, ageDeclareError } from '../utils/ageDeclare';

/** Let the app settle after boot before anything pops (same as the other one-shot prompts). */
const SETTLE_MS = 4000;

export const AgeDeclarePromptView: React.FC<{
    open: boolean;
    busy: boolean;
    error: string | null;
    dob: string;
    onDob: (v: string) => void;
    onSubmit: () => void;
    onLater: () => void;
}> = ({ open, busy, error, dob, onDob, onSubmit, onLater }) => (
    <ClModal open={open} onClose={() => { if (!busy) onLater(); }} width={440} closeOnOverlay={false} label={t('Confirm your date of birth')} cardClassName="dlg-card dlg-card--popover">
        <div data-testid="age-declare-prompt">
            <DialogHeader
                icon={<ShieldCheck size={19} strokeWidth={2.2} />}
                title={t('Confirm your date of birth')}
                subtitle={t('Cipherline never kept the date of birth you entered when you signed up, so we need to ask once more whether you\'re 18 or older. We\'re asking to meet EU and UK rules that protect younger users.')}
            />
            <DialogForm onSubmit={() => { if (!busy && dob) onSubmit(); }}>
                <DialogBody>
                    <DatePicker icon={<Calendar size={15} />} placeholder={t('Date of birth (MM/DD/YYYY)')} ariaLabel={t('Date of birth')} value={dob} onChange={onDob} disabled={busy} />
                    <div className="dlg-field-error" role="alert" aria-live="assertive" style={{ marginTop: 8 }} data-testid="age-declare-error">
                        {error}
                    </div>
                    <div className="text-cl-muted" style={{ marginTop: 10, fontSize: 12.5, lineHeight: 1.45 }}>
                        {t('We still don\'t keep it. We use it to check your age, then discard it. If you\'re under 18, we keep only the month you turn 18.')}
                    </div>
                </DialogBody>
                <DialogFooter hint={<><Lock size={13} aria-hidden /> {' '}{t('Only you see this')}</>}>
                    <ClButton type="button" variant="ghost" size="sm" onClick={onLater} disabled={busy}>{t('Not now')}</ClButton>
                    <ClButton type="submit" size="sm" loading={busy} disabled={busy || !dob}>{t('Continue')}</ClButton>
                </DialogFooter>
            </DialogForm>
        </div>
    </ClModal>
);

export const AgeDeclarePrompt: React.FC<{ blocked: boolean }> = ({ blocked }) => {
    const { user, token, refreshProfile } = useAuth();
    const unknown = user?.age_status === 'unknown';
    const [settled, setSettled] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const [dob, setDob] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const id = window.setTimeout(() => setSettled(true), SETTLE_MS);
        return () => window.clearTimeout(id);
    }, []);
    useEffect(() => {
        const ask = () => setDismissed(false);
        window.addEventListener(AGE_PROMPT_EVENT, ask);
        return () => window.removeEventListener(AGE_PROMPT_EVENT, ask);
    }, []);

    const open = unknown && settled && !dismissed && !blocked && !!token;

    const later = () => { setDismissed(true); setDob(''); setError(null); };
    const submit = async () => {
        if (busy || !dob || !token) return;
        setBusy(true);
        setError(null);
        try {
            await axios.post(apiUrl`/account/age`, { dob }, { headers: { Authorization: `Bearer ${token}` } });
            setDob('');
            await refreshProfile();
            setDismissed(true);
        } catch (e) {
            const status = (e as { response?: { status?: number } })?.response?.status;
            // 503: the server is not ready for this yet. Hide it for this launch, say nothing.
            if (status === 503) { later(); return; }
            setError(ageDeclareError(e));
        } finally {
            setBusy(false);
        }
    };

    return <AgeDeclarePromptView open={open} busy={busy} error={error} dob={dob} onDob={(v) => { setDob(v); setError(null); }} onSubmit={() => { void submit(); }} onLater={later} />;
};

export default AgeDeclarePrompt;
