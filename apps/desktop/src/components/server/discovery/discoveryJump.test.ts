// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { discoveryJump, spotlight, SPOT_CLASS } from './discoveryJump';
import type { ReadinessTarget } from '../../discover/discoveryApi';

const SERVER_DIR = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(SERVER_DIR, rel), 'utf8');

describe('discoveryJump: where "Take me there" goes', () => {
    it('maps every requirement that a setting fixes to a page (and the two inline ones to nothing)', () => {
        const table: Array<[ReadinessTarget, ReturnType<typeof discoveryJump>]> = [
            ['account_security', { userSettings: 'devices' }],
            ['roles', { tab: 'roles' }],
            ['rules_gate', { tab: 'rules', rulesPage: 'rules', selector: '[data-testid="rules-gate"]' }],
            ['safety_level', { tab: 'safety', safetyTarget: 'level', selector: '[data-testid="safety-level"]' }],
            ['safety_join', { tab: 'safety', safetyTarget: 'join', selector: '[data-testid="cond-age"]' }],
            ['safety_raid', { tab: 'safety', safetyTarget: 'spam', selector: '[data-testid="rule-raid"]' }],
            ['rules_media', { tab: 'rules', rulesPage: 'filters', selector: '[data-preset="explicit_blur"]' }],
            ['server_guide', null],
            ['channels', null],
        ];
        for (const [target, want] of table) expect(discoveryJump(target), target).toEqual(want);
    });

    it('every selector it outlines still exists in the page it opens (a renamed test id fails here, not silently)', () => {
        const where: Record<string, string> = {
            '[data-testid="rules-gate"]': 'rules/RulesTextPanel.tsx',
            '[data-testid="safety-level"]': 'safety/HomeParts.tsx',
            '[data-testid="cond-age"]': 'safety/JoinChecksPage.tsx',
            '[data-testid="rule-raid"]': 'safety/SpamRaidsPage.tsx',
            '[data-preset="explicit_blur"]': 'rules/MediaBlurRow.tsx',
        };
        const targets: ReadinessTarget[] = ['rules_gate', 'safety_level', 'safety_join', 'safety_raid', 'rules_media'];
        for (const t of targets) {
            const sel = discoveryJump(t)!.selector!;
            const [, attr, value] = /^\[(data-[a-z]+)="([^"]+)"\]$/.exec(sel)!;
            expect(read(where[sel]), `${t} → ${where[sel]}`).toContain(`${attr}="${value}"`);
        }
    });
});

describe('spotlight', () => {
    afterEach(() => { document.body.innerHTML = ''; vi.useRealTimers(); });

    it('waits for the control to appear, scrolls it into view and outlines it, then lets go', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] });
        spotlight('[data-testid="x"]', { timeoutMs: 3000 });
        vi.advanceTimersByTime(200);
        const el = document.createElement('div');
        el.setAttribute('data-testid', 'x');
        el.scrollIntoView = vi.fn();
        document.body.appendChild(el);
        vi.advanceTimersByTime(50);
        expect(el.classList.contains(SPOT_CLASS)).toBe(true);
        expect(el.scrollIntoView).toHaveBeenCalled();
        vi.advanceTimersByTime(3000);
        expect(el.classList.contains(SPOT_CLASS)).toBe(false);
    });

    it('gives up quietly when the control never shows, and cancel stops it', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] });
        spotlight('[data-testid="never"]', { timeoutMs: 500 });
        vi.advanceTimersByTime(1000);
        const late = document.createElement('div');
        late.setAttribute('data-testid', 'never');
        document.body.appendChild(late);
        vi.advanceTimersByTime(100);
        expect(late.classList.contains(SPOT_CLASS)).toBe(false);

        const cancel = spotlight('[data-testid="c"]', { timeoutMs: 3000 });
        cancel();
        const c = document.createElement('div');
        c.setAttribute('data-testid', 'c');
        document.body.appendChild(c);
        vi.advanceTimersByTime(100);
        expect(c.classList.contains(SPOT_CLASS)).toBe(false);
    });
});
