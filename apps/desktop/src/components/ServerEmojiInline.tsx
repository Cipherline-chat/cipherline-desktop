import React, { useSyncExternalStore } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { emojiListCache } from '../utils/emojiListCache';
import { assetRefsVersion, peekAssetRef, subscribeAssetRefs } from '../utils/serverAssetRefs';
import { findServerEmoji } from '../utils/findServerEmoji';
import { EmojiImage } from './server/EmojiImage';

/**
 * A server emoji inside a one-line preview that has no server of its own (the DM list, a reply quote, the pinned
 * panel): drawn from what this device already knows, else its plain name. No request is made from here.
 */
export function ServerEmojiInline({ id, name, className, style }: { id: string; name: string; className?: string; style?: React.CSSProperties }) {
    const { token } = useAuth();
    const listed = () => findServerEmoji(id)?.attachment_id ?? '';
    useSyncExternalStore(emojiListCache.subscribe, listed, listed);
    useSyncExternalStore(subscribeAssetRefs, assetRefsVersion, assetRefsVersion);
    const found = findServerEmoji(id) ?? peekAssetRef(id);
    if (!found || !('attachment_id' in found)) return <>{name}</>;
    return (
        <EmojiImage name={found.name} serverId={found.server_id} attachmentId={found.attachment_id} keyB64={found.key_b64} nonceB64={found.nonce_b64}
            token={token} className={className} style={style} />
    );
}
