/**
 * Cipherline's own emoji picker, opened for an app (`ui.pickEmoji`, contract §21): the standard library and THIS server's
 * emojis. My Emojis and other servers' are left out, because the other members of the app could not see them.
 */
import React, { useCallback, useEffect, useSyncExternalStore } from 'react';
import EmojiPickerPopover from '../../components/emojiPickerLazy';
import type { EmojiSelection } from '../../components/EmojiPicker';
import { isEmptyPlaceholderId } from '../../components/emojiPickerTabs';
import { useServerEmojis } from '../../hooks/useServerEmojis';
import { emojiToken } from '../../utils/composerEmojiShortcodes';
import { toShortcode } from '../../utils/emojiNames';
import { currentEmojiPicker, subscribeEmojiPicker, type OpenEmojiPicker } from './pickerState';

/** What the app is told: the character, or a server emoji exactly as chat writes it. */
export function answerFor(e: EmojiSelection): string | null {
    if (e.native) return e.native;
    if (!e.id || isEmptyPlaceholderId(e.id)) return null;
    return emojiToken(toShortcode(e.name ?? '').slice(0, 64) || 'emoji', e.id);
}

/** Where the window's own title bar ends: a picker lying under it could not be clicked there (it drags the window). */
function titleBarBottom(): number {
    const r = document.querySelector('.drag-region')?.getBoundingClientRect();
    return r && r.top <= 0 && r.height < 80 ? Math.max(0, Math.round(r.bottom)) : 0;
}

const Chooser: React.FC<{ open: OpenEmojiPicker; token: string | null }> = ({ open, token }) => {
    const { emojis } = useServerEmojis(open.serverId, token);
    const select = useCallback((e: EmojiSelection) => { const v = answerFor(e); if (v) open.finish(v); }, [open]);
    const close = useCallback(() => open.finish(null), [open]);
    // The app's button moved or went away (window resized, panel closed, channel changed): the picker goes too.
    useEffect(() => {
        const box = () => { const r = open.frame.getBoundingClientRect(); return `${open.frame.isConnected}|${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`; };
        const first = box();
        let raf = 0;
        const look = () => { if (box() === first) raf = requestAnimationFrame(look); else open.finish(null); };
        raf = requestAnimationFrame(look);
        return () => cancelAnimationFrame(raf);
    }, [open]);
    return (
        <EmojiPickerPopover anchorEl={open.anchor} customEmojis={emojis} serverContext token={token} currentServerId={open.serverId}
            noPersonal avoidAnchor keepIn={open.frame} minTop={titleBarBottom()} onEmojiSelect={select} onClose={close} />
    );
};

export const EmojiChooserHost: React.FC<{ token: string | null }> = ({ token }) => {
    const open = useSyncExternalStore(subscribeEmojiPicker, currentEmojiPicker, currentEmojiPicker);
    // Signing out or switching accounts leaves nothing open.
    useEffect(() => () => currentEmojiPicker()?.finish(null, false), [token]);
    return open ? <Chooser open={open} token={token} /> : null;
};
