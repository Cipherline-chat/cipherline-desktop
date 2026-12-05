import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { post } = vi.hoisted(() => ({ post: vi.fn(async () => ({ data: { ok: true } })) }));
vi.mock('axios', () => ({ default: { post, get: vi.fn() } }));
import { __resetSessionAlerts, getSessionAlerts, recordSessionAlert, syncPersistedAlerts } from './modInboxSessionStore';
import { dismissPersistedAlert } from './persistedAlerts';
import { actionsFor, alertFromRow, safetyItem, sessionAlertFrom, type InboxItem, type PersistedAlertRow } from './modInboxModel';

const SRV = '00000000-0000-4000-8000-0000000000c1';
const ROW = (n: number, over: Partial<PersistedAlertRow> = {}): PersistedAlertRow => ({
    id: `00000000-0000-4000-8000-00000000d${String(n).padStart(3, '0')}`, kind: 'flood', user_id: null, channel_id: null,
    detail: { count: 6, test: true }, created_at: new Date(1_700_000_000_000 + n * 1000).toISOString(), ...over,
});
const names = { member: () => 'Wren', channel: () => 'general' };

describe('persisted safety alerts', () => {
    beforeEach(() => __resetSessionAlerts());
    afterEach(() => __resetSessionAlerts());

    it('a stored row and the live poke carrying its item_id are the SAME alert (no double entry after a reload)', () => {
        const row = ROW(1);
        const live = sessionAlertFrom({ server_id: SRV, kind: 'flood', item_id: row.id, test: true, count: 6 }, 5)!;
        const stored = alertFromRow(SRV, row)!;
        expect(stored.id).toBe(live.id);
        expect(stored.rowId).toBe(row.id);
        recordSessionAlert(live);
        syncPersistedAlerts(SRV, [stored]);
        expect(getSessionAlerts(SRV)).toHaveLength(1);
    });

    it('an alert that arrived while the app was closed shows up, newest first', () => {
        syncPersistedAlerts(SRV, [alertFromRow(SRV, ROW(1))!, alertFromRow(SRV, ROW(2, { kind: 'raid_detected', detail: { joins_last_minute: 30 } }))!]);
        const got = getSessionAlerts(SRV);
        expect(got.map(a => a.kind)).toEqual(['raid_detected', 'flood']);
        expect(got[0].joins).toBe(30);
    });

    it('one marked done by another moderator drops away; a live-only alert (no stored row) is kept', () => {
        const kept = sessionAlertFrom({ server_id: SRV, kind: 'automation_alert', user_id: SRV }, 10)!;
        recordSessionAlert(kept);
        syncPersistedAlerts(SRV, [alertFromRow(SRV, ROW(1))!, alertFromRow(SRV, ROW(2))!]);
        expect(getSessionAlerts(SRV)).toHaveLength(3);
        syncPersistedAlerts(SRV, [alertFromRow(SRV, ROW(2))!]);
        const left = getSessionAlerts(SRV);
        expect(left).toHaveLength(2);
        expect(left.some(a => a.rowId === ROW(1).id)).toBe(false);
        expect(left.some(a => a.id === kept.id)).toBe(true);
    });

    it('free-text in a stored detail never becomes a field (only the known keys are read)', () => {
        const a = alertFromRow(SRV, ROW(3, { detail: { count: 4, note: 'hello there', test: false } }))!;
        expect(a).not.toHaveProperty('note');
        expect(a.count).toBe(4);
    });

    it('flood, reaction spam and lockdown get plain titles; Test only says nothing was done', () => {
        const flood = safetyItem(alertFromRow(SRV, ROW(4, { user_id: SRV }))!, names);
        expect(flood.title).toBe('Wren sent messages too fast');
        expect(flood.sub).toContain('Test only, nothing was done');
        expect(safetyItem(alertFromRow(SRV, ROW(5, { kind: 'reaction_spam', detail: { count: 12, applied: true, test: false } }))!, names).sub).toContain('Timed out');
        expect(safetyItem(alertFromRow(SRV, ROW(6, { kind: 'lockdown_started', detail: { auto: true } }))!, names).title).toBe('Raid protection started a lockdown');
    });

    it('"An automation needs a look" is stored: it survives a refresh, is not doubled by its poke, and Done dismisses the stored row', async () => {
        const row = ROW(7, { kind: 'automation_alert', user_id: SRV, detail: { code: 'spam_wave', automation_id: SRV } });
        // The poke the API sends now carries the stored row's id (it used to carry the automation's id, which is no row).
        const live = sessionAlertFrom({ server_id: SRV, kind: 'automation_alert', item_id: row.id, code: 'spam_wave', target_user_id: SRV }, 5)!;
        recordSessionAlert(live);
        __resetSessionAlerts(); // a refresh: the live list is gone
        syncPersistedAlerts(SRV, [alertFromRow(SRV, row)!]);
        const got = getSessionAlerts(SRV);
        expect(got).toHaveLength(1);
        expect(got[0]).toMatchObject({ kind: 'automation_alert', rowId: row.id, userId: SRV, code: 'spam_wave' });
        expect(safetyItem(got[0], names).sub).toContain('spam wave');
        recordSessionAlert(live); // the poke arriving after the stored read is the SAME alert
        expect(getSessionAlerts(SRV)).toHaveLength(1);
        post.mockClear();
        await dismissPersistedAlert(SRV, 'tok', getSessionAlerts(SRV)[0]);
        expect(String((post.mock.calls[0] as unknown[])[0])).toMatch(new RegExp(`/servers/${SRV}/safety-alerts/${row.id}/dismiss$`));
        expect(getSessionAlerts(SRV)).toHaveLength(0);
    });

    it('a filter alert can now be dismissed (it was report-only before)', () => {
        const item = { kind: 'automod', done: false, messageId: null, channelId: null, memberId: null } as unknown as InboxItem;
        expect(actionsFor(item, { perms: 0n, isOwner: true } as never)).toContain('dismiss');
    });
});
