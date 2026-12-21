/** What AppFrame.tsx wires up for one open app, without React: the renderer's own handlers, router and session log behind one port. */
import { miniappsApi, type InstallMe } from '../../../src/miniapps/api';
import { createBridgeRouter } from '../../../src/miniapps/bridge/router';
import type { MiniappManifest } from '../../../src/miniapps/contract';
import type { MiniappsPlatformHost } from '../../../src/miniapps/host';
import { createHostHandlers } from '../../../src/miniapps/runtime/handlers';
import { openRecord, readAll, rowsToRecords } from '../../../src/miniapps/runtime/records';
import { SessionLog } from '../../../src/miniapps/sync/sessionLog';
import type { AppUserId } from '../../../src/miniapps/contract';
import type { Row } from './large-log';

export interface ViewOptions {
    installId: string; channelId: string; me: string; manager: boolean; host: MiniappsPlatformHost;
    stripKeyFragments: <T>(v: T) => Promise<T>; post: (m: unknown) => void;
}

export function openView(o: ViewOptions) {
    const scope = { token: 'T', host: o.host, installId: o.installId, channelId: o.channelId, sessionId: o.installId, self: o.me as AppUserId };
    let saves = 0;
    const h = createHostHandlers({
        view: { installId: o.installId, channelId: o.channelId, serverId: 's', appId: 'cl.test', releaseId: 'release-0001', sessionId: o.installId, layout: 'center' },
        manifest: { id: 'cl.test', name: 'T', version: '1.0.0', capabilities: [], actions: [], sessions: {} } as unknown as MiniappManifest,
        me: { app_user_id: o.me, actions: [], can_manage: o.manager, settings: {} } as unknown as InstallMe,
        settings: {}, token: 'T', host: o.host, api: miniappsApi, locale: 'en-US', theme: () => ({ mode: 'dark', tokens: {} }) as never, serverOffsetMs: () => 0,
        memberName: (u) => u, rosterIds: () => [], sendCard: async () => '', newId: () => `save-${++saves}-0000`, ui: {} as never,
        onLoaded: (head) => log.advanceTo(head),
        openRecord: (r, kind) => openRecord(scope, r, kind),
    });
    const router = createBridgeRouter({ capabilities: [], handlers: h.handlers, stripKeyFragments: o.stripKeyFragments });
    const log: SessionLog = new SessionLog({
        read: (r) => h.reader.read(r),
        deliver: (e) => { void router.event('state.event', { event: e }).then((x) => o.post(x)); },
        refetchAfter: (after) => { void readAll(scope, after).then((r) => log.fetched(r.records)); },
    });
    return { handle: (data: unknown) => router.handle(data), push: async (r: Row) => log.push(await rowsToRecords(scope, [r])) };
}
