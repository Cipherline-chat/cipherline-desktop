import React, { useState } from 'react';
import { Lock, LockKeyholeOpen, KeyRound, TimerReset, Monitor } from 'lucide-react';
import { ClButton, ClToggle, ClSelect, ClModal, ClSegment } from './cl';
import SlottedCodeInput from './SlottedCodeInput';
import type { ScreenLockHook } from '../hooks/useScreenLock';
import { TIMEOUT_OPTIONS } from '../hooks/useScreenLock';
import type { KeybindHook } from '../hooks/useKeybinds';
import { formatCombo } from '../hooks/useKeybinds';
import { useNotificationPrefsSafe } from '../contexts/NotificationContext';
import { LockPreviewSuggestion } from './LockPreviewSuggestion';
import { HIDDEN_PREVIEW, previewShowsMessageText } from '../utils/lockPreviewSuggestion';
import { ClNote } from './cl/ClNote';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from './dialog/DialogFrame';
import '../styles/dialog-extras.css';
import { t } from '../i18n';

type Flow =
    | { kind: 'none' }
    // 'choose' picks 4 vs 6 digits before the PIN itself is typed.
    | { kind: 'setup'; step: 'choose' | 'enter' | 'confirm'; pinLength: 4 | 6; first: string }
    | { kind: 'change'; step: 'current' | 'choose' | 'new'; current: string; pinLength: 4 | 6 }
    | { kind: 'disable' };

/**
 * Privacy & Safety → Screen Lock. A local, PIN-gated overlay for "walked away
 * from your desk" — see useScreenLock.ts for the threat model (a UI gate, not
 * an extra layer of at-rest encryption; nothing here touches the server).
 */
const ScreenLockSettings: React.FC<{ screenLock: ScreenLockHook; keybinds: KeybindHook }> = ({ screenLock, keybinds }) => {
    const { settings } = screenLock;
    const [flow, setFlow] = useState<Flow>({ kind: 'none' });
    const [pin, setPin] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    // One-shot "hide message previews?" card, raised only by a successful
    // first-time setup (never change-PIN / disable). 'done' is the brief
    // confirmation after Hide. Not persisted: it is per enable action.
    const [previewSuggest, setPreviewSuggest] = useState<null | 'offer' | 'done'>(null);
    // Outside a NotificationProvider (isolated renders) there are no prefs to
    // read or write, so the suggestion simply never appears.
    const notif = useNotificationPrefsSafe();

    const closeFlow = () => { setFlow({ kind: 'none' }); setPin(''); setError(null); setBusy(false); };

    const lockCombo = keybinds.binds['lock-screen'];

    // ── Setup (first-time PIN) ──────────────────────────────────────────────
    const submitSetupChoose = (len: 4 | 6) => {
        setFlow({ kind: 'setup', step: 'enter', pinLength: len, first: '' });
    };
    const submitSetupEnter = async (code: string) => {
        if (flow.kind !== 'setup') return;
        setFlow({ kind: 'setup', step: 'confirm', pinLength: flow.pinLength, first: code });
        setPin('');
        setError(null);
    };
    const submitSetupConfirm = async (code: string) => {
        if (flow.kind !== 'setup') return;
        if (code !== flow.first) {
            setError(t('PINs didn\'t match. Let\'s try again.'));
            setFlow({ kind: 'setup', step: 'enter', pinLength: flow.pinLength, first: '' });
            setPin('');
            return;
        }
        setBusy(true);
        await screenLock.setPin(code, flow.pinLength);
        // Only suggest when the toast would currently carry message text.
        // OS previews otherwise keep following the user's notification
        // settings - this is a nudge, never a forced change.
        setPreviewSuggest(notif && previewShowsMessageText(notif.prefs.show_preview) ? 'offer' : null);
        closeFlow();
    };

    // ── Change PIN (requires current) ───────────────────────────────────────
    // The current PIN is only staged here — changePin() below is what actually
    // verifies it (against the encrypted verifier) before committing the new one.
    // pinLength defaults to the CURRENT length (this is an edit of an existing
    // choice, not a fresh setup) and is overwritten if the user picks a new one
    // at the 'choose' step.
    const submitChangeCurrent = async (code: string) => {
        setFlow({ kind: 'change', step: 'choose', current: code, pinLength: settings.pinLength });
        setPin('');
        setError(null);
    };
    const submitChangeChoose = (len: 4 | 6) => {
        if (flow.kind !== 'change') return;
        setFlow({ ...flow, step: 'new', pinLength: len });
    };
    const submitChangeNew = async (code: string) => {
        if (flow.kind !== 'change') return;
        setBusy(true);
        const ok = await screenLock.changePin(flow.current, code, flow.pinLength);
        setBusy(false);
        if (!ok) {
            setError(t('Current PIN was incorrect.'));
            setFlow({ kind: 'none' });
            setPin('');
            return;
        }
        closeFlow();
    };

    // ── Disable (requires current PIN) ──────────────────────────────────────
    const submitDisable = async (code: string) => {
        setBusy(true);
        const ok = await screenLock.disable(code);
        setBusy(false);
        if (!ok) {
            setError(t('Wrong PIN.'));
            setPin('');
            return;
        }
        setPreviewSuggest(null);
        closeFlow();
    };

    const modalTitle =
        flow.kind === 'setup' && flow.step === 'choose'  ? t('Choose your PIN length') :
        flow.kind === 'setup' && flow.step === 'enter'   ? t('Choose a {pinLength}-digit PIN', { pinLength: flow.pinLength }) :
        flow.kind === 'setup' && flow.step === 'confirm' ? t('Confirm your PIN') :
        flow.kind === 'change' && flow.step === 'current' ? t('Enter your current PIN') :
        flow.kind === 'change' && flow.step === 'choose' ? t('Choose your PIN length') :
        flow.kind === 'change' && flow.step === 'new'    ? t('Choose a new {pinLength}-digit PIN', { pinLength: flow.pinLength }) :
        flow.kind === 'disable'                          ? t('Enter your PIN to turn off Screen Lock') :
        '';

    // 'choose' steps are driven by ClSegment.onChange directly (see the modal
    // body below), not by SlottedCodeInput's onAutoSubmit — no entry here.
    const modalOnSubmit =
        flow.kind === 'setup' && flow.step === 'enter'   ? submitSetupEnter :
        flow.kind === 'setup' && flow.step === 'confirm' ? submitSetupConfirm :
        flow.kind === 'change' && flow.step === 'current' ? submitChangeCurrent :
        flow.kind === 'change' && flow.step === 'new'    ? submitChangeNew :
        flow.kind === 'disable'                          ? submitDisable :
        undefined;

    const isChooseStep = (flow.kind === 'setup' || flow.kind === 'change') && flow.step === 'choose';

    const modalSubtitle =
        isChooseStep                                      ? t('4 digits is quicker to type; 6 is harder to guess over your shoulder.') :
        flow.kind === 'setup' && flow.step === 'enter'    ? t('Pick digits you\'ll remember — there\'s no PIN recovery beyond signing out.') :
        flow.kind === 'setup' && flow.step === 'confirm'  ? t('Type the same PIN once more.') :
        flow.kind === 'change' && flow.step === 'current' ? t('We need your current PIN before you can change it.') :
        flow.kind === 'change' && flow.step === 'new'     ? t('Pick digits you\'ll remember.') :
        flow.kind === 'disable'                           ? t('Enter your PIN to stop requiring it.') :
        undefined;

    const continueLabel =
        flow.kind === 'setup' && flow.step === 'confirm' ? t('Set PIN') :
        flow.kind === 'change' && flow.step === 'new'    ? t('Change PIN') :
        flow.kind === 'disable'                          ? t('Turn off') :
        t('Continue');

    // The keypad auto-submits when its last digit lands; this button is the same
    // action for anyone who prefers to press it (and the only way forward from
    // the length picker, where the highlighted length is taken as it stands).
    const onContinue = () => {
        if (isChooseStep) {
            const len = (flow as { pinLength: 4 | 6 }).pinLength;
            if (flow.kind === 'setup') submitSetupChoose(len);
            else submitChangeChoose(len);
            return;
        }
        if (pin.length === activeStepLength) void modalOnSubmit?.(pin);
    };

    // Length to show in the active step's SlottedCodeInput: the *current*
    // stored length when verifying an existing PIN (disable; change's
    // 'current' step, whose flow.pinLength is seeded from settings.pinLength
    // anyway), otherwise the length just chosen for a new/changed PIN.
    const activeStepLength: 4 | 6 =
        flow.kind === 'disable' ? settings.pinLength :
        'pinLength' in flow ? flow.pinLength : 6;

    return (
        <>
            <div className="sd-card">
                <h3>{t('Screen Lock')}</h3>
                <p className="sd-sub">
                    {t('A local PIN gate for when you walk away from your desk. It\'s a screen — not extra encryption — your messages stay protected the same way whether it\'s on or off.')}</p>

                <div className="sd-row" style={{ borderTop: 'none' }}>
                    <span className={`sd-tile${settings.enabled ? '' : ' sd-tile--dim'}`}>
                        {settings.enabled ? <Lock size={16} /> : <LockKeyholeOpen size={16} />}
                    </span>
                    <div className="sd-rl">
                        <b>{t('Require a PIN to use Cipherline')}</b>
                        <span>{(settings.enabled ? t('A {pinLength}-digit PIN is set on this device.', { pinLength: settings.pinLength }) : t('Off — set a PIN to turn this on.'))}</span>
                    </div>
                    <div className="sd-rc">
                        {settings.enabled ? (
                            <ClButton size="sm" variant="ghost" onClick={() => setFlow({ kind: 'disable' })}>{t('Turn off')}</ClButton>
                        ) : (
                            <ClButton size="sm" onClick={() => setFlow({ kind: 'setup', step: 'choose', pinLength: 6, first: '' })}>{t('Set up')}</ClButton>
                        )}
                    </div>
                </div>

                {settings.enabled && previewSuggest === 'offer' && (
                    <LockPreviewSuggestion
                        onHide={() => { notif?.updatePrefs({ show_preview: HIDDEN_PREVIEW }); setPreviewSuggest('done'); }}
                        onKeep={() => setPreviewSuggest(null)}
                    />
                )}
                {settings.enabled && previewSuggest === 'done' && (
                    <div className="px-0 pt-3 pb-3" data-testid="lock-preview-done">
                        <ClNote>{t('Message previews hidden. Notifications will say “New message”. Change this any time in Notifications settings.')}</ClNote>
                    </div>
                )}

                {settings.enabled && (
                    <>
                        <div className="sd-row">
                            <span className="sd-tile"><KeyRound size={16} /></span>
                            <div className="sd-rl">
                                <b>{t('Change PIN')}</b>
                                <span>{t('You\'ll need your current PIN.')}</span>
                            </div>
                            <div className="sd-rc">
                                <ClButton size="sm" variant="ghost" onClick={() => setFlow({ kind: 'change', step: 'current', current: '', pinLength: settings.pinLength })}>
                                    {t('Change')}</ClButton>
                            </div>
                        </div>

                        <div className="sd-row">
                            <span className="sd-tile"><TimerReset size={16} /></span>
                            <div className="sd-rl">
                                <b>{t('Lock after inactivity')}</b>
                                <span>{t('Locks automatically after this long without a click or keystroke in Cipherline — even if you\'re busy in another app. It waits while you\'re watching a video.')}</span>
                            </div>
                            <div className="sd-rc">
                                <ClSelect
                                    value={String(settings.timeoutMinutes)}
                                    onChange={v => screenLock.setTimeoutMinutes(Number(v))}
                                    options={TIMEOUT_OPTIONS.map(o => ({ value: String(o.value), label: o.label }))}
                                    style={{ width: 180 }}
                                />
                            </div>
                        </div>

                        <div className="sd-row">
                            <span className={`sd-tile${settings.lockOnOsLock ? '' : ' sd-tile--dim'}`}><Monitor size={16} /></span>
                            <div className="sd-rl">
                                <b>{t('Lock with your screen lock')}</b>
                                <span>{t('Also lock Cipherline whenever Windows/macOS locks or your computer sleeps.')}</span>
                            </div>
                            <div className="sd-rc">
                                <ClToggle checked={settings.lockOnOsLock} onChange={screenLock.setLockOnOsLock} />
                            </div>
                        </div>

                        <div className="sd-row">
                            <span className="sd-tile"><Lock size={16} /></span>
                            <div className="sd-rl">
                                <b>{t('Lock instantly')}</b>
                                <span>
                                    {t('Keybind:')}{' '}<b style={{ color: 'var(--cl-text)' }}>{lockCombo ? formatCombo(lockCombo) : t('Not set')}</b>
                                    {' '}{t('— change it in Keybinds. Works even when Cipherline isn\'t focused.')}</span>
                            </div>
                            <div className="sd-rc">
                                <ClButton size="sm" variant="ghost" onClick={screenLock.lockNow}>{t('Lock now')}</ClButton>
                            </div>
                        </div>
                    </>
                )}
            </div>

            <ClModal open={flow.kind !== 'none'} onClose={closeFlow} width={420} label={modalTitle} cardClassName="dlg-card">
                <DialogHeader
                    icon={flow.kind === 'disable' ? <LockKeyholeOpen size={19} strokeWidth={2.2} /> : <Lock size={19} strokeWidth={2.2} />}
                    title={flow.kind === 'disable' ? t('Turn off Screen Lock') : modalTitle}
                    subtitle={modalSubtitle}
                />
                <DialogBody className="dlg-body--center">
                    <div style={{ margin: '6px 0 4px', width: '100%', display: 'flex', justifyContent: 'center' }}>
                        {isChooseStep ? (
                            // Picking a length advances the flow immediately — no separate
                            // confirm button, same as how SlottedCodeInput's onAutoSubmit
                            // already auto-advances every other step in this modal. The
                            // Continue button below takes the highlighted length as-is (the
                            // default 6 can't be "picked" by clicking it, since ClSegment
                            // only fires on a change).
                            <ClSegment<'4' | '6'>
                                value={String((flow as { pinLength: 4 | 6 }).pinLength) as '4' | '6'}
                                onChange={v => {
                                    const len = Number(v) as 4 | 6;
                                    if (flow.kind === 'setup') submitSetupChoose(len);
                                    else submitChangeChoose(len);
                                }}
                                options={[
                                    { value: '4', label: t('4 digits') },
                                    { value: '6', label: t('6 digits') },
                                ]}
                            />
                        ) : (
                            <SlottedCodeInput
                                key={`${flow.kind}-${'step' in flow ? flow.step : ''}`}
                                value={pin}
                                onChange={setPin}
                                onAutoSubmit={modalOnSubmit}
                                disabled={busy}
                                noAutoPaste
                                mask
                                length={activeStepLength}
                            />
                        )}
                    </div>
                </DialogBody>
                {error && <DialogError>{error}</DialogError>}
                <DialogFooter hint={<><Lock size={13} aria-hidden /> {' '}{t('Stays on this device')}</>}>
                    <ClButton variant="ghost" size="sm" onClick={closeFlow} disabled={busy}>{t('Cancel')}</ClButton>
                    <ClButton
                        size="sm"
                        loading={busy}
                        disabled={busy || (!isChooseStep && pin.length !== activeStepLength)}
                        onClick={onContinue}
                    >
                        {continueLabel}
                    </ClButton>
                </DialogFooter>
            </ClModal>
        </>
    );
};

export default ScreenLockSettings;
