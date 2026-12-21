/**
 * A webhook's picture: the uploaded avatar (stored role-icon style, encrypted under a server key the API keeps, fetched
 * through the emoji batch pipeline), or the lettered default every bot gets. Used by the Webhooks page and by webhook
 * posts in chat. Kept in its own file so chat rows do not load the settings screen.
 */
import React, { useMemo } from 'react';
import { AppAvatar } from '../../apps/AppIdentity';
import { useServerEmojiUrl } from '../../../hooks/useServerEmojiUrl';
import { useAuth } from '../../../contexts/AuthContext';
import './webhooks.css';

export interface WebhookAvatarHook {
    id: string;
    name: string;
    avatar: string | null;
    cl_avatar_key_b64?: string;
    cl_avatar_nonce_b64?: string;
}

export const WebhookAvatar: React.FC<{ hook: WebhookAvatarHook; serverId: string | null; token?: string | null; size?: number; className?: string }> = ({ hook, serverId, token, size = 40, className }) => {
    const auth = useAuth() as { token?: string | null };
    const { avatar, cl_avatar_key_b64: key, cl_avatar_nonce_b64: nonce } = hook;
    const ref = useMemo(
        () => (serverId && avatar && key && nonce ? { serverId, attachmentId: avatar, keyB64: key, nonceB64: nonce } : null),
        [serverId, avatar, key, nonce],
    );
    const url = useServerEmojiUrl(ref, token ?? auth.token ?? null);
    if (!url) return <AppAvatar id={hook.id} name={hook.name} size={size} className={className} />;
    return <img className={`wh-avatar-img${className ? ` ${className}` : ''}`} src={url} alt="" width={size} height={size} draggable={false} style={{ width: size, height: size }} />;
};
