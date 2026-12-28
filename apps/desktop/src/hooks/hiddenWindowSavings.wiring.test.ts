import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Memory/CPU while the window is minimised or in the tray (both hosts disable occlusion tracking, so
 * `visibilityState === 'hidden'` means exactly that): remote video stops being forwarded/decoded and the ping poll
 * stops. Audio is a separate subscription and is never gated here.
 */
const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

describe('hidden-window savings wiring', () => {
    it('a hidden window releases every tile\'s hold on its remote video, and a restored one re-takes it', () => {
        const s = read('../components/call/VideoTile.tsx');
        expect(s).toContain("import { useDocumentHidden } from '../../hooks/useDocumentHidden'");
        expect(s).toMatch(/const windowHidden = useDocumentHidden\(\)/);
        expect(s).toMatch(/if \(!onScreen \|\| windowHidden \|\| !\(demandPub instanceof RemoteTrackPublication\)\) return;\s*\n\s*return retainRemoteVideo\(demandPub\);\s*\n\s*\}, \[onScreen, windowHidden, demandPub\]\)/);
    });

    it('useDocumentHidden tracks visibilitychange and reads visibilityState', () => {
        const s = read('./useDocumentHidden.ts');
        expect(s).toContain("addEventListener('visibilitychange'");
        expect(s).toContain("removeEventListener('visibilitychange'");
        expect(s).toContain("document?.visibilityState === 'hidden'");
        expect(s).toContain('useViewWindow()?.document'); // the window the tile is drawn in: the app's, or the call's own
    });

    it('the ping poll skips while hidden and polls once on return', () => {
        const s = read('./useCallStats.ts');
        expect(s).toMatch(/visibilityState === 'hidden'\) return;/);
        expect(s).toMatch(/addEventListener\('visibilitychange', onVisible\)/);
        expect(s).toMatch(/removeEventListener\('visibilitychange', onVisible\)/);
    });

    it('the audio path is not gated on window visibility', () => {
        const s = read('./useParticipantAudio.ts');
        expect(s).not.toMatch(/useDocumentHidden|visibilityState/);
    });
});
