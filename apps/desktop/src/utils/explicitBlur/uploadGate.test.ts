import { describe, expect, it, vi } from 'vitest';
import { blockedUploadMessage, gateBlockedUploads, isCheckableImage, sendIsBlocked } from './uploadGate';

const file = (name: string, type: string) => ({ name, type }) as unknown as File;

describe('sendIsBlocked: the sender-side refusal applies only in a server channel whose rule is Block', () => {
    const p = (scope: 'server' | 'dm', serverForcesBlur: boolean, serverBlocks: boolean) => sendIsBlocked({ scope, serverForcesBlur, serverBlocks });
    it('server + ask + Block = blocked; any other combination is not', () => {
        expect(p('server', true, true)).toBe(true);
        expect(p('server', true, false)).toBe(false);   // a Blur server: the picture is sent WITH its label instead
        expect(p('server', false, true)).toBe(false);
        expect(p('server', false, false)).toBe(false);
        expect(p('dm', true, true)).toBe(false);        // a server ask never reaches a DM
    });
});

describe('gateBlockedUploads: the sender side of a server whose rule is Block', () => {
    it('does nothing when the channel is not a Block channel (no check, nothing refused)', async () => {
        const check = vi.fn(async () => true);
        expect(await gateBlockedUploads([file('a.png', 'image/png')], false, check)).toEqual({ refused: [] });
        expect(check).not.toHaveBeenCalled();
    });

    it('refuses explicit pictures outright (no "use anyway"), keeps the rest, checks only images', async () => {
        const a = file('a.png', 'image/png');
        const b = file('b.gif', 'image/gif');
        const pdf = file('doc.pdf', 'application/pdf');
        const seen: string[] = [];
        const check = async (blob: Blob) => { seen.push((blob as unknown as File).name); return (blob as unknown as File) === b; };
        expect(await gateBlockedUploads([a, pdf, b], true, check)).toEqual({ refused: [b] });
        expect(seen).toEqual(['a.png', 'b.gif']);
    });

    it('recognises the image types the model can score; videos and documents are not classified', () => {
        for (const t of ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/avif', 'IMAGE/PNG']) expect(isCheckableImage({ type: t })).toBe(true);
        for (const t of ['image/svg+xml', 'video/mp4', 'application/pdf', '', 'text/plain']) expect(isCheckableImage({ type: t })).toBe(false);
    });

    it('copy is calm, names the file(s) and says the draft is kept', () => {
        expect(blockedUploadMessage(['b.gif'])).toContain('"b.gif"');
        expect(blockedUploadMessage(['a', 'b', 'c'])).toContain('3 pictures');
        expect(blockedUploadMessage(['x.png'])).toContain('Your message is still here');
    });
});
