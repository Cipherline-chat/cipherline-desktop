/**
 * May this device fetch pictures of linked things at all ("Show embeds" on, and "Load images from links" not Never)? The privacy
 * settings read straight from storage, for code that is no component (the previews an app asks for). The key is
 * usePrivacySettings' own; its defaults are both "yes".
 */
import secureLocalStore from './secureLocalStore';

export function linkPicturesEnabled(): boolean {
    try {
        const raw = secureLocalStore.getItem('cipherline_privacy_settings');
        if (!raw) return true;
        const s = JSON.parse(raw) as { showEmbeds?: unknown; imageAutoLoad?: unknown };
        return s.showEmbeds !== false && s.imageAutoLoad !== 'never';
    } catch {
        return false;
    }
}
