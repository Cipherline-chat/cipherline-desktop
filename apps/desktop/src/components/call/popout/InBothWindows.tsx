/**
 * A question the call asks its member: drawn in the app and, while the call has a window of its own, in that window too.
 *
 * Somebody who only looks at the second monitor would otherwise be taken out of the call, or leave a person waiting,
 * without having seen the question. Both are the same question: what it shows and what an answer does come from the parent,
 * so one answer closes it in both. Nothing is drawn there while Cipherline is locked or before the call itself is on screen.
 */
import React from 'react';
import { ViewWindowProvider } from '../../../contexts/ViewWindowContext';
import { callPopout, useCallPopout, type PopoutController } from './popoutController';
import { ViewGuard } from './ViewGuard';

export const InBothWindows: React.FC<{ children: React.ReactNode; controller?: PopoutController }> = ({ children, controller = callPopout() }) => {
    const { view, face, drawn } = useCallPopout(controller);
    return (
        <>
            {children}
            {view && face === 'call' && drawn && (
                <ViewGuard key={view.generation} what="call-question" onBroken={() => controller.bringBack()}>
                    <ViewWindowProvider view={view.window}>{children}</ViewWindowProvider>
                </ViewGuard>
            )}
        </>
    );
};
