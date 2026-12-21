/**
 * Bot pictures on the desktop (contract 9.5.e). Webhook avatars use the role-icon design instead
 * (components/server/webhooks/WebhookAvatar.tsx). The portable crypto, cache and upload pipeline are in
 * appImageCore.ts (the website portal uses the same file); this file wires them to the member's session and the
 * desktop's explicit-picture check.
 *
 *  - loadAppImage(ref, source): the read route (`GET /applications/:aid/images/:which`), the presigned fetch, sha256 check of the ciphertext against the ref,
 *    AES-256-GCM decrypt, object URL. Cached per attachment_id+sha256 with in-flight dedupe; a failure is remembered
 *    for a minute and resolves null (the caller keeps the letter tile).
 *  - The upload half (explicit check, encrypt, upload, commit) is in appImageUpload.ts, so viewers that only draw a
 *    bot's picture never import the explicit-picture gate (explicitBlur.wiring.test: nobody classifies on view).
 *
 * The bot's own USER account (users.avatar_url / banner_url) points at the same attachments, so the member avatar
 * loader (/attachments/:id/key) keeps drawing the bot in member lists and profile cards; nothing here touches that.
 */
import { appsApi } from './appsApi';
import { appsSession } from './appsClient';
import { createAppImageLoader, type AppImage, type AppImageSource } from './appImageCore';

export type { AppImage, AppImageSource } from './appImageCore';
export { AppImageError, APP_IMAGE_ERROR_TEXT, parseAppImage, APP_IMAGE_MAX_BYTES, APP_IMAGE_MIMES, noteAppIcon, knownAppIcon } from './appImageCore';

const loader = createAppImageLoader({
    getMeta: async (source) => {
        const token = appsSession()?.token;
        if (!token) return null;
        return appsApi.appImage(token, source.appId, source.which);
    },
});

/** The decrypted picture's object URL, or null (unset, refused, offline): the caller shows the letter tile. */
export function loadAppImage(ref: AppImage | null | undefined, source: AppImageSource): Promise<string | null> {
    return loader.load(ref, source);
}

/** A finished result without starting work (first paint without a flash): URL, null (recent failure) or undefined. */
export function peekAppImage(ref: AppImage | null | undefined): string | null | undefined {
    return loader.peek(ref);
}

export function clearAppImages(): void {
    loader.clear();
}
