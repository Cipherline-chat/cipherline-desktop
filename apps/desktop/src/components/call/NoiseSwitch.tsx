import React from 'react';
import ReactDOM from 'react-dom';
import { AudioLines } from 'lucide-react';
import type { VoiceSettingsHook } from '../../hooks/useVoiceSettings';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import { useEscape } from '../../hooks/useEscape';
import { computeTooltipPlacement, type TooltipPlacement } from '../cl/tooltipPlacement';
import { clAudioLatencyMs, clNativeStrongLatencyMs } from '../../utils/clAudioLatency';
import { formatLatencyMs } from '../../utils/nsLatency';
import { nsChoiceOf, pickNsChoice, NS_CHOICES, type NsChoice } from '../../utils/callNoiseSwitch';
import { useViewWindow } from '../../contexts/ViewWindowContext';
import { t } from '../../i18n';

/**
 * The call dock's noise-suppression switch (owner, 2026-12-13: "a control that switches noise suppression between
 * heavy and light ... a button that expands into a small switcher"). It sits in the dock's status row, right of the
 * ping: a small pill naming the level now on (the label hides on narrow panels, index.css "Call dock"), which opens
 * a three-way switch above it: Off / Light / Strong ("heavy" in the owner's words; the app has called it Strong
 * since 10-19, in Settings and in the "Switch to Strong" prompt, so it says Strong here too).
 *
 * No new audio processing: it writes the SAME two settings as Settings → Voice processing → Noise suppression
 * (useVoiceSettings noiseSuppression + noiseSuppressionMode), which the voice processor already applies live
 * mid-call (voiceProcessor.updateSettings), and which CallPane's "Lots of background noise → Switch" toast writes.
 *
 * Both desktop clients (Electron, Cipherline Next) render this one component.
 */
export const NoiseSwitch: React.FC<{ voice?: VoiceSettingsHook }> = ({ voice }) => {
    const [open, setOpen] = React.useState(false);
    const [place, setPlace] = React.useState<TooltipPlacement | null>(null);
    const btnRef = React.useRef<HTMLButtonElement>(null);
    const panelRef = React.useRef<HTMLDivElement>(null);
    const panelId = React.useId();
    const view = useViewWindow(); // the app's window, or the call's own

    const current: NsChoice = voice ? nsChoiceOf(voice.settings) : 'off';

    useDismissOnOutsideClick(
        React.useCallback((n: Node) => !!panelRef.current?.contains(n) || !!btnRef.current?.contains(n), []),
        open,
        () => setOpen(false),
    );

    // Esc closes the switcher (and only the switcher: the shared stack, so it does not also leave fullscreen).
    useEscape(React.useCallback(() => { setOpen(false); btnRef.current?.focus(); }, []), open);

    const position = React.useCallback(() => {
        if (!btnRef.current || !panelRef.current) return;
        const a = btnRef.current.getBoundingClientRect();
        const p = panelRef.current.getBoundingClientRect();
        setPlace(computeTooltipPlacement(
            { left: a.left, top: a.top, width: a.width, height: a.height },
            { width: p.width, height: p.height },
            { width: view.innerWidth, height: view.innerHeight },
            { preferred: 'top', gap: 8 },
        ));
    }, [view]);
    React.useLayoutEffect(() => { if (open) position(); }, [open, position]);
    React.useEffect(() => {
        if (!open) return;
        view.addEventListener('resize', position);
        return () => view.removeEventListener('resize', position);
    }, [open, position, view]);
    // Opening puts focus on the level that is on, so arrows + Enter work straight away.
    React.useEffect(() => {
        if (open && place) panelRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    }, [open, place]);

    if (!voice) return null;

    const label = (c: NsChoice) => c === 'off' ? t('Off')
        // Its own message id, as in Settings: 'Light' alone is the theme name.
        : c === 'light' ? t('{level, select, light {Light} other {Light}}', { level: 'light' })
        : t('Strong');
    const note = (c: NsChoice) => c === 'off' ? t('Your mic as it is')
        : t('Adds {latency}', { latency: formatLatencyMs(c === 'light' ? clAudioLatencyMs('light') : clNativeStrongLatencyMs()) });

    const choose = (c: NsChoice) => {
        pickNsChoice(voice, c);
        setOpen(false);
        btnRef.current?.focus();
    };

    const onPanelKey = (e: React.KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const btns = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
        const i = btns.indexOf(view.document.activeElement as HTMLButtonElement);
        const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
        btns[(i + step + btns.length) % btns.length]?.focus();
    };

    const title = t('Noise suppression: {level}. Click to change', { level: label(current) });

    return (
        <>
            <button
                ref={btnRef}
                type="button"
                className="cl-ns-switch"
                data-ns={current}
                data-testid="call-ns-switch"
                aria-haspopup="true"
                aria-expanded={open}
                aria-controls={open ? panelId : undefined}
                aria-label={title}
                title={title}
                onClick={() => { setPlace(null); setOpen(v => !v); }}
            >
                <AudioLines aria-hidden="true" />
                <span className="cl-ns-switch-label">{label(current)}</span>
            </button>
            {open && ReactDOM.createPortal(
                <div
                    ref={panelRef}
                    id={panelId}
                    className="cl-ns-panel"
                    role="radiogroup"
                    aria-label={t('Noise suppression')}
                    data-testid="call-ns-panel"
                    onKeyDown={onPanelKey}
                    style={{
                        left: place ? place.left : -9999,
                        top: place ? place.top : -9999,
                        visibility: place ? 'visible' : 'hidden',
                    }}
                >
                    <div className="cl-ns-panel-title">{t('Noise suppression')}</div>
                    <div className="cl-ns-seg">
                        {NS_CHOICES.map(c => (
                            <button
                                key={c}
                                type="button"
                                role="radio"
                                aria-checked={current === c}
                                tabIndex={current === c ? 0 : -1}
                                data-ns={c}
                                className="cl-ns-opt"
                                onClick={() => choose(c)}
                            >
                                <span className="cl-ns-opt-name">{label(c)}</span>
                                <span className="cl-ns-opt-note">{note(c)}</span>
                            </button>
                        ))}
                    </div>
                </div>,
                view.document.body,
            )}
        </>
    );
};
