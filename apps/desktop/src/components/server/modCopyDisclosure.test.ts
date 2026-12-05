// @vitest-environment jsdom
/**
 * The disclosure half of the moderator copy of removed messages (D4: no silent logging): the chip members see in a covered channel, the note on
 * the Rules screen, and the pure settings model behind the owner's page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NOT_COVERED, MOD_COPY_CHIP_TEXT } from '../../utils/modLogCopy';
import { DEFAULT_MOD_COPY, buildModCopyPut, modCopyPutRequest, coverageSummary, namedSummary, readModCopy } from './audit/modCopySettings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a) } }));

const { ModCopyChip } = await import('./ModCopyChip');
const { ModCopyRulesNote } = await import('./rules/ModCopyRulesNote');

let root: Root; let host: HTMLDivElement;
beforeEach(() => { get.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };

describe('ModCopyChip (what members of a covered channel see)', () => {
    it('shows the exact words, and a way to read what is kept and for how long', async () => {
        act(() => root.render(React.createElement(ModCopyChip, { status: { covered: true, retention_days: 30, copy_to_channel_id: null } })));
        const chip = host.querySelector('[data-testid="mod-copy-chip"] button') as HTMLButtonElement;
        expect(chip).toBeTruthy();
        expect(chip.getAttribute('aria-label')).toBe(MOD_COPY_CHIP_TEXT);
        expect(chip.getAttribute('aria-label')).toBe('Moderators keep a copy of messages they remove');
        await act(async () => { chip.click(); });
        expect(document.body.textContent).toMatch(/for 30 days, then it is deleted/);
        expect(document.body.textContent).toMatch(/Messages you delete yourself and edits you make are never copied/);
    });
    it('a plain member (no mod-log id) still sees it: the chip is for everyone who can see the channel', () => {
        act(() => root.render(React.createElement(ModCopyChip, { status: { covered: true, retention_days: 7, copy_to_channel_id: null } })));
        expect(host.querySelector('[data-testid="mod-copy-chip"]')).toBeTruthy();
    });
    it('renders NOTHING when the channel is not covered (off by default), so the chip never claims a copy that is not kept', () => {
        act(() => root.render(React.createElement(ModCopyChip, { status: NOT_COVERED })));
        expect(host.querySelector('[data-testid="mod-copy-chip"]')).toBeNull();
        expect(host.textContent).toBe('');
    });
});

describe('ModCopyRulesNote (the Rules screen says so too)', () => {
    const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
    it('appears when the owner switched it on, with the retention', async () => {
        get.mockResolvedValue({ data: { mod_log_copy: { enabled: true, retention_days: 90, include_public: true, channel_ids: [] } } });
        await act(async () => { root.render(React.createElement(ModCopyRulesNote, { serverId: SID, token: 't' })); });
        await settle();
        const note = host.querySelector('[data-testid="rules-mod-copy-note"]')!;
        expect(note.textContent).toContain('Moderators keep a copy of messages they remove.');
        expect(note.textContent).toMatch(/90 days/);
        expect(note.textContent).toMatch(/Removed messages/);
    });
    it('stays silent when it is off, when it cannot be read, and when there is no token', async () => {
        get.mockResolvedValue({ data: { mod_log_copy: { enabled: false, retention_days: 30 } } });
        await act(async () => { root.render(React.createElement(ModCopyRulesNote, { serverId: SID, token: 't' })); });
        await settle();
        expect(host.textContent).toBe('');
        get.mockRejectedValue(new Error('403'));
        await act(async () => { root.render(React.createElement(ModCopyRulesNote, { serverId: SID + '1', token: 't' })); });
        await settle();
        expect(host.textContent).toBe('');
        get.mockClear();
        await act(async () => { root.render(React.createElement(ModCopyRulesNote, { serverId: SID, token: null })); });
        expect(get).not.toHaveBeenCalled();
    });
});

describe('settings model', () => {
    it('defaults: OFF, 30 days, public channels, nothing named', () => {
        expect(DEFAULT_MOD_COPY).toEqual({ enabled: false, retention_days: 30, include_public: true, channel_ids: [] });
        expect(readModCopy(undefined)).toEqual(DEFAULT_MOD_COPY);
        expect(readModCopy({ enabled: 'yes', retention_days: 14, channel_ids: [1, 'a'] })).toEqual({ enabled: false, retention_days: 30, include_public: true, channel_ids: ['a'] });
    });
    it('the PUT body is exactly the four keys, de-duplicated, and a patch changes only its own field', () => {
        const cur = readModCopy({ enabled: true, retention_days: 7, include_public: true, channel_ids: ['a'] });
        expect(buildModCopyPut(cur, { retention_days: 90 })).toEqual({ enabled: true, retention_days: 90, include_public: true, channel_ids: ['a'] });
        expect(buildModCopyPut(cur, { channel_ids: ['a', 'a', 'b'] }).channel_ids).toEqual(['a', 'b']);
        expect(Object.keys(buildModCopyPut(cur, {})).sort()).toEqual(['channel_ids', 'enabled', 'include_public', 'retention_days']);
    });
    it('the request wraps the document under `value`, which is what the API DTO requires (a flat body is a 400 "value must be an object")', () => {
        const cur = readModCopy({ enabled: false });
        const req = modCopyPutRequest(cur, { enabled: true });
        expect(Object.keys(req)).toEqual(['value']);
        expect(req.value).toEqual({ enabled: true, retention_days: 30, include_public: true, channel_ids: [] });
    });
    it('words what is covered, and never says a private channel is covered unless named', () => {
        const n = (id: string) => `#${id}`;
        expect(coverageSummary({ ...DEFAULT_MOD_COPY, enabled: true }, n)).toBe('Covers every public channel. Never direct messages.');
        expect(coverageSummary({ ...DEFAULT_MOD_COPY, enabled: true, include_public: false, channel_ids: ['staff'] }, n)).toBe('Covers #staff. Never direct messages.');
        expect(coverageSummary({ ...DEFAULT_MOD_COPY, enabled: true, include_public: false }, n)).toMatch(/Covers no channel yet/);
        expect(namedSummary([], n)).toBe('None');
        expect(namedSummary(['a', 'b', 'c'], n)).toBe('#a and 2 more');
    });
});
