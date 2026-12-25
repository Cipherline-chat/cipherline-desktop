/**
 * "Looked at" for an app (contract §25.4), by the rule of a channel: the app is on screen, the window is in front, and
 * somebody is at the keyboard or mouse. `channelId` = the app on the stage right now (null: none, or it is hidden);
 * `lit` = it still has something unread. `seen` then reads it.
 */
import { useEffect, useRef } from 'react';
import { hasRecentInput } from '../../utils/inputRecency';
import { useOnInputReturn } from '../../hooks/useRecentInput';

export function useSeenApp(channelId: string | null, lit: number, seen: (channelId: string) => void): void {
    const look = useRef(() => {});
    useEffect(() => {
        look.current = () => {
            if (channelId && lit > 0 && document.hasFocus() && document.visibilityState === 'visible' && hasRecentInput()) seen(channelId);
        };
    });
    useEffect(() => { look.current(); }, [channelId, lit]);
    useEffect(() => {
        const again = () => look.current();
        window.addEventListener('focus', again);
        document.addEventListener('visibilitychange', again);
        return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again); };
    }, []);
    useOnInputReturn(() => look.current());
}
