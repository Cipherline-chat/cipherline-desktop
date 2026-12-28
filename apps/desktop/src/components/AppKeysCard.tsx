/** Settings → Keybinds: the keys apps published, one row each. Shown once an app has published any. */
import React from 'react';
import { PttKeybind } from './PttKeybind';
import { readAppKeys, setAppKeyBind, subscribeAppKeys } from '../utils/appKeys';
import { t } from '../i18n';

export const AppKeysCard: React.FC = () => {
    const apps = React.useSyncExternalStore(subscribeAppKeys, readAppKeys, readAppKeys);
    const list = Object.entries(apps).filter(([, a]) => a.keys.length);
    if (!list.length) return null;
    return (
        <div className="sd-card" data-testid="app-keys">
            <h3>{t('App keys')}</h3>
            <p className="sd-sub">{t('Keys your apps offer. They work while the app is open, also while you are in a game. On macOS and Wayland only while Cipherline is focused. The app is told when you press one, never which key it is.')}</p>
            {list.flatMap(([appId, app]) => app.keys.map(k => (
                <div className="sd-row" key={`${appId}:${k.id}`}>
                    <div className="sd-rl">
                        <b style={{ overflowWrap: 'anywhere' }}>{k.label}</b>
                        <span>{app.name}</span>
                    </div>
                    <div className="sd-rc">
                        <PttKeybind value={app.binds[k.id] ?? null} onSet={c => setAppKeyBind(appId, k.id, c)} what={k.label} />
                    </div>
                </div>
            )))}
        </div>
    );
};
