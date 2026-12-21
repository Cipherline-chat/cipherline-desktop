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

/** P8 `callsound/callSoundHost`. `play` resolves null when the sound started, else the refusal reason. */
export interface CallSoundHost {
    state(): { in_call: boolean; can_speak: boolean };
    onChange(fn: (s: { in_call: boolean; can_speak: boolean }) => void): () => void;
    play(bytes: ArrayBuffer, volume?: number): Promise<'not_in_call' | 'cannot_speak' | 'deafened' | 'rate_limited' | null>;
    stop(): void;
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
}
export interface MediaSlotModule {
    create(opts: { serverId: string; userId: string; emit(ev: unknown): void }): MediaSlotHandle;
    /** Drawn above the app frame, outside it (`<MediaSlot controller appName />`). */
    Slot: import('react').ComponentType<{ controller: never; appName: string }>;
    methods: readonly string[];
}
let media: MediaSlotModule | null = null;
export function registerMediaSlot(m: MediaSlotModule | null): void { media = m; }
export const mediaSlotModule = (): MediaSlotModule | null => media;
