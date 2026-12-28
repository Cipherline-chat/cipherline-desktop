/**
 * The boost mark beside a boosted server's name. Four looks by boost count: violet (1), silver (2+), gold with a
 * passing shine (6+), diamond that drifts, shines and sparkles (10+). Phones draw the same four.
 */
import React from 'react';
import { Rocket } from 'lucide-react';
import { boostLevel, type BoostLevel } from '@cipherline/shared';
import { t } from '../../../i18n';
import './boost-badge.css';

export const BOOST_TIERS = ['violet', 'silver', 'gold', 'diamond'] as const;
export type BoostTier = typeof BOOST_TIERS[number];
export const boostTier = (level: BoostLevel): BoostTier => BOOST_TIERS[level];

export const BoostBadge: React.FC<{ count: number; onClick?: () => void; still?: boolean }> = ({ count, onClick, still }) => {
    if (count < 1) return null;
    const label = t('{count, plural, one {# boost} other {# boosts}}', { count });
    if (!onClick) {
        return (
            <span className="boost-badge" data-tier={boostTier(boostLevel(count))} data-testid="boost-badge"
                {...(still ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label, title: label })}>
                <span className="boost-badge-face" aria-hidden="true"><Rocket size={11} strokeWidth={2.6} /></span>
            </span>
        );
    }
    return (
        <button type="button" className="boost-badge" data-tier={boostTier(boostLevel(count))} data-testid="boost-badge"
            title={label} aria-label={label} onClick={onClick}>
            <span className="boost-badge-face" aria-hidden="true">
                <Rocket size={11} strokeWidth={2.6} />
            </span>
        </button>
    );
};
