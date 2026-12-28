/* eslint-disable react-refresh/only-export-components -- the ask and the screen that answers it live together */
/**
 * Asked before the first download of a self-hosted app from a hostname (hostConsentRules.ts). Drawn by Cipherline,
 * outside any frame. Cancel, Esc and leaving the app download nothing and are not remembered.
 */
import React, { useSyncExternalStore } from 'react';
import { ClButton, ClModal } from '../../components/cl';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../components/dialog/DialogFrame';
import { useBorrowedKeyboard } from '../bridge/keyboardHandover';
import { miniappsStore } from '../store';
import type { InstallData } from '../runtime/installData';
import { AppTile, MiniAppTag } from './AppIdentity';
import { downloadAllowed, downloadHost, hostConsentKey } from './hostConsentRules';
import { t } from '../../i18n';
import './miniapps.css';

interface Ask { installId: string; appId: string; app: string; host: string; resolve: (ok: boolean) => void }
let queue: Ask[] = [];
const listeners = new Set<() => void>();
const set = (next: Ask[]) => { queue = next; for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const current = (): Ask | null => queue[0] ?? null;

/** True when the download needs no question or the member says Open. `gone` withdraws the question (the view closed). */
export function allowDownload(installId: string, d: InstallData, gone: AbortSignal): Promise<boolean> {
    const host = downloadHost(d.release);
    if (!host || downloadAllowed(installId, d.release)) return Promise.resolve(true);
    if (gone.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
        const ask: Ask = { installId, appId: d.me.app_id, app: d.release.manifest.name, host, resolve };
        set([...queue, ask]);
        gone.addEventListener('abort', () => { set(queue.filter(a => a !== ask)); resolve(false); }, { once: true });
    });
}

function answer(of: Ask, ok: boolean): void {
    if (ok) miniappsStore.giveConsent(of.installId, hostConsentKey(of.host));
    // Every waiting ask for the same install and host gets the same answer.
    const same = queue.filter(a => a.installId === of.installId && a.host === of.host);
    set(queue.filter(a => !same.includes(a)));
    for (const a of same) a.resolve(ok);
}

export const HostConsentSheet: React.FC<{ appId: string; app: string; host: string; onAnswer: (ok: boolean) => void }> = ({ appId, app, host, onAnswer }) => {
    useBorrowedKeyboard();
    const title = t('Open {app}?', { app });
    return (
        <ClModal open onClose={() => onAnswer(false)} width={440} label={title} cardClassName="dlg-card dlg-card--confirm" overlayStyle={{ zIndex: 10080 }}>
            <DialogHeader icon={<AppTile appId={appId} name={app} size={22} />} title={title} subtitle={<span className="mapp-consent-title">{t('Asked by {app}', { app })} <MiniAppTag compact /></span>} />
            <DialogBody>
                <div className="mapp-hostq"><DialogText>{t('This app is downloaded from {host}. Its maker can see your internet address.', { host })}</DialogText></div>
            </DialogBody>
            <DialogFooter hint={null}>
                <ClButton variant="ghost" size="sm" onClick={() => onAnswer(false)}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={() => onAnswer(true)}>{t('Open')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

export const HostConsentHost: React.FC = () => {
    const ask = useSyncExternalStore(subscribe, current, current);
    return ask ? <HostConsentSheet key={`${ask.installId}:${ask.host}`} appId={ask.appId} app={ask.app} host={ask.host} onAnswer={(ok) => answer(ask, ok)} /> : null;
};
