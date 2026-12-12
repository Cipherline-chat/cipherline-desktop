/** Messages between utils/animatedImage.ts and workers/stillFrame.worker.ts. */
export interface StillFrameRequest {
    id: number;
    /** The animated image (decrypted). Blobs cross to a worker without copying the bytes. */
    blob: Blob;
}

export type StillFrameResponse =
    | { id: number; ok: true; blob: Blob }
    | { id: number; ok: false; message: string };
