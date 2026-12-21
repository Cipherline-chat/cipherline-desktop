import { describe, expect, it } from 'vitest';
import { STARTER_STEPS, buildStepsPut, duplicateStep, ladderSummary, nextStep, stepChoiceId, stepChoices, warningsConfigOf } from './warningsLogic';

const view = (config: unknown) => ({ mod: { pending_migration: false, warnings: [], config } }) as never;

describe('warningsConfigOf', () => {
    it('defaults everything an older API leaves out', () => {
        expect(warningsConfigOf(view({}))).toEqual({ ladder: { enabled: false, warn_expiry_days: null, steps: [] }, settings: { require_reason: false, confirm_recent_minutes: 10, default_timeout_s: null } });
        expect(warningsConfigOf(null).ladder.steps).toEqual([]);
    });
    it('reads a template ladder and drops malformed steps', () => {
        const c = warningsConfigOf(view({ ladder: { enabled: true, warn_expiry_days: 90, steps: [...STARTER_STEPS, { count: 0, within_days: 1, action: 'timeout' }, { count: 2, within_days: 1, action: 'nuke' }] }, mod_settings: { require_reason: true, confirm_recent_minutes: 0, default_timeout_s: 600 } }));
        expect(c.ladder.steps).toHaveLength(3);
        expect(c.ladder.warn_expiry_days).toBe(90);
        expect(c.settings).toEqual({ require_reason: true, confirm_recent_minutes: 0, default_timeout_s: 600 });
    });
});

describe('the steps PUT', () => {
    it('sorts like the API, drops a kick length, gives a timeout a length', () => {
        expect(buildStepsPut([{ count: 5, within_days: 30, action: 'kick', duration_s: 3600 }, { count: 3, within_days: 30, action: 'timeout', duration_s: null }]).mod.ladder.steps)
            .toEqual([{ count: 3, within_days: 30, action: 'timeout', duration_s: 3600 }, { count: 5, within_days: 30, action: 'kick' }]);
    });
    it('spots two steps the API would refuse as duplicates', () => {
        expect(duplicateStep([{ count: 3, within_days: 30, action: 'timeout' }, { count: 3, within_days: 30, action: 'ban' }])).toMatchObject({ action: 'ban' });
        expect(duplicateStep([...STARTER_STEPS])).toBeNull();
    });
    it('a new step goes after the last and gets harsher', () => {
        expect(nextStep([])).toEqual(STARTER_STEPS[0]);
        expect(nextStep([STARTER_STEPS[0]])).toEqual({ count: 5, within_days: 30, action: 'timeout', duration_s: 86400 });
        expect(nextStep([...STARTER_STEPS])).toEqual({ count: 9, within_days: 30, action: 'ban', duration_s: null });
    });
});

describe('choices and words', () => {
    it('keeps a custom template value in the picker instead of losing it', () => {
        const odd = { count: 3, within_days: 30, action: 'timeout' as const, duration_s: 5400 };
        expect(stepChoices(odd)[0].id).toBe(stepChoiceId(odd));
        expect(stepChoices(STARTER_STEPS[0]).filter(c => c.id === stepChoiceId(STARTER_STEPS[0]))).toHaveLength(1);
    });
    it('says what happens in one plain line', () => {
        expect(ladderSummary({ enabled: true, warn_expiry_days: null, steps: [...STARTER_STEPS] })).toBe('3 warnings within 30 days: time out for 1 hour. 5 warnings within 30 days: time out for 1 day. 7 warnings within 30 days: ban for good.');
        expect(ladderSummary({ enabled: false, warn_expiry_days: null, steps: [...STARTER_STEPS] })).toMatch(/only a record/);
    });
});
