/**
 * Contract §5.5 (the app's own tab) and §9.5 (Copy link), the renderer host's side, 2026-12-15:
 *
 *   settings.set        Manage. Declared setting ids, each value checked against its declaration, merged into the saved
 *                       settings and saved with `PATCH /installs/:id` (the API checks Manage and the shapes again).
 *                       Every open view hears `settings.changed` through the usual `miniapp:install` push.
 *   access.get          Manage. Who holds Use, Manage and each action, from what is SAVED (runtime/accessView.ts).
 *   ui.openPermissions  Manage + click. App Settings on Permissions.
 *   ui.openSettings     Manage + click. App Settings on the app's tab.
 *   ui.unsaved          Manage. The settings page holds changes that are not saved: App Settings asks before it closes.
 *   ui.ownSettings      Manage. The settings page draws the declared settings itself: App Settings leaves them out.
 *   chat.copyLink       chat.post_card + click. The host builds the app link and writes it to the clipboard.
 *
 * Manage is per install (`/installs/:id/me` → `can_manage`), the same thing that lets a member open App Settings.
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappError, type MiniappManifest } from '../contract';
import type { InstallMe, miniappsApi as MiniappsApi } from '../api';
import type { Handler } from '../bridge/router';
import { invalidateInstall } from './installData';

export type AppSettingsTabName = 'overview' | 'permissions' | 'settings';
export type BridgeAccessView = { actions: Array<{ id: string; label: string; description?: string }>; who: Array<{ action: string; everyone: boolean; roles: Array<{ id: string; name: string; color: number | null }>; members: Array<{ id: string; name: string }> }> };

export interface SettingsTabDeps {
    installId: string;
    serverId: string;
    manifest: MiniappManifest;
    me: InstallMe;
    token: string;
    api: Pick<typeof MiniappsApi, 'update'>;
    settings: () => Record<string, boolean | number | string>;
    /** Opens App Settings on a tab (or switches tabs when this frame is inside it). */
    openAppSettings: (tab: AppSettingsTabName, action?: string) => void;
    /** The settings page only: whether it holds changes that are not saved. Elsewhere there is nothing to guard. */
    setUnsaved?: (unsaved: boolean) => void;
    /** The settings page only: it draws the declared settings itself. */
    ownSettings?: () => void;
    loadAccess: () => Promise<BridgeAccessView>;
    /** Writes text to the clipboard; false when the system refused. */
    copyText: (text: string) => Promise<boolean>;
    /** Says "Link copied" to the member. */
    notice: (text: string) => void;
}

/** The feature words this host announces (contract §12): all of them on the desktop. */
export const settingsTabFeatures = (m: MiniappManifest): string[] => [
    ...Miniapps.SETTINGS_TAB_METHODS,
    ...(m.capabilities.includes('chat.post_card') ? Miniapps.APP_LINK_METHODS : []),
];

export function createSettingsTabHandlers(d: SettingsTabDeps): Record<string, Handler> {
    const manager = () => {
        if (!d.me.can_manage) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'only people who manage this app can do that');
    };
    return {
        'settings.set': async p => {
            manager();
            const values = p.values as Record<string, boolean | number | string>;
            const problem = Miniapps.settingsSetProblem(d.manifest, values);
            if (problem) throw new MiniappError('MINIAPP_BAD_REQUEST', problem);
            const merged = { ...d.settings(), ...values };
            await d.api.update(d.token, d.installId, { settings: merged });
            invalidateInstall(d.installId);
            return { values: merged };
        },
        'access.get': async () => { manager(); return d.loadAccess(); },
        'ui.openPermissions': async p => { manager(); d.openAppSettings('permissions', typeof p.action === 'string' ? p.action : undefined); },
        'ui.openSettings': async () => { manager(); d.openAppSettings('settings'); },
        'ui.unsaved': async p => { manager(); d.setUnsaved?.(p.unsaved === true); },
        'ui.ownSettings': async () => { manager(); d.ownSettings?.(); },
        'chat.copyLink': async p => {
            const problem = Miniapps.appLinkTitleProblem(p.title) ?? Miniapps.appLinkPayloadProblem(p.payload);
            if (problem) throw new MiniappError('MINIAPP_BAD_REQUEST', problem);
            if (Miniapps.usesHostKey(p.payload)) throw new MiniappError('MINIAPP_BAD_REQUEST', 'keys starting with $ belong to Cipherline');
            const link = Miniapps.buildAppLink(d.installId, p.title as string, p.payload);
            const copied = await d.copyText(link);
            if (copied) d.notice('copied');
            return { copied };
        },
    };
}
