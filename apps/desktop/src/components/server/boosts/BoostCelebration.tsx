/**
 * The full-screen moment after boosting a server (or buying boosts): the rocket charges, launches, bursts into the tier's
 * colour, and the server's badge and new progress land. All motion is CSS; reduced motion shows the end card only.
 */
import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Rocket } from 'lucide-react';
import { BOOST_APP_LIMITS, boostLevel } from '@cipherline/shared';
import { boostTier } from './BoostBadge';
import { boostProgress } from './BoostBar';
import { useEscape } from '../../../hooks/useEscape';
import { t } from '../../../i18n';
import './boost-badge.css';
import './boost-celebration.css';

/** Fixed scatter (no Math.random in render): angle, distance, delay and size per spark. */
const SPARKS = Array.from({ length: 44 }, (_, i) => ({
    a: (i * 360) / 44 + ((i * 37) % 11),
    d: 140 + ((i * 53) % 190),
    delay: (i % 7) * 30,
    s: 4 + ((i * 13) % 7),
}));
const STARS = Array.from({ length: 36 }, (_, i) => ({ x: (i * 61) % 100, y: (i * 37) % 100, delay: (i * 173) % 2000 }));

export type BoostMoment =
    | { kind: 'boost'; serverName: string; from: number; to: number }
    | { kind: 'bought'; count: number };

export const BoostCelebration: React.FC<{ moment: BoostMoment; onClose: () => void }> = ({ moment, onClose }) => {
    const done = useRef<HTMLButtonElement>(null);
    useEscape(onClose);
    useEffect(() => {
        const opener = document.activeElement;
        done.current?.focus();
        // One button: Tab stays on it rather than reaching the dialog underneath.
        const key = (e: KeyboardEvent) => {
            if (e.key !== 'Tab') return;
            e.preventDefault();
            done.current?.focus();
        };
        window.addEventListener('keydown', key, true);
        return () => {
            window.removeEventListener('keydown', key, true);
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
        };
    }, []);

    const count = moment.kind === 'boost' ? moment.to : moment.count;
    const level = boostLevel(count);
    const now = boostProgress(count);
    const share = (n: number) => (now.next === null ? 1 : Math.min(1, n / now.next));
    const levelledUp = moment.kind === 'boost' && level > boostLevel(moment.from);
    const apps = BOOST_APP_LIMITS[level];
    const title = moment.kind === 'boost' ? t('Server boosted!') : t('Your boosts are ready!');
    const line = moment.kind === 'boost'
        ? moment.serverName
        : t('{count, plural, one {# boost} other {# boosts}}', { count });

    return createPortal(
        <div className="boost-party" data-tier={boostTier(level)} role="dialog" aria-modal="true" aria-label={title} data-testid="boost-celebration" onClick={onClose}>
            <div className="boost-party-sky" aria-hidden="true">
                {STARS.map((s, i) => <i key={i} style={{ left: `${s.x}%`, top: `${s.y}%`, animationDelay: `${s.delay}ms` }} />)}
            </div>
            <div className="boost-party-ship" aria-hidden="true">
                <Rocket size={72} strokeWidth={1.6} />
                <span className="boost-party-flame" />
            </div>
            <div className="boost-party-flash" aria-hidden="true" />
            <div className="boost-party-center" aria-hidden="true">
                <span className="boost-party-ring" /><span className="boost-party-ring is-late" />
                {SPARKS.map((s, i) => (
                    <i key={i} className="boost-party-spark"
                        style={{ '--a': `${s.a}deg`, '--d': `${s.d}px`, width: s.s, height: s.s, animationDelay: `${1500 + s.delay}ms` } as React.CSSProperties} />
                ))}
            </div>
            <div className="boost-party-card" onClick={e => e.stopPropagation()}>
                <span className="boost-party-medal" aria-hidden="true"><Rocket size={46} strokeWidth={2.2} /></span>
                <h2>{title}</h2>
                <p className="boost-party-line">{line}</p>
                {moment.kind === 'boost' && (
                    <div className="boost-party-progress">
                        <span className="boost-party-track">
                            <span style={{
                                // Out of the next level's count, so the bar agrees with the words under it.
                                '--from': `${Math.round(share(moment.from) * 100)}%`,
                                '--to': `${Math.round(share(count) * 100)}%`,
                            } as React.CSSProperties} />
                        </span>
                        <span className="boost-party-count">
                            {now.next === null
                                ? t('{count, plural, one {# boost} other {# boosts}}', { count })
                                : t('{count} of {next} boosts', { count, next: now.next })}
                        </span>
                    </div>
                )}
                {levelledUp && (
                    <p className="boost-party-up">
                        {t('Level up!')} {apps === null ? t('Unlimited apps') : t('{apps} apps', { apps })}
                    </p>
                )}
                <button ref={done} type="button" className="boost-party-done" onClick={onClose}>{t('Awesome')}</button>
            </div>
        </div>,
        document.body,
    );
};

export default BoostCelebration;
