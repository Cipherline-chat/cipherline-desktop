/**
 * The "Apps" row of a message's menu (contract §40.2): the entries of the apps installed in THIS server that this member
 * may use. Read once per server (and again after a change there), so the menu can be drawn at once.
 */
import { AppWindow } from 'lucide-react';
import { Miniapps } from '@cipherline/shared';
import type { ContextMenuItem } from '../../../components/primitives/ContextMenu';
import { t } from '../../../i18n';
import { miniappsApi } from '../../api';
import { loadInstall, invalidateInstall } from '../../runtime/installData';
import { onInstallChanged } from '../../runtime/wsBus';
import { isAbilityOff, setAbilitiesOff } from '../off';
import { appRunsOnDesktop } from '../../platforms';

export interface MessageApp {
    installId: string;
    serverId: string;
    channelId: string;
    appId: string;
    name: string;
    /** A connected app: the websites the message can reach, as the server's admin approved them. */
    goesTo: string[];
    actions: Array<{ id: string; label: string }>;
}

/** What one install offers this member; null: nothing. Exported for its tests. */
export function offeredBy(
    row: { install_id: string; channel_id: string; app_id: string; capabilities: string[]; can_use?: boolean; blocked?: unknown },
    serverId: string,
    data: { me: { actions: string[]; abilities_blocked?: string[]; trust?: { kind: string; approved_domains: string[] } | null }; release: { manifest: Miniapps.MiniappManifest } },
): MessageApp | null {
    const m = data.release.manifest;
    if (!appRunsOnDesktop(m.platforms) || row.can_use === false || row.blocked || !m.capabilities.includes('message.pick') || data.me.abilities_blocked?.includes('message')) return null;
    const actions = (m.message_actions ?? []).filter((a) => !a.action || data.me.actions.includes(a.action)).map((a) => ({ id: a.id, label: a.label }));
    if (!actions.length) return null;
    const connected = (data.me.trust?.kind ?? m.kind) === 'connected';
    const domains = data.me.trust?.approved_domains?.length ? data.me.trust.approved_domains : m.domains ?? [];
    return { installId: row.install_id, serverId, channelId: row.channel_id, appId: row.app_id, name: m.name, goesTo: connected ? [...domains] : [], actions };
}

const TTL_MS = 60_000;
const known = new Map<string, { at: number; apps: MessageApp[]; loading: boolean }>();
let watching = false;

/** Ask for this server's entries if what is held is old. Cheap: apps without the capability cost nothing. */
export function prefetchMessageApps(token: string, serverId: string): void {
    if (!watching) {
        watching = true;
        onInstallChanged(() => { for (const v of known.values()) v.at = 0; });
    }
    const had = known.get(serverId);
    if (had && (had.loading || Date.now() - had.at < TTL_MS)) return;
    const entry = { at: had?.at ?? 0, apps: had?.apps ?? [], loading: true };
    known.set(serverId, entry);
    void (async () => {
        const { installs } = await miniappsApi.installs(token, serverId);
        const rows = installs.filter((r) => (r.capabilities as string[]).includes('message.pick') && r.can_use !== false && !r.blocked);
        const apps = await Promise.all(rows.map(async (row) => {
            invalidateInstall(row.install_id);
            const data = await loadInstall(token, row.install_id).catch(() => null);
            if (data) setAbilitiesOff(data.me.abilities_off);
            return data ? offeredBy(row, serverId, data) : null;
        }));
        known.set(serverId, { at: Date.now(), apps: apps.filter((a): a is MessageApp => !!a), loading: false });
    })().catch(() => { entry.loading = false; entry.at = Date.now(); });
}

export const messageApps = (serverId: string): MessageApp[] => (isAbilityOff('message') ? [] : known.get(serverId)?.apps ?? []);
export function _setMessageAppsForTests(serverId: string, apps: MessageApp[]): void { known.set(serverId, { at: Date.now(), apps, loading: false }); }

/** The menu row, or null when no app here takes messages. */
export function appsMenuItem(apps: MessageApp[], pick: (app: MessageApp, actionId: string, label: string) => void): ContextMenuItem | null {
    if (!apps.length) return null;
    return {
        icon: <AppWindow />,
        label: t('Apps'),
        flyoutWidth: 'auto',
        onSelect: () => {},
        submenu: apps.flatMap((a) => a.actions.map((x) => ({
            label: x.label,
            accessory: a.name.length > 18 ? `${a.name.slice(0, 17)}…` : a.name,
            onSelect: () => pick(a, x.id, x.label),
        }))),
    };
}
