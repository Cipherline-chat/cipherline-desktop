/** The boost levels as a timeline: what each one gives, how far this server has come, and where it is now. */
import React from 'react';
import { Check } from 'lucide-react';
import { BOOST_APP_LIMITS, BOOST_LEVEL_THRESHOLDS, boostLevel, boostStorageBonus, formatBytes } from '@cipherline/shared';
import { BoostBadge } from './BoostBadge';
import { boostProgress } from './BoostBar';
import { t } from '../../../i18n';
import './boost-badge.css';

export const BoostTimeline: React.FC<{ count: number }> = ({ count }) => {
    const level = boostLevel(count);
    const { fraction } = boostProgress(count);
    return (
        <ol className="boost-line" aria-label={t('Boost levels')}>
            {[0, ...BOOST_LEVEL_THRESHOLDS].map((need, i) => {
                const apps = BOOST_APP_LIMITS[i];
                const bonus = boostStorageBonus(need);
                const state = i < level ? 'done' : i === level ? 'now' : 'ahead';
                return (
                    <li key={need} className="boost-step" data-state={state} aria-current={state === 'now' || undefined}>
                        <span className="boost-step-rail" aria-hidden="true">
                            <span className="boost-step-dot">
                                {need > 0 ? <BoostBadge count={need} still /> : <span className="boost-step-zero" />}
                            </span>
                            {i < BOOST_LEVEL_THRESHOLDS.length && (
                                <span className="boost-step-link">
                                    <span style={{ height: `${state === 'done' ? 100 : state === 'now' ? Math.round(fraction * 100) : 0}%` }} />
                                </span>
                            )}
                        </span>
                        <span className="boost-step-body">
                            <span className="boost-step-title">
                                {need === 0 ? t('No boosts') : t('{count, plural, one {# boost} other {# boosts}}', { count: need })}
                                {state === 'now' && <span className="boost-step-here">{t('You are here')}</span>}
                                {state === 'done' && <Check size={13} className="text-cl-lume" aria-label={t('Reached')} />}
                            </span>
                            <span className="boost-step-gets">
                                {apps === null ? t('Unlimited apps') : t('{apps} apps', { apps })}
                                {bonus > 0 ? ` · ${t('+{size} storage', { size: formatBytes(bonus) })}` : ''}
                            </span>
                        </span>
                    </li>
                );
            })}
        </ol>
    );
};
