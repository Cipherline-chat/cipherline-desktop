/** For the files ability: how to read a file a frame got from `files.pick`. */
import type { PickedBytes } from './env';

export let pickedReader: ((owner: object, handle: string) => Promise<PickedBytes | null>) | null = null;
export function setPickedFileReader(fn: typeof pickedReader): void { pickedReader = fn; }
