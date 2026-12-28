/**
 * The bar under a server's name: how far its boosts are toward the next level. Hovering or focusing it spells out the
 * numbers; clicking it opens "Boost this server".
 */
import React from 'react';
import { BOOST_APP_LIMITS, BOOST_LEVEL_THRESHOLDS, boostLevel, type BoostLevel } from '@cipherline/shared';
import { boostTier } from './BoostBadge';
import { t } from '../../../i18n';
import './boost-badge.css';

/** `fraction`: how far from the level it has to the next one (the timeline's segment). `filled`: "2 of 6" as a third (bars). */
export function boostProgress(count: number) {
    const level = boostLevel(count);
    if (level === 3) return { level, next: null, fraction: 1, filled: 1, toward: level };
    const from = level === 0 ? 0 : BOOST_LEVEL_THRESHOLDS[level - 1];
    const next = BOOST_LEVEL_THRESHOLDS[level];
    return { level, next, fraction: (count - from) / (next - from), filled: count / next, toward: (level + 1) as BoostLevel };
}

export const BoostBar: React.FC<{ count: number; onClick: () => void }> = ({ count, onClick }) => {
    const { next, filled, toward } = boostProgress(count);
    const apps = BOOST_APP_LIMITS[toward];
    const counted = next === null
        ? t('{count, plural, one {# boost} other {# boosts}}', { count })
        : t('{count} of {next} boosts', { count, next });
    const goal = next === null ? t('Unlimited apps')
        : apps === null ? t('Next: unlimited apps') : t('Next: {apps} apps', { apps });
    return (
        <button type="button" className="boost-bar" data-tier={boostTier(toward)} data-testid="boost-bar"
            aria-label={t('Boost this server. {counted}. {goal}', { counted, goal })} onClick={onClick}>
            <span className="boost-bar-track" aria-hidden="true">
                <span className="boost-bar-fill" style={{ width: `${Math.round(filled * 100)}%` }} />
            </span>
            <span className="boost-bar-detail" aria-hidden="true">
                <span className="boost-bar-count">{counted}</span>
                <span className="boost-bar-goal">{goal}</span>
            </span>
        </button>
    );
};
