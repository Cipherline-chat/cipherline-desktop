/**
 * What the frame layer and the small window tell each other: the box the picture belongs in (the window draws it), and
 * the size each app's page last had in front (the frame layer measures it). Kept out of the store: these follow layout.
 */
let picture: HTMLElement | null = null;
export const setMiniPicture = (el: HTMLElement | null): void => { picture = el; };
export const miniPicture = (): HTMLElement | null => (picture?.isConnected ? picture : null);

const sizes = new Map<string, { width: number; height: number }>();
export const noteAppSize = (installId: string, width: number, height: number): void => { sizes.set(installId, { width, height }); };
export const appSize = (installId: string): { width: number; height: number } | null => sizes.get(installId) ?? null;

/** The apps showing a video of the host's player now: their small window is the player itself. */
type Size = { width: number; height: number };
const videos = new Map<string, Size | null>();
/** `min`: the smallest size the site's player allows, when it is bigger than the window's usual one. */
export const noteAppVideo = (installId: string, on: boolean, min?: Size | null): void => { if (on) videos.set(installId, min ?? null); else videos.delete(installId); };
export const appVideo = (installId: string): boolean => videos.has(installId);
export const appVideoMin = (installId: string): Size | null => videos.get(installId) ?? null;
