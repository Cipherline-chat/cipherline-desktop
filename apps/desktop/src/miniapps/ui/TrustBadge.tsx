import React, { useLayoutEffect, useRef } from 'react';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import type { AppTrustTier } from './appTrust';
import { t } from '../../i18n';
import './miniapps.css';

/**
 * Sets `data-tight` on a pill when its row has no room for the words, leaving the icon (the words move to the tooltip).
 * The pill goes before the app's name is cut. Measured with the words shown, so it cannot flip back and forth.
 */
function useFitRow(on: boolean) {
    const ref = useRef<HTMLSpanElement>(null);
    useLayoutEffect(() => {
        const pill = ref.current;
        const row = pill?.parentElement;
        if (!on || !pill || !row) return;
        const fit = () => {
            pill.removeAttribute('data-tight');
            const items = Array.from(row.children) as HTMLElement[];
            const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
            const need = items.reduce((w, el) => w + Math.max(el.offsetWidth, el.scrollWidth), gap * (items.length - 1));
            if (need > row.clientWidth + 1) pill.setAttribute('data-tight', '');
        };
        fit();
        void document.fonts?.ready.then(fit);
        if (typeof ResizeObserver === 'undefined') return;
        const watch = new ResizeObserver(fit);
        watch.observe(row);
        return () => watch.disconnect();
    }); // every render: the name or the words may have changed
    return ref;
}

const PILL = {
    unreviewed: { Icon: AlertTriangle, label: () => t('Not reviewed') },
    reviewed: { Icon: ShieldCheck, label: () => t('Reviewed') },
    cipherline: { Icon: ShieldCheck, label: () => t('By Cipherline') },
} as const;

/**
 * Who stands behind an app (apps-store plan §2.3): the pill beside the APP tag on rows and in the app's header.
 * `fit`: in a row that cannot wrap, the pill shrinks to its icon (the warning "!" for Not reviewed) when the words do not fit.
 */
export const AppTrustBadge: React.FC<{ tier: AppTrustTier; compact?: boolean; fit?: boolean }> = ({ tier, compact, fit }) => {
    const ref = useFitRow(!!fit);
    const { Icon, label } = PILL[tier] ?? PILL.cipherline;
    const words = label();
    return (
        <span ref={ref} className="mapp-trust" data-tier={tier} data-compact={compact || undefined} title={fit ? words : undefined}>
            <Icon size={12} aria-hidden="true" />
            {' '}<span className="mapp-trust-words">{words}</span>
        </span>
    );
};
