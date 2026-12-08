import { describe, it, expect } from 'vitest';
import { Permissions, DEFAULT_EVERYONE_PERMISSIONS } from '@cipherline/shared';
import {
    canOpenServerSettings,
    canCreateInvite,
    serverSettingsTabVisibility,
    insightsSections,
    type ServerSettingsTab,
} from './serverSettingsAccess';

const NOT_OWNER = false;

describe('canOpenServerSettings', () => {
    it('is false for a default member — the regression this file exists for', () => {
        // DEFAULT_EVERYONE_PERMISSIONS includes CREATE_INVITE, and the old
        // hand-maintained gate in Dashboard listed CREATE_INVITE. No tab is
        // keyed on it, so every ordinary member of every server saw the gear,
        // opened it to zero tabs, and fell through to the editable Overview
        // form with the server name and description in it.
        expect(canOpenServerSettings(DEFAULT_EVERYONE_PERMISSIONS, NOT_OWNER)).toBe(false);
    });

    it('is false for CREATE_INVITE alone', () => {
        // Inviting is reachable from the dedicated "Invite People" button; it
        // grants nothing inside Server Settings.
        expect(canOpenServerSettings(Permissions.CREATE_INVITE, NOT_OWNER)).toBe(false);
    });

    it('is false for MANAGE_CHANNELS alone', () => {
        // Channel/category creation, editing, and permission overrides all
        // live in the channel sidebar's own right-click menus now — the
        // Channels tab that used to be keyed on this bit is gone, and
        // nothing else in Server Settings is. MANAGE_CHANNELS still gates
        // those sidebar menus (ServerChannelList.tsx); it just grants
        // nothing HERE anymore.
        expect(canOpenServerSettings(Permissions.MANAGE_CHANNELS, NOT_OWNER)).toBe(false);
    });

    it('is false for no permissions at all', () => {
        expect(canOpenServerSettings(0n, NOT_OWNER)).toBe(false);
    });

    it('is true for the owner even with an empty permission set', () => {
        expect(canOpenServerSettings(0n, true)).toBe(true);
    });

    it('is true for ADMINISTRATOR', () => {
        expect(canOpenServerSettings(Permissions.ADMINISTRATOR, NOT_OWNER)).toBe(true);
    });

    it.each([
        ['MANAGE_SERVER',    Permissions.MANAGE_SERVER],
        ['MANAGE_ROLES',     Permissions.MANAGE_ROLES],
        ['KICK_MEMBERS',     Permissions.KICK_MEMBERS],
        ['BAN_MEMBERS',      Permissions.BAN_MEMBERS],
        ['MUTE_MEMBERS',     Permissions.MUTE_MEMBERS],
        ['MANAGE_NICKNAMES', Permissions.MANAGE_NICKNAMES],
        ['VIEW_AUDIT_LOG',   Permissions.VIEW_AUDIT_LOG],
        ['MANAGE_EMOJIS',    Permissions.MANAGE_EMOJIS],
    ])('is true for %s alone', (_label, bit) => {
        expect(canOpenServerSettings(bit, NOT_OWNER)).toBe(true);
    });
});

describe('the entry point and the tabs cannot disagree', () => {
    /**
     * The actual invariant. The original bug was not a wrong permission bit —
     * it was two lists maintained independently. Assert the property directly
     * so any future edit to either side that breaks the correspondence fails
     * here rather than in someone's server.
     */
    const EVERY_BIT = Object.values(Permissions);

    it('offers the entry point exactly when at least one tab is visible', () => {
        for (const bit of EVERY_BIT) {
            for (const isOwner of [false, true]) {
                const anyTab = Object.values(serverSettingsTabVisibility(bit, isOwner)).some(Boolean);
                expect(canOpenServerSettings(bit, isOwner)).toBe(anyTab);
            }
        }
    });

    it('never shows the entry point with nothing behind it, for any single permission', () => {
        for (const bit of EVERY_BIT) {
            if (!canOpenServerSettings(bit, NOT_OWNER)) continue;
            const visible = Object.entries(serverSettingsTabVisibility(bit, NOT_OWNER))
                .filter(([, v]) => v)
                .map(([k]) => k as ServerSettingsTab);
            expect(visible.length).toBeGreaterThan(0);
        }
    });
});

describe('serverSettingsTabVisibility', () => {
    it('has no "My activity" tab (it is the server menu\'s "Leaderboard" page), so an ordinary member has no settings entry', () => {
        expect('activity' in serverSettingsTabVisibility(0n, NOT_OWNER)).toBe(false);
        expect('activity' in serverSettingsTabVisibility(0n, true)).toBe(false);
        expect(canOpenServerSettings(DEFAULT_EVERYONE_PERMISSIONS, NOT_OWNER)).toBe(false);
    });

    it('Insights & activity opens for either half: the heatmap (VIEW_AUDIT_LOG) or the leaderboard & levels (MANAGE_SERVER)', () => {
        expect(serverSettingsTabVisibility(Permissions.VIEW_AUDIT_LOG, NOT_OWNER).insights).toBe(true);
        expect(serverSettingsTabVisibility(Permissions.MANAGE_SERVER, NOT_OWNER).insights).toBe(true);
        expect(serverSettingsTabVisibility(Permissions.ADMINISTRATOR, NOT_OWNER).insights).toBe(true);
        expect(serverSettingsTabVisibility(0n, true).insights).toBe(true);
        expect(serverSettingsTabVisibility(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS, NOT_OWNER).insights).toBe(false);
        expect(serverSettingsTabVisibility(DEFAULT_EVERYONE_PERMISSIONS, NOT_OWNER).insights).toBe(false);
        expect('leaderboard' in serverSettingsTabVisibility(0n, true)).toBe(false);
    });

    it('each half of Insights & activity keeps its own gate, exactly the API\'s', () => {
        expect(insightsSections(Permissions.VIEW_AUDIT_LOG, NOT_OWNER)).toEqual({ activity: true, leaderboard: false });
        expect(insightsSections(Permissions.MANAGE_SERVER, NOT_OWNER)).toEqual({ activity: false, leaderboard: true });
        expect(insightsSections(Permissions.ADMINISTRATOR, NOT_OWNER)).toEqual({ activity: true, leaderboard: true });
        expect(insightsSections(0n, true)).toEqual({ activity: true, leaderboard: true });
        expect(insightsSections(DEFAULT_EVERYONE_PERMISSIONS, NOT_OWNER)).toEqual({ activity: false, leaderboard: false });
    });

    it('gives the owner every tab', () => {
        const tabs = serverSettingsTabVisibility(0n, true);
        expect(Object.values(tabs).every(Boolean)).toBe(true);
    });

    it('scopes a single permission to just its own tab', () => {
        // BAN_MEMBERS reaches Members (banning is a member action; the banned list is a Members filter chip,
        // there is no Bans tab) but must not unlock Overview, i.e. the server name/description.
        const tabs = serverSettingsTabVisibility(Permissions.BAN_MEMBERS, NOT_OWNER);
        expect('bans' in tabs).toBe(false);
        expect(tabs.welcome).toBe(false);
        expect(tabs.automations).toBe(true); // view-only: a moderator can look at automations, not change them
        expect(tabs.members).toBe(true);
        expect(tabs.overview).toBe(false);
        expect(tabs.roles).toBe(false);
        expect(tabs.audit).toBe(false);
    });

    it('scopes MANAGE_EMOJIS to just its own tab', () => {
        const tabs = serverSettingsTabVisibility(Permissions.MANAGE_EMOJIS, NOT_OWNER);
        expect(tabs.emojis).toBe(true);
        expect(tabs.overview).toBe(false);
        expect(tabs.roles).toBe(false);
        expect(tabs.members).toBe(false);
        expect(tabs.audit).toBe(false);
    });

    it('keeps Overview behind MANAGE_SERVER specifically', () => {
        // Overview is the server name / description / icon / banner form.
        for (const bit of [
            Permissions.MANAGE_ROLES,
            Permissions.MANAGE_CHANNELS,
            Permissions.KICK_MEMBERS,
            Permissions.BAN_MEMBERS,
            Permissions.MUTE_MEMBERS,
            Permissions.MANAGE_NICKNAMES,
            Permissions.VIEW_AUDIT_LOG,
            Permissions.CREATE_INVITE,
        ]) {
            expect(serverSettingsTabVisibility(bit, NOT_OWNER).overview).toBe(false);
        }
        expect(serverSettingsTabVisibility(Permissions.MANAGE_SERVER, NOT_OWNER).overview).toBe(true);
    });

    it('Storage (meter + grace countdown) is owner/ADMINISTRATOR/MANAGE_SERVER, like the API audience for storage-status', () => {
        expect(serverSettingsTabVisibility(0n, true).storage).toBe(true);
        expect(serverSettingsTabVisibility(Permissions.ADMINISTRATOR, NOT_OWNER).storage).toBe(true);
        expect(serverSettingsTabVisibility(Permissions.MANAGE_SERVER, NOT_OWNER).storage).toBe(true);
        for (const bit of [Permissions.MANAGE_EMOJIS, Permissions.MANAGE_ROLES, Permissions.BAN_MEMBERS, Permissions.CREATE_INVITE]) {
            expect(serverSettingsTabVisibility(bit, NOT_OWNER).storage).toBe(false);
        }
    });
});

describe('canCreateInvite', () => {
    it('is true for a default member (CREATE_INVITE is in @everyone)', () => {
        expect(canCreateInvite(DEFAULT_EVERYONE_PERMISSIONS, false)).toBe(true);
    });
    it('is true for CREATE_INVITE alone, ADMINISTRATOR alone, and the owner', () => {
        expect(canCreateInvite(Permissions.CREATE_INVITE, false)).toBe(true);
        expect(canCreateInvite(Permissions.ADMINISTRATOR, false)).toBe(true);
        expect(canCreateInvite(0n, true)).toBe(true);
    });
    it('is false with no permissions loaded yet, or with the bit stripped', () => {
        expect(canCreateInvite(0n, false)).toBe(false);
        expect(canCreateInvite(DEFAULT_EVERYONE_PERMISSIONS & ~Permissions.CREATE_INVITE, false)).toBe(false);
        expect(canCreateInvite(Permissions.MANAGE_SERVER, false)).toBe(false);
    });
});

describe('the Rules tab (moderation Phase 3b)', () => {
    it('needs the manager right (the API maps MANAGE_SAFETY / MANAGE_AUTOMATIONS onto it): a kick/ban moderator does not see it', () => {
        expect(serverSettingsTabVisibility(Permissions.MANAGE_SERVER, NOT_OWNER).rules).toBe(true);
        expect(serverSettingsTabVisibility(Permissions.ADMINISTRATOR, NOT_OWNER).rules).toBe(true);
        expect(serverSettingsTabVisibility(0n, true).rules).toBe(true);
        expect(serverSettingsTabVisibility(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.MANAGE_MESSAGES, NOT_OWNER).rules).toBe(false);
        expect(serverSettingsTabVisibility(DEFAULT_EVERYONE_PERMISSIONS, NOT_OWNER).rules).toBe(false);
    });
});

describe('Community tabs (welcome, automations)', () => {
    it('Welcome is manager-only: MANAGE_SERVER or owner/admin', () => {
        expect(serverSettingsTabVisibility(Permissions.MANAGE_SERVER, NOT_OWNER).welcome).toBe(true);
        expect(serverSettingsTabVisibility(Permissions.KICK_MEMBERS, NOT_OWNER).welcome).toBe(false);
        expect(serverSettingsTabVisibility(Permissions.ADMINISTRATOR, NOT_OWNER).welcome).toBe(true);
    });
    it('Automations opens for managers AND moderators (view-only for moderators), never for other members', () => {
        expect(serverSettingsTabVisibility(Permissions.MANAGE_SERVER, NOT_OWNER).automations).toBe(true);
        for (const bit of [Permissions.KICK_MEMBERS, Permissions.BAN_MEMBERS, Permissions.MANAGE_MESSAGES]) {
            expect(serverSettingsTabVisibility(bit, NOT_OWNER).automations).toBe(true);
        }
        for (const bit of [Permissions.MUTE_MEMBERS, Permissions.VIEW_AUDIT_LOG, Permissions.MANAGE_ROLES, Permissions.MANAGE_NICKNAMES, DEFAULT_EVERYONE_PERMISSIONS]) {
            expect(serverSettingsTabVisibility(bit, NOT_OWNER).automations).toBe(false);
        }
    });
});
