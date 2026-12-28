import { Permissions, canManageApplications, canManageWebhooks, hasPermission } from '@cipherline/shared';

/**
 * Who may open Server Settings, and which tabs they see.
 *
 * This exists because the answer used to be written down twice — once in
 * Dashboard (to decide whether to render the gear icon) and once in
 * ServerSettingsModal (to decide which tabs to list) — and the two drifted.
 * The icon list included CREATE_INVITE, but no tab is keyed on CREATE_INVITE,
 * and CREATE_INVITE is in DEFAULT_EVERYONE_PERMISSIONS. So every ordinary
 * member of every server saw the gear, opened it to zero visible tabs, and hit
 * the modal's "fall back to the first tab" path — which handed them the
 * Overview form with the server name and description in editable inputs.
 * (The API rejects the save with 403 — `updateServer` calls
 * requireServerPermission(MANAGE_SERVER) before touching anything — so this was
 * a disclosure/UX failure rather than a privilege escalation. It still showed
 * people controls that were never theirs.)
 *
 * Deriving both answers from this one function makes that class of drift
 * impossible: the icon is shown exactly when at least one tab is visible.
 *
 * All of this is UX only. Every individual write is enforced server-side; none
 * of it is a security boundary.
 */

export type ServerSettingsTab =
    | 'overview' | 'storage' | 'roles' | 'members' | 'invites' | 'audit' | 'emojis' | 'stickers' | 'moderation' | 'safety' | 'rules'
    | 'welcome' | 'automations' | 'insights' | 'discovery' | 'miniapps' | 'apps' | 'webhooks' | 'boosts';

/**
 * Which tabs this permission set can act in.
 *
 * A tab is visible only when the holder can actually *do* something inside it,
 * so nobody lands on a panel whose every control 403s. Owner and ADMINISTRATOR
 * bypass everything.
 *
 * Note CREATE_INVITE is deliberately absent: inviting people is reachable from
 * the dedicated "Invite People" button in the channel header, and the Invites
 * tab here manages the whole server's invites (including revoking other
 * people's), which is a MANAGE_SERVER-level concern.
 */
export function serverSettingsTabVisibility(
    perms: bigint,
    isOwner: boolean,
): Record<ServerSettingsTab, boolean> {
    const has = (bit: bigint) => hasPermission(perms, bit);
    // The trump card: server owner or ADMINISTRATOR sees everything.
    const all = isOwner || has(Permissions.ADMINISTRATOR);

    return {
        overview: all || has(Permissions.MANAGE_SERVER),
        // Storage: the usage meter plus the storage-grace countdown. Same gate
        // as the API's non-member audience for GET storage-status (owner or
        // MANAGE_SERVER), so nobody lands on a meter the API won't fill.
        storage:  all || has(Permissions.MANAGE_SERVER),
        // Boosts: the server's level and what more boosts give. Never hidden from anyone with Manage Server (owner 2026-12-28).
        boosts:   all || has(Permissions.MANAGE_SERVER),
        roles:    all || has(Permissions.MANAGE_ROLES),
        members:  all
            || has(Permissions.KICK_MEMBERS)
            || has(Permissions.BAN_MEMBERS)
            || has(Permissions.MUTE_MEMBERS)
            || has(Permissions.MANAGE_NICKNAMES)
            || has(Permissions.MANAGE_ROLES),
        invites:  all || has(Permissions.MANAGE_SERVER),
        // (No Bans tab: banned members are a filter chip inside Members, moderation UX decision UX-1. BAN_MEMBERS opens Members.)
        // Moderation desk (reports, bulk ban, purge). Mirrors the API's report-reading bar
        // (ServerReportsService REPORT_MOD_BITS: KICK / BAN / MANAGE_MESSAGES); each action inside
        // is still gated by its own permission server-side.
        moderation: all
            || has(Permissions.KICK_MEMBERS)
            || has(Permissions.BAN_MEMBERS)
            || has(Permissions.MANAGE_MESSAGES),
        // Safety (Protection level, lockdown, join approvals, recovery). Settings need MANAGE_SERVER; a
        // moderator with kick / ban still gets the reduced view (lockdown + waiting list), which is
        // what the API lets them do (SafetyService: lockdown = MANAGE_SERVER | KICK | BAN, joins = MANAGE_SERVER | KICK).
        safety:   all
            || has(Permissions.MANAGE_SERVER)
            || has(Permissions.KICK_MEMBERS)
            || has(Permissions.BAN_MEMBERS),
        // Rules (automatic rules, the rules text, the accept-to-chat gate; moderation Phase 3b). Publishing a rule set needs the
        // manager right (API: rules-permissions.ts maps MANAGE_SAFETY / MANAGE_AUTOMATIONS onto MANAGE_SERVER for now).
        rules:    all || has(Permissions.MANAGE_SERVER),
        audit:    all || has(Permissions.VIEW_AUDIT_LOG),
        // Insights & activity (owner 2026-12-06: one page for "when people are active" and the leaderboard & levels). Shown to anyone
        // who can use either half; each half keeps its own gate (`insightsSections`).
        insights: all || has(Permissions.VIEW_AUDIT_LOG) || has(Permissions.MANAGE_SERVER),
        // Community (welcome, starting / sticky roles, role menus). Managers only: the API maps the automation rights onto owner /
        // ADMINISTRATOR / MANAGE_SERVER (`canManageAutomations`, docs/plans/mod-automations-api.md section 1).
        welcome:  all || has(Permissions.MANAGE_SERVER),
        // Apps (bot platform T8): add, remove and configure apps. The interim rule is the API's canManageApplications (the new bit,
        // MANAGE_SERVER or ADMINISTRATOR). The modal ALSO hides it unless bots are on for this account (appsUsable).
        apps:     all || canManageApplications(perms),
        // Apps (built-in mini apps, apps-store S1): the same Manage Apps rule as Bots; the modal also hides it unless apps are on.
        miniapps: all || canManageApplications(perms),
        // Webhooks: the API's canManageWebhooks (the Manage Webhooks bit, MANAGE_SERVER or ADMINISTRATOR). Hidden with Apps when bots are off.
        webhooks: all || canManageWebhooks(perms),
        // Automations: managers change them; moderators (kick, ban or delete others' messages, the mod inbox's bar) get a view-only page,
        // exactly the API's `canViewAutomations` (owner decision, gallery problem 14).
        automations: all
            || has(Permissions.MANAGE_SERVER)
            || has(Permissions.KICK_MEMBERS)
            || has(Permissions.BAN_MEMBERS)
            || has(Permissions.MANAGE_MESSAGES),
        // (No "My activity" tab: every member's own counts, milestones and the leaderboard are the server menu's "Leaderboard" page, not a settings page. UX round 2026-12-02.)
        // Discovery (listing the server in Discover). The owner applies; MANAGE_SERVER sees the page read-only, which is the
        // API's own rule (DiscoveryService.requireViewer: viewer = owner or MANAGE_SERVER, writer = owner only).
        discovery: all || has(Permissions.MANAGE_SERVER),
        emojis:   all || has(Permissions.MANAGE_EMOJIS),
        // Stickers share the emoji permission ("Manage emojis & stickers").
        stickers: all || has(Permissions.MANAGE_EMOJIS),
    };
}

/**
 * Whether the Server Settings entry point (gear icon, rail context-menu item)
 * should be offered at all — i.e. whether opening it would show anything.
 */
export function canOpenServerSettings(perms: bigint, isOwner: boolean): boolean {
    return Object.values(serverSettingsTabVisibility(perms, isOwner)).some(Boolean);
}

/**
 * Whether "Invite people" should be offered for a server (rail context menu,
 * channel-header button). Mirrors the API's own gate for `POST
 * /servers/:id/invites` — `requireServerPermission(CREATE_INVITE)`, which the
 * resolver satisfies for the owner and ADMINISTRATOR as well.
 *
 * Deliberately separate from canOpenServerSettings: CREATE_INVITE is in the
 * default @everyone set, so almost every member can invite, while almost none
 * can open Settings. UX only — the server enforces it on every create.
 */
export function canCreateInvite(perms: bigint, isOwner: boolean): boolean {
    return isOwner
        || hasPermission(perms, Permissions.ADMINISTRATOR)
        || hasPermission(perms, Permissions.CREATE_INVITE);
}

/**
 * The two halves of Settings → "Insights & activity" and who may use each. Mirrors the API: the activity heatmap is the read-only
 * oversight bit (ActivityHeatmapService INSIGHTS_READ_BIT = VIEW_AUDIT_LOG), the leaderboard & levels are automation settings
 * (`canManageAutomations` = MANAGE_SERVER). Owner and ADMINISTRATOR get both. UX only; the server checks every read and write.
 */
export function insightsSections(perms: bigint, isOwner: boolean): { activity: boolean; leaderboard: boolean } {
    const all = isOwner || hasPermission(perms, Permissions.ADMINISTRATOR);
    return {
        activity: all || hasPermission(perms, Permissions.VIEW_AUDIT_LOG),
        leaderboard: all || hasPermission(perms, Permissions.MANAGE_SERVER),
    };
}
