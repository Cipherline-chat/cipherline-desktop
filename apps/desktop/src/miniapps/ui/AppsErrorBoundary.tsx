/**
 * A render error inside the apps UI (the open app's header and slot, the frame layer, the consent sheet) must never take
 * the whole window down to the "something broke" screen (RootErrorBoundary): opening an app is optional, the chat is not.
 * This catches it, tells the member in place, with a button that closes the app, and hands the error to the same crash recorder the root
 * boundary uses (main scrubs it; the next start offers to send it), so a bad app open shows up in App health with its
 * real cause instead of as a silent crash.
 */
import React from 'react';
import { miniappsStore } from '../store';
import { t } from '../../i18n';

interface Props {
    children: React.ReactNode;
    /** Draws nothing but a quiet failure (the frame layer, the consent host). */
    quiet?: boolean;
    /** A new value (another app opened) clears a caught error. */
    resetKey?: string;
}
interface State { error: Error | null; key: string | undefined }

/** Reports `error` to the crash recorder; never throws. Exported for the test. */
export function recordAppsRenderError(error: unknown, componentStack?: string | null): void {
    try {
        const e = error as Error | undefined;
        const bridge = (window as unknown as { electronAPI?: { diagRecordRendererCrash?: (p: { name?: string; message?: string; stack?: string }) => Promise<void> } }).electronAPI;
        const stack = [e?.stack ?? '', componentStack ? `\ncomponent stack (apps UI):${componentStack}` : ''].join('');
        void bridge?.diagRecordRendererCrash?.({ name: `AppsUI:${e?.name ?? 'Error'}`, message: e?.message, stack })?.catch?.(() => { /* best effort */ });
    } catch { /* reporting never breaks the fallback */ }
}

export class AppsErrorBoundary extends React.Component<Props, State> {
    state: State = { error: null, key: this.props.resetKey };

    static getDerivedStateFromError(error: Error): Partial<State> { return { error }; }

    static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
        return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
    }

    componentDidCatch(error: Error, info: React.ErrorInfo): void {
        console.error('[apps] render error in the apps UI:', error, info.componentStack);
        recordAppsRenderError(error, info.componentStack);
    }

    render(): React.ReactNode {
        if (!this.state.error) return this.props.children;
        if (this.props.quiet) return null;
        return (
            <div className="mapp-view" role="alert" data-testid="mapp-crashed">
                <div className="mapp-loading">
                    <div>
                        <p><strong>{t('This app ran into a problem')}</strong></p>
                        <p>{t('Your chat is fine. Close the app and open it again to retry.')}</p>
                        <button type="button" className="mapp-icon-btn" onClick={() => { miniappsStore.closeStage(); this.setState({ error: null }); }}>{t('Close app')}</button>
                    </div>
                </div>
            </div>
        );
    }
}
