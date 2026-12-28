/**
 * The "Apps" row of a message's menu (contract §40.2): the entries of the apps installed in THIS server that this member
 * may use. Read when a server's channel is opened (and again after a change there), so the menu can be drawn at once; one opened
 * sooner is filled in when the read arrives.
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
    if (!appRunsOnDesktop(m.platforms) || row.can_use === false || row.blocked || !m.capabilities?.includes('message.pick') || data.me.abilities_blocked?.includes('message')) return null;
    const actions = (m.message_actions ?? []).filter((a) => !a.action || data.me.actions?.includes(a.action)).map((a) => ({ id: a.id, label: a.label }));
    if (!actions.length) return null;
    const connected = (data.me.trust?.kind ?? m.kind) === 'connected';
    const domains = data.me.trust?.approved_domains?.length ? data.me.trust.approved_domains : m.domains ?? [];
    return { installId: row.install_id, serverId, channelId: row.channel_id, appId: row.app_id, name: m.name, goesTo: connected ? [...domains] : [], actions };
}

const TTL_MS = 60_000;
/** A read that takes longer than this is given up (`me` has no time limit of its own; one that hangs must not stop all later reads). */
export const LOAD_LIMIT_MS = 15_000;

interface Known { token: string; at: number; apps: MessageApp[]; load: Promise<void> | null; seq: number }
const known = new Map<string, Known>();
let watching = false;
/** The server last asked about: the one on screen, so the one worth reading again at once. */
let shown = '';

const limited = <T,>(p: Promise<T>): Promise<T> => new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error('timed out')), LOAD_LIMIT_MS);
    p.then((v) => { clearTimeout(timer); done(v); }, (e) => { clearTimeout(timer); fail(e); });
});

async function read(serverId: string, entry: Known): Promise<void> {
    const seq = ++entry.seq;
    try {
        const { installs } = await limited(miniappsApi.installs(entry.token, serverId));
        const rows = installs.filter((r) => Array.isArray(r.capabilities) && r.capabilities.includes('message.pick') && r.can_use !== false && !r.blocked);
        const apps = await Promise.all(rows.map(async (row) => {
            // One app that cannot be read never hides the others; what was held of it stays.
            try {
                invalidateInstall(row.install_id);
                const data = await limited(loadInstall(entry.token, row.install_id));
                setAbilitiesOff(data.me.abilities_off);
                return offeredBy(row, serverId, data);
            } catch (e) {
                console.warn('[miniapps] could not read an app for the message menu', row.app_id, (e as Error)?.message);
                return entry.apps.find((a) => a.installId === row.install_id) ?? null;
            }
        }));
        if (seq !== entry.seq) return;
        entry.apps = apps.filter((a): a is MessageApp => !!a);
        entry.at = Date.now();
    } catch (e) {
        // `at` stays old: the next menu asks again.
        console.warn('[miniapps] could not read the apps for the message menu', (e as Error)?.message);
    }
}

function start(serverId: string, entry: Known): void {
    const load: Promise<void> = read(serverId, entry).then(() => {
        // A newer read took over: whoever waits for this one waits for that one.
        if (entry.load !== load) return entry.load ?? undefined;
        entry.load = null;
    });
    entry.load = load;
}

/** An app was added, removed or changed: what is held of this server (none given: of every server) is old. */
export function refreshMessageApps(serverId?: string): void {
    for (const [id, entry] of known) {
        if (serverId && id !== serverId) continue;
        entry.at = 0;
        // The one on screen is read now, so the next menu already has it; a read on its way is replaced.
        if (id === shown || entry.load) start(id, entry);
    }
}

/** Ask for this server's entries if what is held is old. Cheap: apps without the capability cost nothing. */
export function prefetchMessageApps(token: string, serverId: string): void {
    if (!watching) {
        watching = true;
        onInstallChanged(() => refreshMessageApps());
        if (typeof window !== 'undefined') window.addEventListener('cipherline:ws-connected', () => { for (const v of known.values()) v.at = 0; });
    }
    shown = serverId;
    let entry = known.get(serverId);
    if (!entry) { entry = { token, at: 0, apps: [], load: null, seq: 0 }; known.set(serverId, entry); }
    entry.token = token;
    if (!entry.load && Date.now() - entry.at >= TTL_MS) start(serverId, entry);
}

/** The read on its way for this server, for a menu that opened before it arrived; null: nothing is coming. */
export const messageAppsLoading = (serverId: string): Promise<void> | null => known.get(serverId)?.load ?? null;

export const messageApps = (serverId: string): MessageApp[] => (isAbilityOff('message') ? [] : known.get(serverId)?.apps ?? []);
export function _setMessageAppsForTests(serverId: string, apps: MessageApp[]): void { known.set(serverId, { token: '', at: Date.now(), apps, load: null, seq: 0 }); }
export function _resetMessageAppsForTests(): void { known.clear(); shown = ''; }

/** A menu's items with its "Apps" row replaced by `next`, or put right after `after`. */
export function withAppsRow(items: ContextMenuItem[], old: ContextMenuItem | null, next: ContextMenuItem | null, after: ContextMenuItem | null): ContextMenuItem[] {
    const out = items.slice();
    const at = old ? out.indexOf(old) : -1;
    if (at >= 0) out.splice(at, 1, ...(next ? [next] : []));
    else if (next) out.splice(after ? out.indexOf(after) + 1 : out.length, 0, next);
    return out;
}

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
