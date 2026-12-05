// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SimulatePanel } from './SimulatePanel';
import { formatRunTime } from '../automationsModel';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = 'Role conditions are evaluated when the event happens, so they are not part of this estimate.';
let host: HTMLElement; let root: Root;
const show = async (props: Record<string, unknown>) => {
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root.render(React.createElement(SimulatePanel, props as never)); });
    return host.textContent ?? '';
};
afterEach(() => { act(() => root.unmount()); host.remove(); });

const result = { joins_last_7_days: 4, would_match: 4, note: NOTE, next_runs: ['2026-12-01T15:00:00Z'], tz: 'America/Chicago' };

describe('Simulate panel', () => {
    it('drops the role-conditions line when the automation has no role conditions', async () => {
        const text = await show({ state: { phase: 'done', result }, hasRoleConditions: false });
        expect(text).not.toContain('Role conditions are evaluated');
        expect(text).toContain('In the last 7 days 4 people joined');
    });
    it('keeps it when there are role conditions (and by default, for an older caller)', async () => {
        expect(await show({ state: { phase: 'done', result }, hasRoleConditions: true })).toContain('Role conditions are evaluated');
    });
    it('shows run times on the viewer clock with the zone named, not the schedule zone', async () => {
        const text = await show({ state: { phase: 'done', result }, hasRoleConditions: false });
        expect(text).toContain(formatRunTime('2026-12-01T15:00:00Z'));
        expect(text).toMatch(/\([A-Za-z_]+(\/[A-Za-z_]+)*\)/);
    });
});
