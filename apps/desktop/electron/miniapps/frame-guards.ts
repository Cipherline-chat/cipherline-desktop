/**
 * Electron wiring for the frame guards (contract §4.3; M2, M4). The decisions are in
 * `guards.ts`; this file attaches them to the session and the main window, and supplies
 * the process facts `MiniappsHost.tick()` needs.
 */
import { app, type Session, type WebContents, type WebFrameMain } from 'electron';
import { clappHostOf, decideFrameNavigation, decideFrameRequest, isAppFramePermissionRequest } from './guards';
import type { HostEnv, MiniappsHost } from './host';
import { releaseDomains } from './domains';

function findAppFrame(wc: WebContents, host: string): WebFrameMain | undefined {
    try { return wc.mainFrame.framesInSubtree.find((f) => clappHostOf(f.url) === host); } catch { return undefined; }
}

export function createHostEnv(getWebContents: (id: number) => WebContents | undefined, notify: (wcId: number, frameId: string, reason: string) => void): HostEnv {
    return {
        now: () => Date.now(),
        frameProcessId: (wcId, host) => { const wc = getWebContents(wcId); return wc ? findAppFrame(wc, host)?.osProcessId : undefined; },
        rendererProcessId: (wcId) => { try { return getWebContents(wcId)?.mainFrame.osProcessId; } catch { return undefined; } },
        processMetrics: (pid) => {
            const m = app.getAppMetrics().find((p) => p.pid === pid);
            return m ? { cpuPct: m.cpu.percentCPUUsage, memBytes: m.memory.workingSetSize * 1024 } : undefined;
        },
        notifyStopped: (wcId, frameId, reason) => notify(wcId, frameId, reason),
    };
}

/**
 * M4: block every network request issued by an app frame that is not to its own bundle.
 * Electron allows ONE `onBeforeRequest` listener per session; main.ts has none, so this
 * owns it. Requests from every other frame pass through untouched.
 */
export function installFrameRequestGuard(ses: Session, host: MiniappsHost, log: (line: string) => void): void {
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
        const frame = (details as { frame?: { url?: string } | null }).frame;
        const verdict = decideFrameRequest({
            url: details.url, frameUrl: frame?.url,
            domainsFor: (h) => { const rec = host.lookupHost(h); return rec ? releaseDomains(rec.manifest) : []; },
        });
        if (verdict === 'block') {
            log(`[miniapps] blocked frame request (${new URL(frame?.url ?? 'clapp://?').hostname} -> ${(() => { try { return new URL(details.url).protocol; } catch { return '?'; } })()})`);
            callback({ cancel: true });
            return;
        }
        callback({});
    });
}

/** Navigation, window.open and permission guards on the main window's webContents. */
export function installFrameNavigationGuards(wc: WebContents, host: MiniappsHost): void {
    wc.on('will-frame-navigate', (event) => {
        const d = event as unknown as { url: string; isMainFrame: boolean; frame?: { url?: string } | null; initiator?: { url?: string } | null; preventDefault(): void };
        const v = decideFrameNavigation({ url: d.url, frameUrl: d.frame?.url, initiatorUrl: d.initiator?.url, isMainFrame: d.isMainFrame });
        if (v.action === 'block') {
            d.preventDefault();
            host.stopByUrl(d.frame?.url ?? d.initiator?.url, v.reason);
        }
    });
    // Backstop: `will-frame-navigate` does not fire for every renderer-initiated navigation of a sandboxed
    // subframe (observed in Electron 43: only the host's own initial load reported). `did-start-navigation`
    // does, so a frame that starts any cross-document navigation after it has a clapp: document is destroyed.
    // (The network request itself is already cancelled by the request guard; this removes the dead frame.)
    wc.on('did-start-navigation', (event) => {
        const d = event as unknown as { url: string; isMainFrame: boolean; isSameDocument?: boolean; frame?: { url?: string } | null };
        if (d.isMainFrame || d.isSameDocument) return;
        const v = decideFrameNavigation({ url: d.url, frameUrl: d.frame?.url, initiatorUrl: d.frame?.url, isMainFrame: false });
        if (v.action === 'block') host.stopByUrl(d.frame?.url, v.reason);
    });
    // window.open from an app frame needs no handler here: the sandbox has no allow-popups
    // and main.ts's setWindowOpenHandler denies every open.
}

/** Wrap an existing permission decision so app frames are denied first. */
export function denyAppFramePermission(facts: { requestingUrl?: string; securityOrigin?: string; embeddingOrigin?: string }): boolean {
    return isAppFramePermissionRequest(facts);
}
