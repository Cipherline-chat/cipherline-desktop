import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    dockGeometry, consoleWidthForPanel, legacyCapsuleControlPx, MIN_CONTROL_PX, NARROW_TIER_BELOW_PX, ROOMY_FROM_PX,
    DOCK_MAX_PX, SHARE_CHEVRON_FRACTION, NS_LABEL_FROM_PX, CITY_FROM_PX, NS_GAP_PX,
} from './callConsoleFit';

const SRC = resolve(__dirname, '..');
const css = readFileSync(resolve(SRC, 'index.css'), 'utf8');
const dashboard = readFileSync(resolve(SRC, 'components/Dashboard.tsx'), 'utf8');
const rightPanelMin = Number(/const RIGHT_PANEL_MIN_PX = (\d+);/.exec(dashboard)?.[1]);
const dock = css.slice(css.indexOf('/* ── Call dock'), css.indexOf('/* Joining controls (call/JoiningControlBar.tsx)'));

describe('call dock fits the docked panel at every width', () => {
    it('reads the right panel floor from Dashboard', () => {
        expect(rightPanelMin).toBeGreaterThan(0);
    });

    for (const live of [false, true]) {
        it(`every control is >= ${MIN_CONTROL_PX}px wide and the top row never collides, from the panel floor up (${live ? 'share live' : 'no share'})`, () => {
            const bad: string[] = [];
            for (let w = consoleWidthForPanel(rightPanelMin); w <= 900; w += 0.25) {
                const g = dockGeometry(w, live);
                if (g.cell < MIN_CONTROL_PX) bad.push(`${w}: cell ${g.cell.toFixed(2)}`);
                if (live && g.shareStop < MIN_CONTROL_PX) bad.push(`${w}: share stop ${g.shareStop.toFixed(2)}`);
                if (g.statusSlack < 0) bad.push(`${w}: top row short by ${(-g.statusSlack).toFixed(2)}`);
                if (g.dockW > w + 0.01) bad.push(`${w}: dock ${g.dockW} wider than the console`);
            }
            expect(bad).toEqual([]);
        });
    }

    it('the dock is bigger than the capsule it replaced at the panel floor and at a laptop panel', () => {
        for (const panel of [rightPanelMin, 275]) {
            const w = consoleWidthForPanel(panel);
            const g = dockGeometry(w, false);
            expect(g.cell).toBeGreaterThan(legacyCapsuleControlPx(w));
            expect(g.height).toBeGreaterThan(legacyCapsuleControlPx(w));
        }
    });

    it('positive control: a 7-column dock (Leave back in row 2, plus a ping cell) would break the floor', () => {
        const w = consoleWidthForPanel(rightPanelMin);
        const g = dockGeometry(w, true);
        const sevenCols = (w - 2 * g.cp - 6 * g.cg) / 7.56;
        expect(sevenCols).toBeLessThan(MIN_CONTROL_PX);
    });

    it('index.css carries the dock this model mirrors', () => {
        expect(dock.length).toBeGreaterThan(200);
        expect(dock).toContain('grid-template-columns: repeat(5, minmax(0, 1fr));');
        expect(dock).toContain('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.56fr) minmax(0, 1fr);');
        expect(dock).toContain('--cs: 46px;');
        expect(dock).toContain('--cg: 8px;');
        expect(dock).toContain('--cp: 10px;');
        expect(dock).toContain(`max-width: ${DOCK_MAX_PX}px;`);
        expect(dock).toContain(`@container (max-width: ${NARROW_TIER_BELOW_PX - 0.02}px) {\n  .cl-console-inner { --cg: 6px; --cp: 8px; }`);
        expect(dock).toContain(`@container (min-width: ${ROOMY_FROM_PX}px)`);
        expect(dock).toContain(`flex: 0 0 ${SHARE_CHEVRON_FRACTION * 100}%;`);
        // the noise switch's label + the city breakpoints, and the status row gap, the model assumes
        expect(dock).toContain(`@container (max-width: ${NS_LABEL_FROM_PX - 0.02}px) {\n  .cl-ns-switch { padding: 0; width: 26px;`);
        expect(dock).toContain(`@container (max-width: ${CITY_FROM_PX - 0.02}px) {\n  .cl-console-status .cl-ping-city { display: none; }`);
        expect(dock).toContain(`.cl-console-status { gap: ${NS_GAP_PX}px; }`);
        expect(dock).toContain('.cl-console-status .cl-ping-ms { font-size: 12px;');
        // Since 2026-12-12 the dock is ALSO the fullscreen console: no dock rule is scoped off the stage any
        // more, and the stage's own block only re-sizes it (five equal cells under a status row).
        expect(css).not.toContain(':not(#call-fullscreen-controls-root *)');
        const fs = css.slice(css.indexOf('/* The dock, on the fullscreen stage'), css.indexOf('/* Cinema idle'));
        expect(fs).toContain('--sh: var(--cl-fs-console-sh, 34px);');
        expect(fs).toContain('grid-template-rows: var(--sh) var(--cs);');
        expect(fs).toContain('grid-template-columns: repeat(5, minmax(0, 1fr));');
    });
});
