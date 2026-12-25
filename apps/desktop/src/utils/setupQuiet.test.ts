import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { holdForSetup, setupQuietMs, SETUP_QUIET_AFTER_MS, __resetSetupQuietForTests } from './setupQuiet';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string) => readFileSync(join(SRC, f), 'utf8');

describe('setup quiet time', () => {
    beforeEach(() => { vi.useFakeTimers(); __resetSetupQuietForTests(); });
    afterEach(() => vi.useRealTimers());

    it('lets pop-ups through when no setup ran', () => {
        expect(setupQuietMs()).toBe(0);
    });
    it('stays quiet while the setup is up, however long it takes', () => {
        holdForSetup();
        vi.advanceTimersByTime(60 * 60_000);
        expect(setupQuietMs()).toBeGreaterThan(0);
    });
    it('stays quiet for a while after the setup closes, then opens', () => {
        const release = holdForSetup();
        release();
        release(); // twice is harmless
        expect(setupQuietMs()).toBe(SETUP_QUIET_AFTER_MS);
        vi.advanceTimersByTime(SETUP_QUIET_AFTER_MS);
        expect(setupQuietMs()).toBe(0);
    });
    it('is wired to the setup gate, the achievement toast and the level-up', () => {
        expect(read('components/onboarding/useOnboardingGate.ts')).toContain('holdForSetup()');
        expect(read('components/AchievementsHost.tsx')).toContain('setupQuietMs()');
        expect(read('components/levelUp/LevelUpHost.tsx')).toContain('setupQuietMs()');
    });
});
