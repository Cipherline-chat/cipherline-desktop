/** Some things a call's controls and menus open are drawn in the app: the share picker, a profile, a report, the upgrade
 *  page. Asked for in the call's own window, the app has to come to the front first or nothing seems to happen. */
import React from 'react';
import { useViewWindow } from '../../../contexts/ViewWindowContext';
import { callPopout, useCallPopout } from './popoutController';

export function useAppInFront(): () => void {
    const view = useViewWindow();
    return React.useCallback(() => { if (view !== window) callPopout().showApp(); }, [view]);
}

/** In the app, while the call is in its own window: shows that window. Null everywhere else. The Full screen button of the
 *  controls uses it, because the video it would fill the screen with is over there. */
export function useCallWindowElsewhere(): (() => void) | null {
    const inside = useViewWindow() !== window;
    return useCallPopout().out && !inside ? showIt : null;
}
const showIt = () => callPopout().popOut();
