/** The open apps that take dropped files. The drop zone (FilesHost) lays itself over these. */
import type { PickedInfo, FrameRef } from './native';

export interface DropTarget {
    frame: FrameRef;
    appName: string;
    dropped: (files: PickedInfo[]) => void;
}

const targets = new Map<string, DropTarget>();
const listeners = new Set<() => void>();
let list: readonly DropTarget[] = [];
const tell = () => { list = [...targets.values()]; for (const l of [...listeners]) l(); };

export function setDropTarget(owner: string, t: DropTarget): void { targets.set(owner, t); tell(); }
export function removeDropTarget(owner: string): void { if (targets.delete(owner)) tell(); }
export const dropTargets = (): readonly DropTarget[] => list;
export const subscribeDropTargets = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
