/**
 * Text an app wrote, where Cipherline draws it: server emojis (`<:name:id>`, contract §21) with their picture, the way
 * chat draws them. Without a server, a session or the emoji itself, it reads `:name:`.
 */
import React, { useMemo } from 'react';
import { Miniapps } from '@cipherline/shared';
import { EmojiImage } from '../../components/server/EmojiImage';
import { useServerEmojis, type ServerEmoji } from '../../hooks/useServerEmojis';
import { useEmojiResolver } from '../../hooks/useEmojiResolver';
import { miniappsSessionToken } from '../cards/sendCard';
import { miniappsIdentity } from '../runtime/records';

const Drawn: React.FC<{ parts: Miniapps.EmojiTextPart[]; serverId: string; token: string }> = ({ parts, serverId, token }) => {
    const { emojis, loading } = useServerEmojis(serverId, token);
    const byId = useMemo(() => new Map<string, ServerEmoji>(emojis.map((e) => [e.emoji_id, e])), [emojis]);
    const resolve = useEmojiResolver(serverId, token, miniappsIdentity()?.userId ?? null, byId, loading);
    return (
        <>
            {parts.map((p, i) => {
                if (!('token' in p)) return <React.Fragment key={i}>{p.text}</React.Fragment>;
                const e = resolve(p.id);
                return e ? (
                    <EmojiImage
                        key={i} name={e.name} serverId={e.server_id} attachmentId={e.attachment_id} keyB64={e.key_b64} nonceB64={e.nonce_b64}
                        token={token} className="inline-block align-[-0.25em]" style={{ height: '1.25em', width: '1.25em' }}
                    />
                ) : <React.Fragment key={i}>{`:${p.name}:`}</React.Fragment>;
            })}
        </>
    );
};

export const EmojiText: React.FC<{ text: string; serverId: string | null | undefined }> = ({ text, serverId }) => {
    if (!Miniapps.hasServerEmoji(text)) return <>{text}</>;
    const token = miniappsSessionToken();
    return serverId && token ? <Drawn parts={Miniapps.splitEmojiText(text)} serverId={serverId} token={token} /> : <>{Miniapps.plainEmojiText(text)}</>;
};
