/**
 * The abilities Cipherline has switched off (contract §31), as this device last heard it: with `me` when an app opens, and by
 * the `miniapp:abilities` push while it runs. Only this file holds the list.
 */
import { Miniapps } from '@cipherline/shared';

let off: readonly Miniapps.AbilityName[] = [];
const listeners = new Set<() => void>();

export const abilitiesOff = (): readonly Miniapps.AbilityName[] => off;
export const isAbilityOff = (name: Miniapps.AbilityName): boolean => off.includes(name);

/** Anything that is not a list (an older server says nothing) changes nothing. */
export function setAbilitiesOff(v: unknown): void {
    if (!Array.isArray(v)) return;
    const next = Miniapps.parseAbilitiesOff(v);
    if (next.join() === off.join()) return;
    off = next;
    for (const l of [...listeners]) l();
}

export function onAbilitiesOff(l: () => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}
