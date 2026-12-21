import { useMemo } from 'react';
import { pngFor } from './images';
// Like the real hook: the result only changes when the emoji SET changes.
export function useServerEmojiUrls(refs: { attachmentId: string }[]): Record<string, string> {
    const key = refs.map(r => r.attachmentId).join(',');
    return useMemo(() => {
        const out: Record<string, string> = {};
        for (const id of key ? key.split(',') : []) out[id] = pngFor(id);
        return out;
    }, [key]);
}
export function useServerEmojiUrl(ref: { attachmentId: string } | null) { return ref ? pngFor(ref.attachmentId) : null; }
