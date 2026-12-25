import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appFrameKey } from '../ui/frameBoot';

const v = { installId: 'i', sessionId: 's', channelId: 'c', serverId: 'g', appId: 'a', releaseId: 'r' };

describe('app frame key (Pruva round 4: a second Join left the app deaf under "Opening …")', () => {
    it('changes with everything the frame set-up reads, so the frame reloads instead of re-running', () => {
        const k = appFrameKey(v, 'clapp://x/index.html');
        for (const f of Object.keys(v) as (keyof typeof v)[]) expect(appFrameKey({ ...v, [f]: 'other' }, 'clapp://x/index.html')).not.toBe(k);
        expect(appFrameKey(v, 'clapp://y/index.html')).not.toBe(k);
        expect(appFrameKey({ ...v }, 'clapp://x/index.html')).toBe(k);
    });
    it('is the key the frame layer mounts AppFrame with', () => {
        const src = readFileSync(join(__dirname, '../FrameLayer.tsx'), 'utf8');
        expect(src).toMatch(/<AppFrame\s+[^>]*key=\{appFrameKey\(view, frame\.src\)\}/);
    });
    it('every dependency of the set-up effect is in the key', () => {
        const src = readFileSync(join(__dirname, '../AppFrame.tsx'), 'utf8');
        const deps = /\}, \[(view\.installId[^\]]*)\]\);/.exec(src)![1].split(',').map((x) => x.trim());
        // `leaving` is the one exception: it only ever goes from false to true, to close the old page's port while its picture
        // stays up. In the key it would remount that page instead; the set-up must then do nothing.
        expect(deps.filter((x) => x !== 'leaving').sort()).toEqual(['frameSrc', ...Object.keys(v).map((k) => `view.${k}`)].sort());
        expect(src).toMatch(/if \(!frame \|\| leaving\) return;/);
    });
});
