/** Opens the running call in a window of its own, and brings it back. In the call controls' top row, so it is there in the
 *  panel and in the full screen view; not in the window itself, whose own bar has "Bring back". */
import React from 'react';
import { SquareArrowDownLeft, SquareArrowOutUpRight } from 'lucide-react';
import { t } from '../../../i18n';
import { useViewWindow } from '../../../contexts/ViewWindowContext';
import { useClTooltip } from '../../cl/useClTooltip';
import { callPopout, useCallPopout, type PopoutController } from './popoutController';

export const PopoutButton: React.FC<{ controller?: PopoutController }> = ({ controller = callPopout() }) => {
    const { available, phase, callId, out } = useCallPopout(controller);
    const inside = useViewWindow() !== window;
    const label = out ? t('Put the call back in Cipherline') : t('Pop out the call');
    const { anchorProps, tooltip } = useClTooltip(label, { preferred: 'top' });
    if (!available || inside) return null;
    return (
        <>
            <button type="button" {...anchorProps} className="cl-popout-btn" data-testid="call-popout" aria-label={label} aria-pressed={out} disabled={phase === 'opening' || !callId}
                onClick={() => (out ? controller.bringBack() : controller.popOut())}>
                {out ? <SquareArrowDownLeft aria-hidden /> : <SquareArrowOutUpRight aria-hidden />}
            </button>
            {tooltip}
        </>
    );
};
