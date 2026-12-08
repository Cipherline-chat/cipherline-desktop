/**
 * "Save to My Emojis" - the shared save action and context-menu row used by
 * every place an emoji can be right-clicked (a personal emoji someone sent,
 * a server emoji in a message or reaction).
 */
import { BookmarkPlus, Check } from 'lucide-react';
import type { ToastInput } from '../contexts/ToastContext';
import { personalEmojis } from '../utils/personalEmoji/service';
import { isPersonalEmojiName, PERSONAL_EMOJI_LIBRARY_MAX } from '../utils/personalEmoji/token';
import { repairEmojiName } from '../utils/emojiNames';
import type { ContextMenuItem } from './primitives/ContextMenu';
import * as i18n from '../i18n';

/** A name the library will accept: `name`, or `name_2`, `name_3`... if taken. */
export function uniqueEmojiName(taken: ReadonlySet<string>, name: string): string {
    // A server emoji named before the underscore rule (`party-parrot`) saves as
    // `party_parrot`, not a generic "emoji".
    const base = isPersonalEmojiName(name) ? name : repairEmojiName(name);
    if (!taken.has(base)) return base;
    for (let n = 2; n < 1000; n++) {
        const suffix = `_${n}`;
        const candidate = base.slice(0, 32 - suffix.length) + suffix;
        if (!taken.has(candidate)) return candidate;
    }
    return base;
}

type Push = (t: ToastInput) => void;

/** Save finished emoji bytes to My Emojis, reporting the outcome in a toast. */
export async function saveBytesToMyEmojis(bytes: Uint8Array, name: string, push: Push): Promise<boolean> {
    const lib = personalEmojis();
    const taken = new Set(lib.load().entries.map(e => e.name));
    const res = await lib.add(bytes, uniqueEmojiName(taken, name));
    if (res.ok) {
        push(res.alreadyHad
            ? { kind: 'info', message: i18n.t('That emoji is already in My Emojis.') }
            : { kind: 'success', message: i18n.t('Saved :{entryName}: to My Emojis.', { entryName: res.entry.name }) });
        return true;
    }
    push({
        kind: 'error',
        title: i18n.t('Couldn\'t save emoji'),
        message: res.error === 'full' ? i18n.t('My Emojis is full ({PERSONAL_EMOJI_LIBRARY_MAX} max). Remove one in Settings > Activity & Style first.', { PERSONAL_EMOJI_LIBRARY_MAX })
            : res.error === 'too_large' ? i18n.t('That emoji is too large to save.')
            : res.error === 'signed_out' ? i18n.t('Sign in to save emojis.')
            : res.error === 'explicit' ? i18n.t('That emoji looks explicit, so it was not saved.')
            : i18n.t('That emoji could not be saved.'),
    });
    return false;
}

/** The "Save to My Emojis" menu row for an image whose bytes `getBytes` can supply. */
export function saveToMyEmojisItem(
    inLibrary: boolean,
    getBytes: () => Promise<Uint8Array | null>,
    name: string,
    push: Push,
): ContextMenuItem {
    return inLibrary
        ? { icon: <Check size={14} />, label: i18n.t('In My Emojis'), disabled: true, onSelect: () => {} }
        : {
            icon: <BookmarkPlus size={14} />,
            label: i18n.t('Save to My Emojis'),
            onSelect: () => {
                void (async () => {
                    const bytes = await getBytes();
                    if (!bytes) push({ kind: 'error', message: i18n.t('That emoji is not available to save.') });
                    else await saveBytesToMyEmojis(bytes, name, push);
                })();
            },
        };
}
