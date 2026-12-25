/** What the helper ability needs from the rest of the desktop app, so that tests can stand in for each piece. */
export interface HelperRest {
    /** `path` is relative to `/miniapps/installs/:install/`. Throws `{ code, status, detail }` as the API client does. */
    send<T>(method: 'get' | 'post' | 'put' | 'delete', path: string, body?: unknown): Promise<T>;
}
/** `label`: what is about to happen (the manifest's `ask`, or its `label` when the developer gave one wording only). */
export interface RiskyAsk { appName: string; helperName: string; label: string; args: unknown; /** One more sentence of Cipherline's own. */ note?: string }
export interface PickedBytes { name: string; size: number; mime: string; read(at: number, length: number): Promise<Uint8Array> }

export interface HelperEnv {
    rest(token: string, installId: string): HelperRest;
    identity(): { userId: string; deviceId: string } | null;
    /** The identity key of that member's device, or null when the directory does not vouch for it. */
    authorKey(token: string, userId: string, deviceId: string): Promise<string | null>;
    appUserIds(token: string, installId: string, userIds: string[]): Promise<Map<string, string>>;
    epoch(channelId: string): Promise<number>;
    /** Cipherline asks before a risky call. False is a no. */
    confirm(ask: RiskyAsk): Promise<boolean>;
    /** Cipherline's own "Connect a helper" window. */
    manage(installId: string, serverId: string): Promise<{ changed: boolean }>;
    put(url: string, bytes: Uint8Array): Promise<void>;
    get(url: string): Promise<Uint8Array>;
    /** The one route an app's file takes to disk (`files/save.ts`). Absent on a host without it. */
    save?(from: { releaseId: string; installId: string; appName: string }, name: string, bytes: Uint8Array): Promise<boolean>;
    /** A file this frame got from `files.pick`. Absent until the files ability provides it. */
    picked?(owner: object, handle: string): Promise<PickedBytes | null>;
}
