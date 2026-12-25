/**
 * The picture of a page on a card (contract §27). A second, throw-away `WebSlot` loads the page's saved starting address:
 * the same proxy, address rules, adult label and refusals as the page a member sees, but a view of its own, so nothing
 * anybody typed or opened elsewhere is in it. It lies under Cipherline's own view, takes no input, and is gone when the
 * picture is taken. No picture is an ordinary answer (null): the card then has a drawn stand-in.
 */
import { randomUUID } from 'node:crypto';
import type { BaseWindow, NativeImage, WebContents } from 'electron';
import type { WebSiteRule } from './policy';
import { WebSlot, type WebSlotDeps } from './slot';

export interface SnapshotAsk { url: string; sites: WebSiteRule[]; within?: string; dark: boolean }
export interface PagePicture { bytes: Uint8Array; width: number; height: number }

const VIEW = { width: 1280, height: 720 };
const OUT = { width: 640, height: 360 };
/** The most a card's picture may weigh for readers to take it (`LINK_EMBED_THUMB_MAX_BYTES`). */
export const PICTURE_MAX_BYTES = 150 * 1024;
export const SNAPSHOT_MS = 8000;
/** A page that never finishes loading is pictured as it is at this point. */
const LOAD_MS = 6000;
const SETTLE_MS = 1200;

/** A cookie or consent box over the middle of the page: a picture of that says nothing about the page. */
export const BANNER_SCRIPT = `(() => {
  const w = innerWidth, h = innerHeight;
  for (let e = document.elementFromPoint(w / 2, h / 2); e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
    const s = getComputedStyle(e);
    if (s.position !== 'fixed' && s.position !== 'sticky' && !e.matches('dialog,[role=dialog],[aria-modal=true]')) continue;
    const r = e.getBoundingClientRect();
    if (r.width * r.height > w * h * 0.15 && /cookie|consent|gdpr|privacy (choices|settings|preferences)/i.test((e.innerText || '').slice(0, 3000))) return true;
  }
  return false;
})()`;

/** Nearly one color: nothing was drawn yet, or a blank page. `bgra` is a small copy of the picture. */
export function nearlyBlank(bgra: Uint8Array): boolean {
    const seen = new Map<number, number>();
    let most = 0;
    for (let i = 0; i + 3 < bgra.length; i += 4) {
        const k = ((bgra[i] >> 3) << 10) | ((bgra[i + 1] >> 3) << 5) | (bgra[i + 2] >> 3);
        const n = (seen.get(k) ?? 0) + 1;
        seen.set(k, n);
        if (n > most) most = n;
    }
    return most >= (bgra.length / 4) * 0.99;
}

function encode(img: NativeImage): PagePicture | null {
    const small = img.resize({ ...OUT, quality: 'best' });
    for (const q of [82, 68, 52, 36]) {
        const b = small.toJPEG(q);
        if (b.length > 0 && b.length <= PICTURE_MAX_BYTES) return { bytes: new Uint8Array(b.buffer, b.byteOffset, b.byteLength), ...OUT };
    }
    return null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function takeSnapshot(owner: WebContents, window: BaseWindow, o: SnapshotAsk, d: WebSlotDeps): Promise<PagePicture | null> {
    const slot = new WebSlot(owner, window, {
        slot: randomUUID(), url: o.url, sites: o.sites, links: 'page', ...(o.within !== undefined ? { within: o.within } : {}),
        input: 'view', sound: false, zoom: 1, layout: 'desktop', dark: o.dark,
    }, { ...d, behind: VIEW }, () => undefined);
    const began = Date.now();
    let over = false;
    const run = async (): Promise<PagePicture | null> => {
        await slot.open();
        while (!over && slot.phase() === 'loading' && Date.now() - began < LOAD_MS) await sleep(100);
        if (over || (slot.phase() !== 'ready' && !(slot.phase() === 'loading' && slot.committedPage))) return null;
        await sleep(SETTLE_MS);
        if (over || slot.phase() === 'stopped' || await slot.adult() || await slot.look<boolean>(BANNER_SCRIPT)) return null;
        const img = await slot.contents?.capturePage().catch(() => null);
        if (!img || img.isEmpty() || slot.phase() === 'stopped' || nearlyBlank(img.resize({ width: 64, height: 36 }).toBitmap())) return null;
        return encode(img);
    };
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([run(), new Promise<null>((ok) => { timer = setTimeout(() => ok(null), SNAPSHOT_MS); })]);
    } catch { return null; } finally {
        over = true;
        clearTimeout(timer);
        slot.close();
    }
}
