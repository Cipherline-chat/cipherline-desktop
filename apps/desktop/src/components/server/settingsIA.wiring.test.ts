import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { SETTINGS_HELP } from './settingsHelp';
import { serverSettingsTabVisibility } from '../../utils/serverSettingsAccess';
import { readEn } from '../../test-support/enSource';

const read = (p: string) => readEn(join(__dirname, p));
const modal = read('./ServerSettingsModal.tsx');
const dash = read('../Dashboard.tsx');

describe('Server Settings information architecture (moderation UX build 2, decisions UX-1 and UX-3)', () => {
    it('groups the sidebar as Server / People / Customise / Safety & moderation / Community, with no Bans tab', () => {
        const block = modal.slice(modal.indexOf('const TAB_SECTIONS'), modal.indexOf('const TABS:'));
        expect(block).toContain("name: 'Safety & moderation'");
        expect(block).toContain("ids: ['safety', 'rules', 'moderation', 'audit']");
        expect(block).toContain("name: 'Community'");
        expect(block).toContain("ids: ['welcome', 'automations', 'insights', 'discovery']");
        expect(block).not.toContain("'bans'");
        expect(modal).not.toContain("activeTab === 'bans'");
    });

    it('banned members are a Members filter chip that reuses the ban list, plus Ban by ID', () => {
        // The Members page is its own file (components/server/members, 2026-12-04); Settings hands it the ban list.
        const members = readEn(join(__dirname, 'members', 'ServerMembersPage.tsx'));
        expect(members).toContain("label: 'Banned'");
        expect(members).toContain('{renderBans()}');
        expect(modal).toContain('renderBans={() => <BansTab server={server} token={token} />}');
        expect(members).toContain('<BanByIdDialog');
        expect(members).toContain('Waiting to join');
    });

    it('has Find a setting, a nav badge for needs-attention and the header Mod inbox button', () => {
        expect(modal).toContain('aria-label="Find a setting"');
        expect(modal).toContain('searchSettings(query, tabVisibility, 8, { canOpenInbox: !!onOpenModInbox })');
        expect(modal).toContain('data-testid="settings-mod-inbox"');
        expect(modal).toContain('navbadge-');
    });

    it('mounts the real Safety, Moderation (case deep link), Welcome and Automations pages', () => {
        expect(modal).toMatch(/<ServerSafetyTab[^>]*onGoToTab=/);
        expect(modal).toMatch(/<ServerSafetyTab[^>]*onOpenModInbox=/);
        expect(modal).toContain('initialCaseNumber=');
        expect(modal).toContain('<WelcomeRolesTab');
        expect(modal).toContain('<AutomationsTab');
    });

    it('every page except Safety (own header) and Audit (own header) has a help article', () => {
        const tabs = Object.keys(serverSettingsTabVisibility(0n, true)) as Array<keyof ReturnType<typeof serverSettingsTabVisibility>>;
        for (const t of tabs) {
            if (t === 'safety' || t === 'audit') continue;
            expect(SETTINGS_HELP[t], `help for ${t}`).toBeDefined();
            expect(SETTINGS_HELP[t]!.lines.length).toBeGreaterThan(0);
        }
    });

    it('Dashboard opens the inbox from Settings and makes Ctrl/Cmd+Shift+L global', () => {
        expect(dash).toContain('onOpenModInbox={canUseModInbox && inboxServerId === srv.server_id');
        expect(dash).toContain('useLockdownShortcut(');
        // Lockdown mode (2026-12-01): the shortcut goes through the ONE lockdown host: End lockdown while locked, else the lockdown sheet.
        expect(dash).toContain('if (isLockdownActive(inboxServerId)) openLiftLockdownDialog(inboxServerId);');
        expect(dash).toContain('else openLockdownDialog(inboxServerId);');
        expect(dash).not.toContain('<StartLockdownDialog open');
    });
});
