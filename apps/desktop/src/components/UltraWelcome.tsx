/** The desktop apps' wrapper for the Ultra celebration (cl/ultra): words, sound, Escape, motion settings. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Rocket, MonitorUp, Gauge, AudioLines, Mic, Sparkles } from 'lucide-react';
import cipherlineMark from '../assets/cipherline-mark.svg';
import { UltraCelebration } from './cl/ultra/UltraCelebration';
import { useNotificationPrefsSafe } from '../contexts/NotificationContext';
import { useEscape } from '../hooks/useEscape';
import { playSound } from '../utils/notificationSounds';
import { celebrationReducedNow } from '../utils/a11y/motionPrefs';
import * as i18n from '../i18n';

const PERKS = [
    { icon: <Rocket size={24} aria-hidden="true" />, get title() { return i18n.t('2 free boosts'); }, get detail() { return i18n.t('Every month'); } },
    { icon: <MonitorUp size={24} aria-hidden="true" />, get title() { return i18n.t('120 FPS'); }, get detail() { return i18n.t('Screen share'); } },
    { icon: <Gauge size={24} aria-hidden="true" />, get title() { return i18n.t('Higher bitrate'); }, get detail() { return i18n.t('Sharper shares'); } },
    { icon: <AudioLines size={24} aria-hidden="true" />, get title() { return i18n.t('Richer audio'); }, get detail() { return i18n.t('Higher quality calls'); } },
    { icon: <Mic size={24} aria-hidden="true" />, get title() { return i18n.t('Stereo mic'); }, get detail() { return i18n.t('Heard in stereo'); } },
    { icon: <Sparkles size={24} aria-hidden="true" />, get title() { return i18n.t('More coming'); }, get detail() { return i18n.t('New things land here'); } },
];

export const UltraWelcome: React.FC<{ onClose: () => void; name?: string | null }> = ({ onClose, name }) => {
    const [reduced] = useState(() => { try { return celebrationReducedNow(); } catch { return false; } });
    const since = useMemo(() => new Date().toLocaleString('en-US', { month: 'short', year: 'numeric' }).toUpperCase(), []);
    const notifPrefs = useNotificationPrefsSafe();
    const closeRef = useRef<(() => void) | null>(null);
    const trimmed = (name ?? '').trim();
    // The fanfare lands with the gem.
    useEffect(() => {
        const t = setTimeout(() => playSound('celebration', notifPrefs?.prefs), reduced ? 0 : 1250);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEscape(() => { closeRef.current?.(); });
    return (
        <UltraCelebration
            onClose={onClose} closeRef={closeRef} reduced={reduced} mark={cipherlineMark}
            name={trimmed || i18n.t('You')} since={since} perks={PERKS}
            title={trimmed
                ? i18n.tx('You’re <em>Ultra</em>, {trimmed}.', { trimmed }, { em: (chunks) => <em>{chunks}</em> })
                : i18n.tx('You’re <em>Ultra</em>.', undefined, { em: (chunks) => <em>{chunks}</em> })}
            subtitle={i18n.t('The top of Cipherline is yours.')}
            text={{ cta: i18n.t('Let’s go'), skip: i18n.t('Skip'), member: i18n.t('Member'), since: i18n.t('Since') }}
        />
    );
};

export default UltraWelcome;
