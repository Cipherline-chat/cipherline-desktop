import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { __resetSessionAlerts, getSessionAlerts, recordSessionAlert, syncPersistedAlerts } from './modInboxSessionStore';
import { alertFromRow, safetyItem, sessionAlertFrom, type Names, type PersistedAlertRow } from './modInboxModel';

const SRV = '00000000-0000-4000-8000-0000000000c1';
const AUTO = '00000000-0000-4000-8000-0000000000a1';
const REP = '00000000-0000-4000-8000-0000000000b1';
const ROW: PersistedAlertRow = {
    id: '00000000-0000-4000-8000-00000000d001', kind: 'automation_alert', user_id: null, channel_id: null,
    detail: { code: 'nudge', automation_id: AUTO, report_id: REP }, created_at: new Date(1_700_000_000_000).toISOString(),
};
const base: Names = { channel: () => null, member: () => null };

describe('automation alerts in the Mod inbox', () => {
    beforeEach(() => __resetSessionAlerts());
    afterEach(() => __resetSessionAlerts());

    it('a stored row carries the automation and the report it came from', () => {
        const a = alertFromRow(SRV, ROW)!;
        expect(a.automationId).toBe(AUTO);
        expect(a.reportId).toBe(REP);
    });

    it('the row names the automation when this device knows it', () => {
        const a = alertFromRow(SRV, ROW)!;
        const it = safetyItem(a, { ...base, automation: (id) => (id === AUTO ? 'Report helper' : null) });
        expect(it.title).toBe('"Report helper" needs a look');
        expect(it.sub).toContain('from a report');
    });

    it('says "report" once when the alert code is itself "report"', () => {
        const row = { ...ROW, detail: { ...ROW.detail, code: 'report' } };
        expect(safetyItem(alertFromRow(SRV, row)!, base).sub).toBe('Tell mods · from a report');
        const other = { ...ROW, detail: { ...ROW.detail, code: 'spam_wave' } };
        expect(safetyItem(alertFromRow(SRV, other)!, base).sub).toBe('Tell mods · from a report · spam wave');
    });

    it('a moderator who cannot load the list sees "An automation"', () => {
        expect(safetyItem(alertFromRow(SRV, ROW)!, base).title).toBe('An automation needs a look');
        expect(safetyItem(alertFromRow(SRV, ROW)!, { ...base, automation: () => null }).title).toBe('An automation needs a look');
    });

    it('an alert not started by a report has no report link', () => {
        const a = alertFromRow(SRV, { ...ROW, detail: { code: 'x', automation_id: AUTO } })!;
        expect(a.reportId).toBeNull();
        expect(safetyItem(a, base).sub).not.toContain('from a report');
    });

    it('the live poke (id only) is filled in by the stored row, without a second entry', () => {
        recordSessionAlert(sessionAlertFrom({ server_id: SRV, kind: 'automation_alert', item_id: ROW.id, code: 'nudge' }, 5)!);
        expect(getSessionAlerts(SRV)[0].automationId).toBeNull();
        syncPersistedAlerts(SRV, [alertFromRow(SRV, ROW)!]);
        const got = getSessionAlerts(SRV);
        expect(got).toHaveLength(1);
        expect(got[0].automationId).toBe(AUTO);
        expect(got[0].reportId).toBe(REP);
    });
});
