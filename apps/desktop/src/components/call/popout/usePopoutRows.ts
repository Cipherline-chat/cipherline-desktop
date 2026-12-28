/** The two rows this adds to a video's menu: open it in the call's own window, and bring the floating video back after
 *  "Hide for this call". Null = no such row here. */
import type { FocusedStream } from '../../../contexts/CallContext';
import { useViewWindow } from '../../../contexts/ViewWindowContext';
import { hideTalkingVideo, useTalkingVideoHidden } from '../pip/hiddenFloat';
import { callPopout, useCallPopout } from './popoutController';

export function usePopoutRows(stream: FocusedStream | undefined): { popOut: (() => void) | null; floatAgain: (() => void) | null } {
    const { available, callId } = useCallPopout();
    const inside = useViewWindow() !== window;
    const hidden = useTalkingVideoHidden(callId ?? '');
    return {
        popOut: stream && available && !inside ? () => callPopout().popOut(stream) : null,
        floatAgain: stream && hidden ? () => hideTalkingVideo(null) : null,
    };
}
