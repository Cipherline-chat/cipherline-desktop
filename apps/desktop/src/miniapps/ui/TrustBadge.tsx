import React from 'react';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import type { AppTrustTier } from './appTrust';
import { t } from '../../i18n';
import './miniapps.css';

/** Who stands behind an app (apps-store plan §2.3): the pill beside the APP tag on rows and in the app's header. */
export const AppTrustBadge: React.FC<{ tier: AppTrustTier; compact?: boolean }> = ({ tier, compact }) => {
    if (tier === 'unreviewed') return <span className="mapp-trust" data-tier="unreviewed" data-compact={compact || undefined}><AlertTriangle size={12} aria-hidden="true" /> {t('Not reviewed')}</span>;
    if (tier === 'reviewed') return <span className="mapp-trust" data-tier="reviewed" data-compact={compact || undefined}><ShieldCheck size={12} aria-hidden="true" /> {t('Reviewed')}</span>;
    return <span className="mapp-trust" data-tier="cipherline" data-compact={compact || undefined}><ShieldCheck size={12} aria-hidden="true" /> {t('By Cipherline')}</span>;
};
