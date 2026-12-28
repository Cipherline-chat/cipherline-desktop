/**
 * What the host (Electron preload or the Windows host) offers for the call's own window. Types only and no imports:
 * env.d.ts names this file, and the website build compiles it without the desktop's packages (envDtsTypeImports.test.ts).
 */
export interface PopoutHostState { open: boolean; alwaysOnTop: boolean; maximized: boolean }

/** `window.electronAPI.callPopout`, the same on both hosts. */
export interface CallPopoutBridge {
    /** The name one `window.open` may use in the next few seconds; null where there is no such window. */
    ticket(): Promise<string | null>;
    state(): Promise<PopoutHostState>;
    control(what: 'close' | 'always-on-top' | 'show' | 'show-app', on?: boolean): void;
    onState(cb: (s: PopoutHostState) => void): () => void;
}
