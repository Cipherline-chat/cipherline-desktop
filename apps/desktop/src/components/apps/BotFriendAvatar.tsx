/** A bot's picture on its row in Friends: its app icon once the public profile is read, initials until then. */
import React, { useEffect, useState } from 'react';
import { AppAvatar } from './AppIdentity';
import { appIconSource } from './useAppImage';
import { appsApi } from '../../utils/apps/appsApi';
import { appsSession } from '../../utils/apps/appsClient';
import { parseAppImage, type AppImage } from '../../utils/apps/appImages';

const icons = new Map<string, Promise<AppImage | null>>();

function loadIcon(appId: string): Promise<AppImage | null> {
    const hit = icons.get(appId);
    if (hit) return hit;
    const token = appsSession()?.token;
    if (!token) return Promise.resolve(null);
    const p = appsApi.publicProfile(token, appId)
        .then((raw) => parseAppImage((raw as { icon?: unknown } | null)?.icon))
        .catch(() => { icons.delete(appId); return null; });
    icons.set(appId, p);
    return p;
}

export const BotFriendAvatar: React.FC<{ appId: string; name: string }> = ({ appId, name }) => {
    const [icon, setIcon] = useState<AppImage | null>(null);
    useEffect(() => {
        let live = true;
        void loadIcon(appId).then((i) => { if (live) setIcon(i); });
        return () => { live = false; };
    }, [appId]);
    return <AppAvatar id={appId} name={name} size={36} image={icon} source={icon ? appIconSource(appId) : null} />;
};
