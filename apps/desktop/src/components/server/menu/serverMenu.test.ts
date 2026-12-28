import { describe, it, expect, vi } from 'vitest';
import { buildServerMenuItems, SERVER_MENU_LABEL, type ServerMenuActions } from './serverMenu';
import type { ContextMenuItem } from '../../primitives/ContextMenu';

/** The server menu's rows (UX round 2026-12-02): who sees what, in what order, and what each row does. */
const labels = (items: ContextMenuItem[]) => items.map(i => ('divider' in i ? '—' : 'custom' in i ? '?' : i.label));
const row = (items: ContextMenuItem[], label: string) => items.find(i => !('divider' in i) && !('custom' in i) && i.label === label) as Extract<ContextMenuItem, { label: string }> | undefined;

const base = (over: Partial<ServerMenuActions> = {}): ServerMenuActions => ({
    onGuide: vi.fn(), onRoles: vi.fn(), onActivity: vi.fn(), onNotifications: vi.fn(), onProfile: vi.fn(), onStorage: vi.fn(),
    onBoost: vi.fn(), onLeave: vi.fn(), isOwner: false, ...over,
});

describe('buildServerMenuItems', () => {
    it('a member who can invite: the three pages, their own settings, Invite people, Leave server, and no staff rows', () => {
        const items = buildServerMenuItems(base({ onInvite: vi.fn() }));
        expect(labels(items)).toEqual([
            'Server guide', 'Roles', 'Leaderboard', '—',
            'Notifications', 'My profile here', 'Storage', '—',
            'Invite people', 'Boost server', '—',
            'Leave server',
        ]);
        expect(row(items, 'Leave server')!.danger).toBe(true);
        expect(row(items, SERVER_MENU_LABEL.moderation)).toBeUndefined();
        expect(row(items, SERVER_MENU_LABEL.settings)).toBeUndefined();
    });

    it('"Identity" is now called "My profile here"; there is no "Identity" row', () => {
        const items = buildServerMenuItems(base());
        expect(labels(items)).toContain('My profile here');
        expect(labels(items)).not.toContain('Identity');
    });

    it('anyone can boost: the row is there with nothing else allowed', () => {
        const onBoost = vi.fn();
        const items = buildServerMenuItems({ isOwner: false, onBoost });
        expect(labels(items)).toEqual(['Boost server']);
        row(items, 'Boost server')!.onSelect();
        expect(onBoost).toHaveBeenCalledTimes(1);
    });

    it('no invite right: no Invite row (never a dead row)', () => {
        expect(labels(buildServerMenuItems(base()))).not.toContain('Invite people');
    });

    it('a moderator also gets Moderation and Server settings, in their own group above Leave', () => {
        const items = buildServerMenuItems(base({ onInvite: vi.fn(), onModeration: vi.fn(), onServerSettings: vi.fn() }));
        const l = labels(items);
        expect(l.slice(-5)).toEqual(['—', 'Moderation', 'Server settings', '—', 'Leave server']);
    });

    it('Moderation runs the action it was given (the Mod inbox opener today), not a rebuilt screen', () => {
        const onModeration = vi.fn();
        row(buildServerMenuItems(base({ onModeration })), 'Moderation')!.onSelect();
        expect(onModeration).toHaveBeenCalledTimes(1);
    });

    it('a manager without moderation rights gets Server settings alone', () => {
        const l = labels(buildServerMenuItems(base({ onServerSettings: vi.fn() })));
        expect(l).toContain('Server settings');
        expect(l).not.toContain('Moderation');
    });

    it('the owner cannot leave: the row says so and is disabled, like the right-click menu', () => {
        const onLeave = vi.fn();
        const items = buildServerMenuItems(base({ isOwner: true, onLeave }));
        const r = row(items, SERVER_MENU_LABEL.ownerLeave)!;
        expect(r.disabled).toBe(true);
        r.onSelect();
        expect(onLeave).not.toHaveBeenCalled();
        expect(labels(items)).not.toContain('Leave server');
    });

    it('each row calls its own action', () => {
        const a = base({ onInvite: vi.fn(), onServerSettings: vi.fn() });
        const items = buildServerMenuItems(a);
        const pairs: Array<[string, keyof ServerMenuActions]> = [
            ['Server guide', 'onGuide'], ['Roles', 'onRoles'], ['Leaderboard', 'onActivity'], ['Notifications', 'onNotifications'],
            ['My profile here', 'onProfile'], ['Storage', 'onStorage'], ['Invite people', 'onInvite'], ['Boost server', 'onBoost'], ['Server settings', 'onServerSettings'], ['Leave server', 'onLeave'],
        ];
        for (const [label, key] of pairs) {
            row(items, label)!.onSelect();
            expect(a[key], label).toHaveBeenCalledTimes(1);
        }
    });

    it('without the member-settings callbacks those three rows and their divider are left out', () => {
        const l = labels(buildServerMenuItems(base({ onNotifications: undefined, onProfile: undefined, onStorage: undefined })));
        expect(l).toEqual(['Server guide', 'Roles', 'Leaderboard', '—', 'Boost server', '—', 'Leave server']);
    });

    it('a feature that is off or empty: its row is left out, no stray divider', () => {
        const none = buildServerMenuItems(base({ onGuide: undefined, onRoles: undefined, onActivity: undefined }));
        expect(labels(none)).toEqual(['Notifications', 'My profile here', 'Storage', '—', 'Boost server', '—', 'Leave server']);
        const some = buildServerMenuItems(base({ onRoles: undefined, onActivity: undefined }));
        expect(labels(some).slice(0, 3)).toEqual(['Server guide', '—', 'Notifications']);
    });
});
