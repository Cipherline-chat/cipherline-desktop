/** The open "Join a call" window behind `call.join` (contract §9.3). State only; the window is ui/JoinCallDialog.tsx. */
let server: string | null = null;
const listeners = new Set<() => void>();
const set = (s: string | null) => { if (server === s) return; server = s; for (const l of [...listeners]) l(); };

export const openCallChoice = (serverId: string): void => set(serverId);
export const closeCallChoice = (): void => set(null);
export const currentCallChoice = (): string | null => server;
export const subscribeCallChoice = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
