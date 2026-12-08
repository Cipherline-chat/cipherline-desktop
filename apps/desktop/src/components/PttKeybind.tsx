import React, { useEffect, useRef, useState } from 'react';
import { formatCombo } from '../hooks/useKeybinds';
import { ClButton } from './cl';
import { useEscape } from '../hooks/useEscape';
import { setPttUiState } from '../utils/pushToTalk';
import { createHoldKeyRecorder } from '../utils/holdKeys';
import { t } from '../i18n';

/**
 * The push-to-talk key field. ONE component for both places the key is edited
 * (Settings -> Voice & Video and Settings -> Keybinds): both pass the same voice
 * setting's value/setter, so there is a single source of truth and they cannot
 * disagree.
 *
 * A bare modifier is a valid key (the default is Alt): it is committed when the
 * modifier is RELEASED with nothing else pressed, so holding Ctrl to start
 * Ctrl+K does not bind plain Ctrl. Esc cancels (through the shared escape stack,
 * so it wins over Settings' own Escape-to-close).
 */
export const PttKeybind: React.FC<{
    value: string | null;
    onSet: (v: string | null) => void;
    /** What the key does, for screen readers: 'push to talk' (default) or 'push to mute'. */
    what?: string;
    /** Bump (or mount with > 0) to open key capture right away, e.g. when push to talk is switched on with no key. */
    captureSignal?: number;
}> = ({ value, onSet, what = 'push to talk', captureSignal = 0 }) => {
    const [recording, setRecording] = useState(false);
    useEffect(() => { if (captureSignal > 0) setRecording(true); }, [captureSignal]);
    const onSetRef = useRef(onSet);
    useEffect(() => { onSetRef.current = onSet; }, [onSet]);

    useEffect(() => {
        if (!recording) return;
        // The key being recorded must not also open the mic of a call in progress.
        setPttUiState({ recording: true });
        // Physical keys (numpad, Caps Lock, Right Alt / AltGr, any layout) and Mouse 4 / 5 / middle: utils/holdKeys.
        const recorder = createHoldKeyRecorder((combo) => { onSetRef.current(combo); setRecording(false); });
        const onDown = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopPropagation();
            // Escape (any modifiers) is handled entirely by the useEscape layer below:
            // Escape is never itself a bindable push-to-talk key.
            if (e.key === 'Escape') return;
            if (e.repeat) return;
            recorder.keydown(e);
        };
        const onUp = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopPropagation();
            recorder.keyup(e);
        };
        // Middle / back / forward bind the button; a left or right click is left alone (it is how the field is closed).
        const onMouse = (e: MouseEvent) => {
            if (!recorder.mousedown(e)) return;
            e.preventDefault();
            e.stopPropagation();
            // Recording ends on this press, so the listeners below are gone before its release:
            // swallow that one release too (a "back" mouseup would otherwise navigate).
            const once = (u: MouseEvent) => { if (u.button === e.button) { u.preventDefault(); u.stopPropagation(); } };
            window.addEventListener('mouseup', once, { capture: true });
            window.addEventListener('auxclick', once, { capture: true });
            window.setTimeout(() => {
                window.removeEventListener('mouseup', once, { capture: true });
                window.removeEventListener('auxclick', once, { capture: true });
            }, 1500);
        };
        // While recording, the back / forward buttons must not also act (navigate, close a panel).
        const swallowAux = (e: MouseEvent) => { if (e.button === 1 || e.button === 3 || e.button === 4) { e.preventDefault(); e.stopPropagation(); } };
        window.addEventListener('keydown', onDown, { capture: true });
        window.addEventListener('keyup', onUp, { capture: true });
        window.addEventListener('mousedown', onMouse, { capture: true });
        window.addEventListener('mouseup', swallowAux, { capture: true });
        window.addEventListener('auxclick', swallowAux, { capture: true });
        return () => {
            window.removeEventListener('keydown', onDown, { capture: true });
            window.removeEventListener('keyup', onUp, { capture: true });
            window.removeEventListener('mousedown', onMouse, { capture: true });
            window.removeEventListener('mouseup', swallowAux, { capture: true });
            window.removeEventListener('auxclick', swallowAux, { capture: true });
            setPttUiState({ recording: false });
        };
    }, [recording]);

    useEscape(() => setRecording(false), recording);

    return (
        <div className="flex items-center gap-1.5">
            {value && !recording && (
                <ClButton
                    icon
                    variant="ghost"
                    size="sm"
                    onClick={() => onSet(null)}
                    tooltip={t('Clear keybind')}
                >
                    ×
                </ClButton>
            )}
            <button
                type="button"
                onClick={() => setRecording(r => !r)}
                className={`sd-kbd vv-kbd${recording ? ' sd-rec' : ''}`}
                style={{ border: 'none', background: 'none', cursor: 'pointer', padding: 0 }}
                title={recording ? t('Press a key, a combo or a mouse button (middle, 4, 5), then let go. Esc cancels') : t('Click to rebind')}
                aria-label={recording ? t('Recording {what} key, press a key, combo or mouse button, Escape cancels', { what }) : value ? t('{what} key: {combo}. Click to change', { what, combo: formatCombo(value) }) : t('Set {what} key', { what })}
            >
                {recording ? (
                    <i>{t('Press keys…')}</i>
                ) : value ? (
                    formatCombo(value).split(' + ').map((k, i) => <i key={i}>{k}</i>)
                ) : (
                    <i className="vv-kbd-empty">{t('Set keybind')}</i>
                )}
            </button>
        </div>
    );
};
