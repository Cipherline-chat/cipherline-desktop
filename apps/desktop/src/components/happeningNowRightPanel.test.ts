import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Dashboard.tsx has no render harness: pin the wiring. The server channel
// list's "Happening now" block is hidden while the right panel is expanded
// (it already lists the calls; owner 2026-12-17) and shown otherwise.
const dashboard = readFileSync(join(__dirname, 'Dashboard.tsx'), 'utf8');

describe('Happening now vs the right panel', () => {
  it('drops the top slot only when the full panel holds the member/call list', () => {
    expect(dashboard).toContain("topSlot={rightPanelShown === 'full' && !stageHoldsPanel ? null : (");
  });
});
