import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Permissions } from '@cipherline/shared';
import { buildModerationMenuItems, canModerateTarget, moderationCaps } from './moderationMenu';

const labels = (items: ReturnType<typeof buildModerationMenuItems>) =>
    items.flatMap(i => ('label' in i && typeof i.label === 'string' ? [i.label] : []));
const base = (perms: bigint, over: Partial<Parameters<typeof buildModerationMenuItems>[0]> = {}) => ({
    perms, viewerUserId: 'me', ownerUserId: 'owner',
    target: { userId: 'them', displayName: 'Ana', avatarUrl: null },
    openAction: vi.fn(),
    ...over,
});

describe('shared moderation menu builder', () => {
    it('offers nothing without a moderation permission', () => {
        expect(buildModerationMenuItems(base(0n))).toEqual([]);
        expect(buildModerationMenuItems(base(Permissions.MANAGE_CHANNELS))).toEqual([]);
    });
    it('gates each row on its own permission', () => {
        expect(labels(buildModerationMenuItems(base(Permissions.KICK_MEMBERS)))).toEqual(['Kick Ana…']);
        expect(labels(buildModerationMenuItems(base(Permissions.BAN_MEMBERS)))).toEqual(['Ban Ana…']);
        expect(labels(buildModerationMenuItems(base(Permissions.MUTE_MEMBERS)))).toEqual(['Warn…', 'Time out…']);
    });
    it('ADMINISTRATOR gets everything, plus Mod history when given', () => {
        const items = buildModerationMenuItems(base(Permissions.ADMINISTRATOR, { onOpenModHistory: vi.fn() }));
        expect(labels(items)).toEqual(['Warn…', 'Time out…', 'Kick Ana…', 'Ban Ana…', 'Mod history']);
    });
    it('never moderates yourself, the owner, or when signed out', () => {
        const p = Permissions.ADMINISTRATOR;
        expect(buildModerationMenuItems(base(p, { target: { userId: 'me', displayName: 'Me' } }))).toEqual([]);
        expect(buildModerationMenuItems(base(p, { target: { userId: 'owner', displayName: 'O' } }))).toEqual([]);
        expect(buildModerationMenuItems(base(p, { viewerUserId: null }))).toEqual([]);
        expect(canModerateTarget(p, 'me', 'owner', 'them')).toBe(true);
    });
    it('rows open the shared dialog with the right action and target', () => {
        const openAction = vi.fn();
        const items = buildModerationMenuItems(base(Permissions.ADMINISTRATOR, { openAction }));
        for (const i of items) if ('onSelect' in i && typeof i.label === 'string' && i.label !== 'Mod history') i.onSelect();
        expect(openAction.mock.calls.map(c => c[0])).toEqual(['warn', 'timeout', 'kick', 'ban']);
        expect(openAction.mock.calls[0][1]).toMatchObject({ userId: 'them', displayName: 'Ana' });
    });
    it('caps mirror the bits', () => {
        expect(moderationCaps(Permissions.KICK_MEMBERS)).toEqual({ canKick: true, canBan: false, canTimeout: false });
    });
});

describe('every user menu uses the one builder', () => {
    const read = (p: string) => readFileSync(resolve(__dirname, '../../../', p), 'utf8');
    it('member list builds from it', () => expect(read('components/server/ServerContextPanel.tsx')).toContain('buildModerationMenuItems('));
    it('chat message-author menu and profile three-dots menu use the Dashboard host', () => {
        expect(read('components/ChatPane.tsx')).toMatch(/moderationMenu\.items\(activeChannel\.server_id, nameTargetId/);
        expect(read('components/ProfileModal.tsx')).toMatch(/moderationMenu\.items\(serverId, userId/);
    });
    it('Dashboard provides the context and renders the dialog host', () => {
        const d = read('components/Dashboard.tsx');
        expect(d).toContain('ModerationMenuContext.Provider value={moderationMenu.api}');
        expect(d).toContain('{moderationMenu.node}');
    });
});
