/**
 * The app's side of the call window. Mounted once in the signed-in app, outside the call: it tells the window about the
 * call, the app lock and signing out, and it draws what the window shows while no call draws itself in it (locked, moving to another
 * call, connecting). The call's own view (CallPopout.tsx) lives in the call's room and goes away with it.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { Lock, Pin, SquareArrowDownLeft } from 'lucide-react';
import { t } from '../../../i18n';
import { ViewWindowProvider } from '../../../contexts/ViewWindowContext';
import { useToast } from '../../../contexts/ToastContext';
import { useScreenLockEngaged } from '../../../utils/screenLockEngaged';
import ClButton from '../../ClButton';
import { BarButton } from './CallPopout';
import { callPopout, useCallPopout, type PopoutController } from './popoutController';

export const CallPopoutLife: React.FC<{ callId: string | null; moving?: boolean; controller?: PopoutController }> = ({ callId, moving = false, controller = callPopout() }) => {
    const locked = useScreenLockEngaged();
    // Layout effects, all three: a lock covers that window in the same frame it covers the app.
    React.useLayoutEffect(() => { controller.send({ type: 'locked', on: locked }); }, [controller, locked]);
    React.useLayoutEffect(() => { controller.send({ type: 'call', id: callId, moving, now: Date.now() }); }, [controller, callId, moving]);
    // The signed-in app goes away: signing out, or another account.
    React.useLayoutEffect(() => () => controller.send({ type: 'signed-out' }), [controller]);
    const { failed, view, face, drawn, host } = useCallPopout(controller);
    const toast = useToast();
    const push = React.useRef(toast.push);
    React.useLayoutEffect(() => { push.current = toast.push; });
    React.useEffect(() => {
        if (failed) push.current({ kind: 'error', title: t('The call could not pop out'), message: t('It stays here. Try again in a moment.') });
    }, [failed]);

    if (!view || face === 'nothing' || (face === 'call' && drawn)) return null;
    const doc = view.window.document;
    const bar = doc.getElementById('call-popout-bar-root'), cover = doc.getElementById('call-popout-cover-root');
    return (
        <ViewWindowProvider key={view.generation} view={view.window}>
            {bar && createPortal(
                <div className="cl-popbar" role="toolbar" aria-label={t('Call window')}>
                    <span className="cl-popbar-name">Cipherline</span>
                    <div className="cl-popbar-group">
                        <BarButton label={t('Keep on top of other windows')} pressed={host.alwaysOnTop} onClick={() => controller.setAlwaysOnTop(!host.alwaysOnTop)}><Pin aria-hidden /></BarButton>
                        <BarButton label={t('Put the call back in Cipherline')} word={t('Bring back')} onClick={() => controller.bringBack()}><SquareArrowDownLeft aria-hidden /></BarButton>
                    </div>
                </div>, bar,
            )}
            {cover && createPortal(
                <div className="cl-popcover" role="status">
                    {face === 'locked' ? <><Lock aria-hidden /><span>{t('Cipherline is locked')}</span><ClButton size="sm" onClick={() => controller.showApp()}>{t('Go to Cipherline')}</ClButton></>
                        : <span>{t('Connecting…')}</span>}
                </div>, cover,
            )}
        </ViewWindowProvider>
    );
};
