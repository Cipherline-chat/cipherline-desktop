/**
 * The member's own yes to one app in one server, for what stays on this device (contract §31.5): status, proximity, and a
 * site whose links may open without asking. What must follow the person (the linked account) lives on the server
 * (`miniappsApi.memberYes`). Settings → Connections lists both and takes them back.
 */
import { miniappsStore } from '../store';
import { ABILITY_WORDS_VERSION } from './words';

/** `links:<host>`: one site. */
export type LocalWhat = 'status' | 'call.proximity' | `links:${string}`;
export interface LocalGrant { installId: string; what: string; app: string; server: string }

const listeners = new Set<(installId: string, what: string) => void>();
const key = (installId: string, what: string) => `${installId}:${what}`;

export const grants = {
    /** A yes to older words does not count: the question is asked again. */
    has(installId: string, what: LocalWhat): boolean {
        return miniappsStore.localYes()[key(installId, what)]?.words === ABILITY_WORDS_VERSION;
    },
    /** Only after the member answered Cipherline's own question. `names`: what Connections will call it. */
    give(installId: string, what: LocalWhat, names: { app: string; server: string }): void {
        miniappsStore.setLocalYes(key(installId, what), { words: ABILITY_WORDS_VERSION, app: names.app, server: names.server });
    },
    take(installId: string, what: string): void {
        miniappsStore.setLocalYes(key(installId, what), null);
        for (const l of [...listeners]) l(installId, what);
    },
    list(): LocalGrant[] {
        return Object.entries(miniappsStore.localYes()).map(([k, v]) => {
            const i = k.indexOf(':');
            return { installId: k.slice(0, i), what: k.slice(i + 1), app: v.app, server: v.server };
        });
    },
    /** For the ability that must stop at once (a status to clear, volumes to reset). */
    onTaken(l: (installId: string, what: string) => void): () => void {
        listeners.add(l);
        return () => { listeners.delete(l); };
    },
};
