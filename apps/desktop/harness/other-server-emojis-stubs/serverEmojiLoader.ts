import { pngFor } from './images';
export interface EmojiImageRef { serverId: string | null; attachmentId: string; keyB64: string; nonceB64: string }
export async function loadEmojiUrl(ref: EmojiImageRef): Promise<string | null> { return pngFor(ref.attachmentId); }
export async function loadEmojiUrls(refs: EmojiImageRef[]) { return refs.map(r => pngFor(r.attachmentId)); }
export function prefetchServerEmojis() {}
export function peekEmojiUrl(id: string) { return pngFor(id); }
