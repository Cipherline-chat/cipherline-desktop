/**
 * The upload half of bot pictures on the desktop (contract 9.5.e), split from appImages.ts so the render path (bot
 * avatars, banners, profile cards) never imports the explicit-picture gate: only a sender classifies, at upload.
 */
import { appsApi } from './appsApi';
import {
    APP_IMAGE_CHECK_TIMEOUT_MS,
    encryptAndUploadAppImage as uploadCore,
    type AppImage,
    type PictureCheck,
    type UploadTicket,
} from './appImageCore';
import { sharedAssetLooksExplicit, type FrameClassifier } from '../explicitBlur/sharedAssetGate';

/**
 * The members' identity-picture check (sharedAssetLooksExplicit, the same call assertIdentityImageAllowed makes), but
 * a missing verdict is 'unavailable' instead of "allowed": a bot picture fails closed.
 */
export function desktopPictureCheck(classify?: FrameClassifier, timeoutMs: number = APP_IMAGE_CHECK_TIMEOUT_MS): PictureCheck {
    return async (blob) => {
        let unavailable = false;
        const explicit = await sharedAssetLooksExplicit(blob, classify, timeoutMs, () => { unavailable = true; });
        if (explicit) return 'explicit';
        return unavailable ? 'unavailable' : 'ok';
    };
}

/**
 * Check, encrypt, upload and commit a bot picture. `initiate` = the `…/uploads` call, `commit` = the PUT /
 * PATCH that stores the ref. Throws AppImageError (code: not_image | too_large | explicit | check_unavailable |
 * upload_failed); a commit failure is rethrown as is.
 */
export function encryptAndUploadAppImage(
    file: Blob,
    initiate: (req: { size_bytes: number; mime_type: string }) => Promise<UploadTicket>,
    commit: (ref: AppImage) => Promise<unknown>,
    opts: { check?: PictureCheck; put?: (url: string, body: Uint8Array, mime: string) => Promise<void> } = {},
): Promise<AppImage> {
    return uploadCore(file, { initiate, commit, check: opts.check ?? desktopPictureCheck(), put: opts.put });
}

/** Ready-made initiate/commit/clear for a bot's icon or banner. */
export function appImageEndpoints(token: string, appId: string, which: 'icon' | 'banner') {
    return {
        initiate: (req: { size_bytes: number; mime_type: string }) => appsApi.appImageUpload(token, appId, which, req),
        commit: (ref: AppImage) => appsApi.setAppImage(token, appId, which, ref),
        clear: () => appsApi.clearAppImage(token, appId, which),
    };
}
