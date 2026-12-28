import { Clock } from 'lucide-react';
import { useMyRestriction } from '../../hooks/useMemberState';
import { useCountdown } from '../../hooks/useCountdown';
import { restrictionActive } from '../../utils/modState/memberState';
import { t } from '../../i18n';

/**
 * The viewer-only mark on a server's rail tile while the member is timed out or on hold there (SPEC 9.2 `RailMarker`): a small Wait-toned
 * clock at the bottom-right, the one corner the live-call badge (top-left), the mention pill (top-right) and the party-game badge
 * (bottom-left) leave free. Drawn from the member's OWN state only: nobody else sees it, and it is decorative (`aria-hidden`); the
 * composer bar says the same in words. Renders nothing when there is no active pause.
 */
export function RailRestrictionPip({ serverId }: { serverId: string }) {
    const r = useMyRestriction(serverId);
    const clock = useCountdown(r?.until ?? null);
    if (!restrictionActive(r, clock.now)) return null;
    return (
        <span aria-hidden="true" data-testid="rail-restriction-pip" title={r?.kind === 'timeout' ? t('You’re in a timeout here. Only you see this.') : t('You’re on hold here. Only you see this.')}
            className="absolute -bottom-1 -right-1 z-10 pointer-events-none flex items-center justify-center rounded-full"
            style={{ width: 16, height: 16, background: 'var(--cl-glow)', color: 'var(--cl-on-lume)', border: '2px solid var(--cl-abyss)' }}>
            <Clock size={9} strokeWidth={2.75} />
        </span>
    );
}
