/**
 * The app's own page on its tab in App Settings (contract §5.5), when Cipherline's own fields (§5.4) sit above it.
 *
 * Found in the 2026-12-15 run of every app's tab in the real dialog (harness/app-settings-tab-shots.mjs): with Party
 * Night's five switches above it, its page got a 320px window at 1000x720 (the frame's min-height) inside a tab that
 * scrolled too, and never more however far the tab was scrolled. The page block was then made as tall as the tab, which
 * gave every window size two scroll bars. Since 2026-12-23 a page draws those settings itself (`ui.ownSettings`) and has the
 * tab alone; a page that leaves them to Cipherline takes what they leave, and never less than 440px.
 * The harness checks it in a real browser; this is the source guard, for the same reason as
 * components/cl/modalScroll.test.ts (no component renderer here).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p: string[]) => readFileSync(join(here, ...p), 'utf8');
const css = read('..', 'ui', 'miniapps.css');
const dialog = read('..', 'ui', 'AppSettingsDialog.tsx');
const rule = (sel: string) => {
    const at = css.indexOf(`${sel}{`);
    return at < 0 ? null : css.slice(at + sel.length + 1, css.indexOf('}', at));
};

describe('the app\'s page below Cipherline\'s fields (contract §5.5)', () => {
    it('takes the rest of the tab, and keeps a usable height in a small window while the fields scroll away', () => {
        expect(rule('.mapp-admin-block.mapp-settings-page')).toMatch(/(^|;)min-height:min\(100%,440px\)($|;)/);
    });
    it('the dialog gives the page block both classes only when there are fields above it, and draws none when the page draws them', () => {
        expect(dialog).toContain(`const fields = hasFields && (!page || pageOwns === false);`);
        expect(dialog).toContain(`fields ? 'mapp-admin-block mapp-settings-page' : 'mapp-settings-page'`);
    });
    it('the tab is a flex column with a height of its own, so 100% means the tab', () => {
        expect(dialog).toMatch(/flex-1 min-h-0 overflow-y-auto[^"`]*flex flex-col gap-3[^"`]*`\} data-modal-scroll data-testid="mapp-app-tab"/);
        expect(dialog).toMatch(/h-\[min\(720px,calc\(100dvh-190px\)\)\] min-h-\[160px\] shrink-0 flex flex-col' : 'hidden'\}>\{appTab\(\)\}/);
    });
    it('without fields the page fills the tab on its own and the frame keeps its floor', () => {
        expect(rule('.mapp-settings-page')).toMatch(/flex:1 1 auto/);
        expect(rule('.mapp-settings-frame')).toMatch(/min-height:320px/);
    });
});
