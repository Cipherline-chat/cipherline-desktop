/**
 * Pushes sent while the host's socket was down are never replayed (contract §16.2), so when it comes back an open
 * app's window reads what it missed.
 */
export interface ReconnectDeps {
    /** False until the app answered the handshake, and after the window closed. */
    live: () => boolean;
    capabilities: readonly string[];
    /** The whole state again, as `state.reset` carries it. */
    loadState: () => Promise<unknown>;
    reset: (state: unknown) => unknown;
    /** Read the session log after the last event delivered; does nothing before the app loaded it. */
    catchUp: () => Promise<unknown>;
}

export function watchReconnect(target: EventTarget, d: ReconnectDeps): () => void {
    const onReconnect = () => {
        if (!d.live()) return;
        // Topics and forms have no log to read from a position: the app is told to look again.
        const reread = d.capabilities.includes('topics') || d.capabilities.includes('inbox');
        const work = reread ? d.loadState().then((state) => (d.live() ? d.reset(state) : undefined)) : d.catchUp();
        void work.catch(() => { /* the next push or reconnect reads it */ });
    };
    target.addEventListener('cipherline:ws-connected', onReconnect);
    return () => target.removeEventListener('cipherline:ws-connected', onReconnect);
}
