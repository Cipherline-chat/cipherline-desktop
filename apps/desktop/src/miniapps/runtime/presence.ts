/**
 * Who has an app open (contract §20.1). `miniapp:watch {install_id, session_id, on}` goes out when a frame is up on a
 * session, again after a reconnect (the server keeps a watch with the socket and nothing else), and off when the frame
 * closes or switches. In a large server only watchers get an app's live pushes, so every frame watches, whether or not
 * its app shows who is here. The realtime hook registers the sender; nothing is queued while the socket is down.
 *
 * A room's app may also say that nothing goes on in it any more (`rooms.live`, contract §22): that one yes or no goes with
 * the watch, is said again after a reconnect, and ends with the visit.
 */
import type { SealedBody } from '../api';
import { WATCH_CHANGED_EVENT } from './roomFaces';

type Sender = (event: string, data: unknown) => boolean;

let sender: Sender | null = null;
export function registerMiniappWsSender(s: Sender | null): void { sender = s; }

/** `face`: the app said this member is taking part (`faces.set`); its label is sealed. */
type Watching = { installId: string; sessionId: string; n: number; live: boolean; face?: { label?: SealedBody } };
const watching = new Map<string, Watching>();
/** `live` is sent when it says something: off, or just changed. Missing means on, which is what an older API assumes. */
const send = (installId: string, sessionId: string, on: boolean, live?: boolean, more?: { face: boolean; label?: SealedBody }) => {
    sender?.('miniapp:watch', { install_id: installId, session_id: sessionId, on, ...(live === undefined ? {} : { live }), ...more });
};
const faceWords = (w: Watching) => (w.face ? { face: true, ...(w.face.label ? { label: w.face.label } : {}) } : undefined);
const again = () => { for (const w of watching.values()) send(w.installId, w.sessionId, true, w.live ? undefined : false, faceWords(w)); };
/** The channel list looks at its faces again (runtime/roomFaces.ts). */
const told = () => { if (typeof window !== 'undefined') window.dispatchEvent?.(new Event(WATCH_CHANGED_EVENT)); };

/** §22: whether something goes on in the room this window has open. Sent on change only. */
export function setRoomLive(installId: string, sessionId: string, live: boolean): void {
    const w = watching.get(`${installId}/${sessionId}`);
    if (!w || w.live === live) return;
    w.live = live;
    send(installId, sessionId, true, live);
    told();
}

/** §22 `faces.set`: this member's picture on the app's row, for as long as this visit lasts. */
export function setFace(installId: string, sessionId: string, face: { label?: SealedBody } | null): void {
    const w = watching.get(`${installId}/${sessionId}`);
    if (!w || (!face && !w.face)) return;
    w.face = face ?? undefined;
    send(installId, sessionId, true, w.live ? undefined : false, face ? faceWords(w) : { face: false });
    told();
}

export function watchSession(installId: string, sessionId: string): () => void {
    const key = `${installId}/${sessionId}`;
    const w = watching.get(key) ?? { installId, sessionId, n: 0, live: true };
    if (!watching.size && typeof window !== 'undefined') window.addEventListener('cipherline:ws-connected', again);
    watching.set(key, w);
    if (++w.n === 1) { send(installId, sessionId, true); told(); }
    let done = false;
    return () => {
        if (done) return;
        done = true;
        if (--w.n) return;
        watching.delete(key);
        send(installId, sessionId, false);
        told();
        if (!watching.size && typeof window !== 'undefined') window.removeEventListener('cipherline:ws-connected', again);
    };
}
