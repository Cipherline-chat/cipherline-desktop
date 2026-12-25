import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LogOut } from 'lucide-react';
import { ClButton } from './cl';
import SlottedCodeInput, { type SlottedCodeInputHandle } from './SlottedCodeInput';
import { useAuth } from '../contexts/AuthContext';
import { SCREEN_LOCK_LOCKOUT_MS, SCREEN_LOCK_MAX_ATTEMPTS, type ScreenLockHook } from '../hooks/useScreenLock';
import LockScreenField from './LockScreenField';
import { isolateFromLock, trapTabWithin } from '../utils/lockIsolation';
import { useTheme } from '../theme/engine';
import '../styles/screen-lock.css';
import { t } from '../i18n';

/**
 * The padlock. Drawn here (not an icon-font glyph) so the shackle can move and
 * the whole thing can take the state of the lock: lume when waiting, red after a
 * wrong PIN or while cooling down. Body and shackle colours read a `--sl-*`
 * variable first and fall back to the Dark value written here: Light and High
 * contrast light set them from theme tokens (styles/screen-lock.css), the dark
 * themes set none. The keyhole is the Keys mascot's navy ink in every theme, so
 * it reads as a hole on any body colour.
 */
const Padlock: React.FC<{ state: 'idle' | 'typing' | 'bad' | 'cool' }> = ({ state }) => {
    const bad = state === 'bad' || state === 'cool';
    const top = bad ? 'var(--sl-bad-top, #FF8A85)' : 'var(--sl-top, #5CF0DC)';
    const bottom = bad ? 'var(--sl-bad-bottom, #E5484D)' : 'var(--sl-bottom, #14B8A4)';
    const shackle = bad ? 'var(--sl-bad-shackle, #FF8A85)' : 'var(--sl-shackle, #A7F3EA)';
    return (
        <div className={`sl-lock${state === 'bad' ? ' is-bad' : ''}${state === 'cool' ? ' is-cool' : ''}${state === 'typing' ? ' is-typing' : ''}`} aria-hidden="true">
            <div className="sl-lock-glow" />
            <svg className="sl-lock-svg" viewBox="0 0 96 96" fill="none">
                <defs>
                    <linearGradient id="sl-body" x1="48" y1="40" x2="48" y2="88" gradientUnits="userSpaceOnUse">
                        <stop offset="0" style={{ stopColor: top }} />
                        <stop offset="1" style={{ stopColor: bottom }} />
                    </linearGradient>
                </defs>
                {/* Shackle: a rounded arch that disappears into the body. */}
                <path
                    className="sl-shackle"
                    d="M30 46 V33 a18 18 0 0 1 36 0 V46"
                    style={{ stroke: shackle }}
                    strokeWidth="7"
                    strokeLinecap="round"
                />
                {/* Body */}
                <rect x="17" y="42" width="62" height="46" rx="15" fill="url(#sl-body)" />
                {/* Top-edge sheen */}
                <path d="M21 56 a13 13 0 0 1 13 -12 h28" style={{ stroke: 'var(--cl-pure-white)' }} strokeOpacity=".28" strokeWidth="2.4" strokeLinecap="round" />
                {/* Keyhole */}
                <circle cx="48" cy="62" r="6.2" style={{ fill: 'var(--cl-keys-ink)' }} />
                <rect x="45.4" y="64" width="5.2" height="12" rx="2.6" style={{ fill: 'var(--cl-keys-ink)' }} />
            </svg>
        </div>
    );
};

/**
 * Light-scheme backdrop art (Light, High contrast light, light custom themes):
 * the website's light look instead of Dark's sea of dots. The soft peach /
 * mint / amber washes on the cream ground are painted by `.sl-root`
 * (styles/screen-lock.css); these are the few slow-bobbing dots of the site's
 * closing card. Decorative only: High contrast hides them, reduced motion
 * stills them.
 */
const LightArt: React.FC = () => (
    <div className="sl-art" aria-hidden="true">
        <span className="sl-art-dot sl-art-dot--amber" />
        <span className="sl-art-dot sl-art-dot--teal" />
        <span className="sl-art-dot sl-art-dot--coral" />
        <span className="sl-art-dot sl-art-dot--mint" />
    </div>
);

/**
 * Full-viewport gate shown whenever `screenLock.isLocked` is true — visually
 * mirrors StorageLockedScreen's language, but this blocks VIEWING/interacting
 * with the UI only. It does not pause the WebSocket, notifications, or any
 * background sync (matches Signal Desktop / Slack's screen lock, not a full
 * app suspend). Mounted inside Dashboard at the highest z-index in the app so
 * it covers every modal, portal, and call-panel node.
 *
 * Covering is not enough: while it is mounted everything ELSE in the document
 * is made inert + aria-hidden (utils/lockIsolation.ts), so Tab, clicks and
 * assistive tech cannot reach the composer or any control behind it. Focus
 * moves to the PIN field, wraps inside this overlay, and on unlock returns to
 * whatever had it (or to the body if that is gone).
 */
const ScreenLockOverlay: React.FC<{
    screenLock: ScreenLockHook;
    /** The page-drawn window buttons (Linux fallback only): the title bar's own are behind the lock. */
    windowControls?: React.ReactNode;
}> = ({ screenLock, windowControls }) => {
    const { logout } = useAuth();
    const [pin, setPin] = useState('');
    const [error, setError] = useState(false);
    const [wrongShown, setWrongShown] = useState(false);
    const [busy, setBusy] = useState(false);
    const [confirmingSignOut, setConfirmingSignOut] = useState(false);
    const [cooldownSecs, setCooldownSecs] = useState(0);
    const [fieldLive, setFieldLive] = useState(false);
    // Light-scheme themes get their own backdrop (LightArt) and never start the dot field.
    const lightScheme = useTheme().scheme === 'light';
    const codeInputRef = useRef<SlottedCodeInputHandle>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    // What had focus when the lock came up (read once, before this mounts).
    const [focusBefore] = useState<Element | null>(() => {
        const a = typeof document !== 'undefined' ? document.activeElement : null;
        return a && a !== document.body ? a : null;
    });

    // Isolate the rest of the document, move focus to the PIN field, and undo
    // both on unlock. Layout effect: no frame where the app is both uncovered
    // by inert and reachable.
    useLayoutEffect(() => {
        const root = rootRef.current;
        if (!root) return;
        const release = isolateFromLock(root);
        const untrap = trapTabWithin(root);
        codeInputRef.current?.focus();
        return () => {
            untrap();
            release();
            const el = focusBefore as HTMLElement | null;
            if (el && el.isConnected && typeof el.focus === 'function') el.focus({ preventScroll: true });
            else (document.activeElement as HTMLElement | null)?.blur?.();
        };
    }, [focusBefore]);

    // Refocus the hidden PIN input whenever the Cipherline window regains OS
    // focus (alt-tab back, click the taskbar icon, etc.) — SlottedCodeInput's
    // own window-focus listener skips this while noAutoPaste is set (that
    // flag is about disabling clipboard auto-fill, not refocusing).
    useEffect(() => {
        const refocus = () => codeInputRef.current?.focus();
        window.addEventListener('focus', refocus);
        return () => window.removeEventListener('focus', refocus);
    }, []);

    // Live countdown while locked out from repeated wrong attempts. Resets
    // cooldownSecs back to 0 in the cleanup (not the effect body) so leaving
    // the locked-out state — cooldown expiring or lockedOutUntil clearing on
    // a successful unlock — doesn't call setState synchronously mid-effect.
    useEffect(() => {
        if (!screenLock.lockedOutUntil) return;
        const tick = () => {
            const remaining = Math.max(0, Math.ceil((screenLock.lockedOutUntil! - Date.now()) / 1000));
            setCooldownSecs(remaining);
        };
        tick();
        const id = window.setInterval(tick, 250);
        return () => { window.clearInterval(id); setCooldownSecs(0); };
    }, [screenLock.lockedOutUntil]);

    // The PIN input is disabled during the cooldown, which drops its focus, and
    // nothing gave it back: after the 30 s you had to click before typing. Hand
    // focus back the moment the cooldown ends (the input is enabled by then:
    // effects run after the commit that re-enables it).
    const prevCooldown = useRef(0);
    useEffect(() => {
        const was = prevCooldown.current;
        prevCooldown.current = cooldownSecs;
        if (was > 0 && cooldownSecs === 0) {
            setWrongShown(false); // the count starts over: no stale "Wrong PIN" under a fresh set of tries
            codeInputRef.current?.focus();
        }
    }, [cooldownSecs]);

    const attempt = async (code: string) => {
        if (busy || cooldownSecs > 0) return;
        setBusy(true);
        const ok = await screenLock.unlock(code);
        setBusy(false);
        if (!ok) {
            setError(true);
            setWrongShown(true);
            setPin('');
            setTimeout(() => setError(false), 500);
        }
    };

    // The red flash (`error`) lasts 500 ms; the message stays until the next digit
    // is typed, so it can actually be read (it used to vanish with the flash).
    const onPinChange = (v: string) => {
        if (v.length > 0) setWrongShown(false);
        setPin(v);
    };
    const triesLeft = Math.max(0, SCREEN_LOCK_MAX_ATTEMPTS - screenLock.attempts);
    const lockoutSecs = Math.round(SCREEN_LOCK_LOCKOUT_MS / 1000);
    const statusText = cooldownSecs > 0
        ? t('Too many attempts. Try again in {cooldownSecs}s.', { cooldownSecs })
        : wrongShown
            ? t('{triesLeft, plural, one {Wrong PIN. 1 try left, then a {lockoutSecs}-second wait.} other {Wrong PIN. # tries left.}}', { lockoutSecs, triesLeft })
            : '';

    const handleForgotPin = () => {
        screenLock.forgotPinReset();
        logout('Screen Lock was reset. Sign in again to continue.');
    };

    const lockState: 'idle' | 'typing' | 'bad' | 'cool' =
        cooldownSecs > 0 ? 'cool' : error ? 'bad' : pin.length > 0 ? 'typing' : 'idle';

    return (
        <div
            ref={rootRef}
            data-screen-lock
            // The backdrop is painted by `.sl-root` (styles/screen-lock.css):
            // always an opaque theme colour; in the dark themes the loading
            // screen's own gradient once its dots are up (`is-live`: they are
            // drawn on a transparent canvas), in the light ones the light art.
            className={`sl-root${fieldLive ? ' is-live' : ''}`}
            onClick={() => codeInputRef.current?.focus()}
            style={{
                position: 'fixed', inset: 0, zIndex: 999999,
                display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
                overflow: 'hidden',
            }}
        >
            {windowControls && (
                <div className="no-drag" style={{ position: 'absolute', top: 3, right: 12, zIndex: 2 }}>{windowControls}</div>
            )}

            {/* Dark-scheme themes: the loading screen's dots, behind everything
                (see LockScreenField). Light-scheme themes never start it (its
                light-on-dark dots are made for the deep) and draw LightArt. */}
            {lightScheme ? <LightArt /> : <LockScreenField onLive={setFieldLive} />}

            <div className="sl-stage">
                <Padlock state={lockState} />

                <h1
                    style={{
                        margin: '0 0 6px', textAlign: 'center',
                        fontFamily: 'var(--cl-font-display)', fontWeight: 600, fontSize: 26,
                        letterSpacing: '-.005em', color: 'var(--cl-text)',
                    }}
                >
                    {t('Cipherline is locked')}</h1>
                <p style={{ margin: '0 0 18px', textAlign: 'center', fontSize: 14, color: 'var(--cl-faint)' }}>
                    {t('Enter your PIN to unlock.')}</p>

                <div className="sl-panel">
                    <SlottedCodeInput
                        ref={codeInputRef}
                        value={pin}
                        onChange={onPinChange}
                        onAutoSubmit={attempt}
                        disabled={busy || cooldownSecs > 0}
                        error={error}
                        noAutoPaste
                        mask
                        length={screenLock.settings.pinLength}
                    />

                    <p className={`sl-status${statusText ? ' is-bad' : ''}`} role="status">
                        {statusText}
                    </p>

                    <div className="sl-divider" />

                    {!confirmingSignOut ? (
                        <button type="button" className="sl-forgot" onClick={() => setConfirmingSignOut(true)}>
                            {t('Forgot your PIN?')}</button>
                    ) : (
                        <>
                            <p style={{ fontSize: 12, color: 'var(--cl-muted)', margin: '0 0 10px', lineHeight: 1.5, textAlign: 'center' }}>
                                {t('This turns Screen Lock off and signs you out on this device. Nothing else is lost. Sign back in with your account password to pick up where you left off.')}</p>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <ClButton fullWidth variant="ghost" onClick={() => setConfirmingSignOut(false)}>
                                    {t('Cancel')}</ClButton>
                                <ClButton fullWidth variant="danger" onClick={handleForgotPin}>
                                    <LogOut size={14} style={{ marginRight: 6 }} />
                                    {t('Sign out')}</ClButton>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

export default ScreenLockOverlay;
