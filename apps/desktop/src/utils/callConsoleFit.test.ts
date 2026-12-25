import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    dockGeometry, consoleWidthForPanel, MIN_CONTROL_PX, stripHeight, STATUS_ROW_PX, CONTROL_HEIGHT_PX, CONTROL_HEIGHT_ROOMY_PX, NARROW_TIER_BELOW_PX, ROOMY_FROM_PX,
    DOCK_MAX_PX, SHARE_CHEVRON_FRACTION, TINY_TIER_BELOW_PX, LEAVE_ICON_PX, consoleWidthForList, NS_LABEL_FROM_PX, CITY_FROM_PX, NS_GAP_PX,
} from './callConsoleFit';
import { DARK_ISLAND_SELECTORS } from '../theme/themes';
import { FS_CONSOLE_CONTROL_PX, fullscreenConsoleBox } from './fullscreenCallLayout';

const SRC = resolve(__dirname, '..');
const css = readFileSync(resolve(SRC, 'index.css'), 'utf8');
const dashboard = readFileSync(resolve(SRC, 'components/Dashboard.tsx'), 'utf8');
const rightPanelMin = Number(/const RIGHT_PANEL_MIN_PX = (\d+);/.exec(dashboard)?.[1]);
const listMin = Number(/const SIDEBAR_MIN_PX = (\d+);/.exec(dashboard)?.[1]);
const dock = css.slice(css.indexOf('/* ── Call strip'), css.indexOf('/* Joining controls (call/JoiningControlBar.tsx)'));

describe('call strip fits the docked panel at every width', () => {
    it('reads the right panel floor from Dashboard', () => {
        expect(rightPanelMin).toBeGreaterThan(0);
        expect(listMin).toBeGreaterThan(0);
        expect(listMin).toBeLessThan(rightPanelMin); // the list is the tighter place
        expect(dashboard).toContain('<CallDock place="list">');
        expect(dashboard).toContain('<CallDock place="panel">');
    });

    for (const live of [false, true]) {
        it(`every control is >= ${MIN_CONTROL_PX}px wide and the top row never collides, from the channel list's floor up (${live ? 'share live' : 'no share'})`, () => {
            const bad: string[] = [];
            for (let w = consoleWidthForList(listMin); w <= 900; w += 0.25) {
                const g = dockGeometry(w, live);
                if (g.cell < MIN_CONTROL_PX) bad.push(`${w}: cell ${g.cell.toFixed(2)}`);
                if (live && g.shareStop < MIN_CONTROL_PX) bad.push(`${w}: share stop ${g.shareStop.toFixed(2)}`);
                if (g.statusSlack < 0) bad.push(`${w}: top row short by ${(-g.statusSlack).toFixed(2)}`);
                if (g.dockW > w + 0.01) bad.push(`${w}: dock ${g.dockW} wider than the console`);
            }
            expect(bad).toEqual([]);
        });
    }

    it('it is a slim strip, not a pad: a third less high than the 131px it took, still a comfortable target', () => {
        for (const w of [consoleWidthForList(listMin), consoleWidthForPanel(rightPanelMin), 330, 460]) {
            expect(stripHeight(w)).toBeLessThanOrEqual(88);
            expect(dockGeometry(w, false).height).toBeGreaterThanOrEqual(32);
        }
        // The last row of the panel scrolls clear of it.
        expect(dashboard).toContain("callAt.bar === 'panel' ? ' pb-24' : ''");
        expect(stripHeight(460)).toBeLessThan(96);
        expect(Math.max(...[180, 230, 330, 460].map(stripHeight))).toBe(Number(/--cl-calldock-h: (\d+)px;/.exec(css)![1]));
        expect(dashboard).toContain("callAt.bar === 'list' ? ' cl-has-calldock' : ''");
    });

    it('docked it follows the theme; only the one over fullscreen video stays dark', () => {
        expect(DARK_ISLAND_SELECTORS).not.toContain('.cl-console');
        expect(DARK_ISLAND_SELECTORS).toContain('#call-fullscreen-controls-root[data-over="video"] .cl-console');
        expect(readFileSync(resolve(SRC, 'components/call/FullscreenOverlay.tsx'), 'utf8')).toContain("setAttribute('data-over', strip.height > 0 ? 'strip' : 'video')");
        // The panel's own colour and the app's border, as glass: no tint of its own (owner: "don't stick out").
        const strip = /\.cl-calldock \{[^}]*\}/.exec(dock)![0];
        const glass = /\.cl-calldock::before \{[^}]*\}/.exec(dock)![0];
        expect(strip).toContain('border-top: 1px solid var(--cl-border);');
        expect(glass).toContain('background: linear-gradient(color-mix(in srgb, var(--cl-deep) 72%, transparent) 32px, color-mix(in srgb, var(--cl-deep) 52%, transparent) 60px);');
        expect(glass).toContain('  backdrop-filter: blur(6px) saturate(150%);');
        // On the strip itself it would become the frame of the fixed noise panel and share menu inside it.
        expect(strip).not.toContain('backdrop-filter');
        // No pad of its own any more: no ground, shadow or blur on the grid itself.
        const grid = /\.cl-console-inner \{\n {2}--cs: 34px;[^}]*\}/.exec(dock)![0];
        expect(grid).not.toMatch(/background:|box-shadow|backdrop-filter|border-radius/);
        expect(readFileSync(resolve(SRC, 'styles/theme-light.css'), 'utf8')).not.toMatch(/\.cl-console-inner \{/);
    });

    it('positive control: a 7-column dock (Leave back in row 2, plus a ping cell) would break the floor', () => {
        const w = consoleWidthForPanel(rightPanelMin);
        const g = dockGeometry(w, true);
        const sevenCols = (w - 6 * g.cg) / 7.56;
        expect(sevenCols).toBeLessThan(MIN_CONTROL_PX);
    });

    it('index.css carries the dock this model mirrors', () => {
        expect(dock.length).toBeGreaterThan(200);
        expect(dock).toContain('grid-template-columns: repeat(5, minmax(0, 1fr));');
        expect(dock).toContain('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.56fr) minmax(0, 1fr);');
        expect(dock).toContain(`--cs: ${CONTROL_HEIGHT_PX}px;`);
        expect(dock).toContain(`--sh: ${STATUS_ROW_PX}px;`);
        expect(dock).toContain('--cg: 6px;');
        expect(dock).toContain('  padding: 7px 8px 8px;\n');
        expect(dock).toContain(`.cl-console-inner[data-live-share] { --cs: ${CONTROL_HEIGHT_ROOMY_PX}px;`);
        expect(dock).toContain(`max-width: ${DOCK_MAX_PX}px;`);
        expect(dock).toContain(`@container (max-width: ${NARROW_TIER_BELOW_PX - 0.02}px) {\n  .cl-console-inner { --cg: 5px; }`);
        expect(dock).toContain(`@container (max-width: ${TINY_TIER_BELOW_PX - 0.02}px) {\n  .cl-calldock .cl-console-inner { --cg: 4px; }\n  .cl-calldock .cl-console-inner > .cl-ctrlbtn--wide { width: ${LEAVE_ICON_PX}px;`);
        expect(dock).toContain(`@container (min-width: ${ROOMY_FROM_PX}px)`);
        expect(dock).toContain(`flex: 0 0 ${SHARE_CHEVRON_FRACTION * 100}%;`);
        // the noise switch's label + the city breakpoints, and the status row gap, the model assumes
        expect(dock).toContain(`@container (max-width: ${NS_LABEL_FROM_PX - 0.02}px) {\n  .cl-ns-switch { padding: 0; width: 26px;`);
        expect(dock).toContain(`@container (max-width: ${CITY_FROM_PX - 0.02}px) {\n  .cl-console-status .cl-ping-city { display: none; }`);
        expect(dock).toContain(`.cl-console-status { gap: ${NS_GAP_PX}px; }`);
        expect(dock).toContain('.cl-console-status .cl-ping-ms { font-size: 12px;');
        // Since 2026-12-12 the dock is ALSO the fullscreen console: no dock rule is scoped off the stage any
        // more, and the stage's own block only sizes it and puts a card of glass around it.
        expect(css).not.toContain(':not(#call-fullscreen-controls-root *)');
        const fs = css.slice(css.indexOf('/* The dock, on the fullscreen stage'), css.indexOf('/* Cinema idle'));
        const box = fullscreenConsoleBox();
        expect(fs).toContain(`--cs: var(--cl-fs-console-cs, ${FS_CONSOLE_CONTROL_PX}px);`);
        expect(fs).toContain(`--sh: var(--cl-fs-console-sh, ${STATUS_ROW_PX}px);`);
        expect(fs).toContain('grid-template-rows: var(--sh) var(--cs);');
        // As wide as the right panel at its narrowest, where these rows are proven to fit; and the docked strip's own columns.
        expect(box.width).toBeGreaterThanOrEqual(rightPanelMin);
        expect(fs).not.toContain('grid-template-columns');
    });
});
