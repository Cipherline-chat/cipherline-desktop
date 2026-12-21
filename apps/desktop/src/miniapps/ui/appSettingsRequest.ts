/**
 * "Open App Settings for this app" from anywhere (contract §5.5 `ui.openSettings` / `ui.openPermissions`, the chip of an
 * app link): a window event, like requestOpenSettings, so the caller needs no props. The channel list owns the dialog
 * and opens it for its own server only.
 */
import type { AppSettingsTabName } from '../runtime/settingsTab';

export interface AppSettingsRequest { serverId: string; installId: string; tab: AppSettingsTabName; action?: string }
const EVENT = 'cl:miniapp-settings';

export function requestAppSettings(r: AppSettingsRequest): void {
    window.dispatchEvent(new CustomEvent<AppSettingsRequest>(EVENT, { detail: r }));
}
export function onAppSettingsRequest(fn: (r: AppSettingsRequest) => void): () => void {
    const h = (e: Event) => { const d = (e as CustomEvent<AppSettingsRequest>).detail; if (d) fn(d); };
    window.addEventListener(EVENT, h);
    return () => window.removeEventListener(EVENT, h);
}
