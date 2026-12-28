/**
 * §39 who is changing how loud I hear people, and in which call. One app at a time, one call at a time.
 *
 * The call registers itself here (useProximityCall in SidebarConference). An app holds proximity from the member's "on" until:
 * Off in the call controls, the app closing, crashing or saying nothing for 5 s, the ability being switched off, the yes taken
 * back, or the call ending or changing. Every one of them ramps everybody back to the member's own volume.
 *
 * Nothing here tells an app who is talking or what volume the member set.
 */
import { Miniapps } from '@cipherline/shared';
import { applyMix, resetMix, setQuietProbe, type Mix } from './mix';

export interface CallInfo {
    /** A new value = another call. */
    key: string;
    /** A call of two people with no group, huddle or channel: proximity does not apply. */
    oneToOne: boolean;
    /** The other people, by user id: no helper connections, no voice bots. */
    people: string[];
    /** A server's call: that server (null when this device does not know which). Absent for a DM, group call or huddle. */
    serverId?: string | null;
}

export type OffWhy = 'member' | 'app' | 'silent' | 'switched' | 'gone' | 'call';

export interface Holder { owner: object; installId: string; serverId: string; appId: string; app: string; onOff?: (why: OffWhy) => void }

let call: CallInfo | null = null;
let holder: (Holder & { timer: ReturnType<typeof setTimeout> | null; people: Map<string, string>; waiting: number | null; mix: Map<string, Mix> }) | null = null;
const listeners = new Set<() => void>();
let version = 0;
const bump = () => { version++; for (const l of [...listeners]) l(); };

const watch = () => {
    if (!holder) return;
    if (holder.timer) clearTimeout(holder.timer);
    holder.timer = setTimeout(() => proximity.release('silent'), Miniapps.ProximityLimits.PROXIMITY_SILENT_MS);
};

export const proximity = {
    subscribe(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
    version: (): number => version,
    call: (): CallInfo | null => call,
    holder: (): Holder | null => holder,
    on: (owner: object): boolean => holder?.owner === owner,
    holds: (installId: string): boolean => holder?.installId === installId,
    /** How many in the call have not pressed "Turn on" (null: it could not be checked). 0 while off. */
    waiting: (): number | null => (holder ? holder.waiting : 0),

    /** The call this device is in, as it stands (null = none). */
    setCall(next: CallInfo | null, isQuiet?: (userId: string) => boolean): void {
        const changedCall = next?.key !== call?.key;
        const same = !changedCall && next?.oneToOne === call?.oneToOne && next?.serverId === call?.serverId && next?.people.join() === call?.people.join();
        setQuietProbe(isQuiet ?? null);
        if (same) return;
        if (changedCall) {
            // The other call's people are gone with it: nothing left to ramp.
            if (holder) proximity.release('call');
            resetMix();
        }
        call = next;
        if (holder && next?.oneToOne) proximity.release('call');
        bump();
    },

    /** Something other than the call changed what an app may hear of it (a yes given or taken back): look again. */
    poke: (): void => bump(),

    /** The member said yes. `people`: the app's ids for the people it may name, filled by the handlers. */
    start(h: Holder): void {
        if (holder && holder.owner !== h.owner) proximity.release('switched');
        if (!holder) holder = { ...h, timer: null, people: new Map(), waiting: 0, mix: new Map() };
        watch();
        bump();
    },

    /** `appId -> userId` for the people of the call this app may name. */
    knows(owner: object, people: ReadonlyMap<string, string>, waiting: number | null = 0): void {
        if (holder?.owner !== owner) return;
        holder.people = new Map(people);
        if (holder.waiting !== waiting) { holder.waiting = waiting; bump(); }
        // Somebody the app may no longer name is heard normally again, at once.
        const named = new Set(people.values());
        const gone = [...holder.mix.keys()].filter((u) => !named.has(u));
        if (!gone.length) return;
        for (const u of gone) holder.mix.delete(u);
        applyMix(holder.mix);
    },

    /** False when this app does not hold proximity. Ids it was never told are ignored. */
    set(owner: object, v: Record<string, number>, pan: Record<string, number> = {}): boolean {
        if (holder?.owner !== owner) return false;
        watch();
        const here = new Set(call?.people);
        const next = new Map<string, Mix>();
        for (const id of new Set([...Object.keys(v), ...Object.keys(pan)])) {
            const userId = holder.people.get(id);
            if (userId && here.has(userId)) next.set(userId, { v: v[id] ?? 1, pan: pan[id] ?? 0 });
        }
        holder.mix = next;
        applyMix(next);
        return true;
    },

    release(why: OffWhy, owner?: object): void {
        const h = holder;
        if (!h || (owner && h.owner !== owner)) return;
        holder = null;
        if (h.timer) clearTimeout(h.timer);
        applyMix(new Map());
        bump();
        h.onOff?.(why);
    },
    releaseServer(serverId: string): void { if (holder?.serverId === serverId) proximity.release('gone'); },
    releaseInstall(installId: string, why: OffWhy): void { if (holder?.installId === installId) proximity.release(why); },

    /** Tests only. */
    reset(): void { proximity.release('gone'); call = null; resetMix(); bump(); },
};
