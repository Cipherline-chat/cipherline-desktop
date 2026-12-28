/** Around the call's extra views (its own window, the floating video): a fault in one takes only that one away. The call
 *  and the app go on. */
import React from 'react';

export class ViewGuard extends React.Component<{ what: string; onBroken: () => void; children: React.ReactNode }, { broken: boolean }> {
    state = { broken: false };
    static getDerivedStateFromError() { return { broken: true }; }
    componentDidCatch(e: Error) { console.error(`[${this.props.what}] the view failed:`, e.message); this.props.onBroken(); }
    render() { return this.state.broken ? null : this.props.children; }
}
