/**
 * Seams for the parts other work packages own inside `src/miniapps/` (P8 `encode/` and `callsound/`, P7 `media/`).
 * They register here once from MiniappsRoot; until they do, the bridge answers MINIAPP_UNSUPPORTED for their methods.
 * Kept as plain interfaces so this folder builds and tests on its own, with or without those packages merged.
 */
export interface ShelfEncoded {
    class: 'audio' | 'image';
    mime: string;
    bytes: Uint8Array;
    seconds?: number;
    width?: number;
    height?: number;
}

/** P8 `encode/encodeForShelf`: sniff, refuse programs and anything outside `accept`, re-encode, check `maxBytes` on the OUTPUT. */
export type ShelfEncoder = (input: ArrayBuffer, opts: { accept: readonly ('audio' | 'image')[]; maxBytes: number; maxAudioSeconds?: number }) => Promise<ShelfEncoded>;

/** A shelf sound for the call: `key` names the file (install + file id), `load` opens it. */
export interface CallSound { key: string; load(): Promise<ArrayBuffer> }

/** The app asking: its server, and whether it is Cipherline's own. */
export interface SoundViewer { installId: string; appName: string; serverId: string; own: boolean }

/** P8 `callsound/callSoundHost`. `play` resolves null when the sound started, else the refusal reason. */
export interface CallSoundHost {
    state(viewer: SoundViewer): { in_call: boolean; can_speak: boolean };
    onChange(viewer: SoundViewer, fn: (s: { in_call: boolean; can_speak: boolean }) => void): () => void;
    play(viewer: SoundViewer, sound: CallSound, volume?: number): Promise<'not_in_call' | 'cannot_speak' | 'deafened' | 'rate_limited' | null>;
    stop(installId: string): void;
    /** An app that may play sounds is open (so the call can get ready); returns the release. */
    hold?(viewer: SoundViewer): () => void;
    /** The member is using a held app, so the call stays (or gets) ready. */
    use?(installId: string): void;
    /** A held app is out of sight: let the call's sound track go. */
    rest?(installId: string): void;
    /** The sounds of a held app, to be decoded before a press. */
    board?(installId: string, sounds: readonly CallSound[]): void;
}

let encoder: ShelfEncoder | null = null;
let callSound: CallSoundHost | null = null;

export function registerShelfEncoder(e: ShelfEncoder | null): void { encoder = e; }
export function registerCallSoundHost(h: CallSoundHost | null): void { callSound = h; }
export const shelfEncoder = (): ShelfEncoder | null => encoder;
export const callSoundHost = (): CallSoundHost | null => callSound;

/** P7 `media/`: the host YouTube slot for apps with `media.youtube` (contract §9.2). */
export interface MediaSlotHandle {
    handle(method: string, params: unknown): Promise<unknown>;
    dispose(): void;
    subscribe(fn: () => void): () => void;
    /** The video player on screen, for the smallest size its site asks for. */
    player?(): { minSize?: { width: number; height: number } } | null;
    /** `video` + `consent`: a video is on screen (the small window shows the player); `roomy`: the app has a window of its own open. */
    snapshot(): { roomy: boolean; need?: number; video: unknown; state: string; consent: string | null; placed?: { x: number; y: number; width: number; height: number; radius?: number } | null };
    /** The member's control of the app in their call (callsound `attachAppMedia`). */
    setCallMix(scale: number): void;
    stop(): void;
}
export interface MediaSlotModule {
    create(opts: { serverId: string; userId: string; emit(ev: unknown): void }): MediaSlotHandle;
    /** Drawn above the app frame, outside it (`<MediaSlot controller appName />`). */
    Slot: import('react').ComponentType<{ controller: never; appName: string; place?: { left: number; top: number; width: number; height: number; radius?: number } | null }>;
    methods: readonly string[];
}
let media: MediaSlotModule | null = null;
export function registerMediaSlot(m: MediaSlotModule | null): void { media = m; }
export const mediaSlotModule = (): MediaSlotModule | null => media;
