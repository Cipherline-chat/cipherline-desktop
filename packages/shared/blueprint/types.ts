// `cipherline.blueprint/v1`: the ONE versioned server-config document for export / import, templates and the MCP
// (docs/plans/mcp-and-templates.md section 4, branch claude/mod-phase5-design). This file holds the TYPES only. The validator, diff engine,
// migrations, JSON Schema and templates are the Phase 5a build; the API's `GET servers/:sid/blueprint` already emits this exact shape.
//
// Additive only; readers fail closed on a field or feature tag they do not know (plan 4.6). Every top-level section is optional: an absent
// section means "don't touch". A blueprint is never signed (it is an authoring format; signed artifacts are made by the applying device).
// It never contains members, messages, keys, invites, bans/cases, audit or run logs, activity counts, trusted admins, snapshots, icons or
// secrets (plan 4.4).

import type { PermissionKey } from '../permissions';
import type { AutomationDoc } from '../automations';
import type { AutomationDocV2 } from '../automations-v2';
import type { RoleMenu, OnboardingConfig } from '../server-automation-config';
import type { InfoCard } from '../info-card';

export const BLUEPRINT_SCHEMA = 'cipherline.blueprint/v1' as const;

/** A portable reference: "r:mods", "c:general", "k:start-here". "r:everyone" is @everyone. */
export type Ref = string;
export type PermName = PermissionKey;

export interface OverrideBp { subject: Ref; allow: PermName[]; deny: PermName[] }

export interface RoleBp {
    ref: Ref; name: string; color: string | null; hoisted: boolean; mentionable: boolean; permissions: PermName[]; position: number; icon_emoji?: string | null;
    /** Second colour of a gradient name. Used when the role is CREATED (edit_role changes an existing one). */
    secondary_color?: string | null;
    /** Described form only. */
    id?: string;
}
export interface CategoryBp {
    ref: Ref; name: string; kind: 'text' | 'huddle'; position: number; overrides: OverrideBp[]; parent?: Ref | null; id?: string;
    /** Used when the category is CREATED (an existing one is restyled with edit_category). `header_style` draws a top-level category as a labelled divider. */
    icon_name?: string | null; header_style?: string | null; header_color?: string | null;
}
/**
 * A decorative divider inside the channel list (`channel_dividers`). `category` = the category or sub-category it sits in (null = the top level).
 * `before` places it above that channel / category of the same container; without it the divider goes at the end of the container.
 */
export interface DividerBp {
    ref: Ref; category: Ref | null; style: string; label?: string | null; color?: string | null;
    /** Only at the top level: the text list (default) or the Calls panel. Inside a category it follows the category. */
    list?: 'text' | 'calls'; before?: Ref | null; id?: string;
    /** Described form only: where it sits now. */
    position?: number;
}
export interface ChannelBp {
    ref: Ref; name: string; kind: string; category: Ref | null; position: number; topic?: string | null; icon_name?: string | null;
    slowmode_seconds?: number; age_restricted?: boolean; member_limit?: number | null; overrides: OverrideBp[]; id?: string;
}

/** An automation in blueprint form: the validated server-run document (v1, or v2 with several triggers / If steps) with ids replaced by refs. */
export interface AutomationBp { ref: Ref; doc: AutomationDoc | AutomationDocV2 | Record<string, unknown>; id?: string }
export interface RoleMenuBp { ref: Ref; menu: RoleMenu | Record<string, unknown>; id?: string }

/** A card the applying device posts (an E2EE `{type:'card'}` message; the server never holds card text) and optionally pins to the channel. Feature tag `info_cards@1`. */
export interface InfoCardBp { ref: Ref; channel: Ref; pin?: 'top' | 'bottom'; card: InfoCard; fallback_text?: string }

/**
 * A device-run list DECLARATION. A blueprint NEVER carries list entries (plan 4.4: word lists are E2EE, and a template is public text):
 * `preset` = a list the app ships (scam domains, slurs), `client_part` = a custom list stored encrypted in the policy channel, optionally
 * seeded at apply time from a starter the app bundles (`starter`, e.g. 'crisis-words'), which the human can edit afterwards.
 */
export interface RuleListBp { id: string; name?: string; kind: 'keywords' | 'domains' | 'regex'; source: 'preset' | 'client_part'; starter?: string }

export interface BlueprintV1 {
    schema: typeof BLUEPRINT_SCHEMA;
    meta: {
        title: string;
        description?: string;
        template?: { id: string; version: string };
        /** Never a server id. */
        exported_from?: { app_version: string; at: string };
        /** Feature tags used, e.g. ['structure@1', 'safety@1', 'automations@1'] (plan 4.6). */
        features: string[];
    };
    server?: { name: string; description?: string | null; default_notification_level?: 'all' | 'mentions'; system_channel?: Ref | null };
    structure?: { everyone_permissions?: PermName[]; roles: RoleBp[]; categories: CategoryBp[]; channels: ChannelBp[]; dividers?: DividerBp[]; layout?: unknown };
    safety?: {
        level: 'off' | 'relaxed' | 'balanced' | 'strict';
        overrides?: Record<string, unknown>;
        server_kind?: 'friends' | 'community' | 'public';
        rules?: Array<{ title: string; detail?: string }>;
        rules_gate?: boolean;
    };
    /** The Phase 2.5 `mod` document with refs instead of ids. */
    moderation?: Record<string, unknown>;
    /** Device-run rules; SIGNED at apply by the applying device. The API export carries metadata only (list declarations, never contents). */
    rules?: { rules: unknown[]; lists: Array<RuleListBp | Record<string, unknown>> };
    automations?: AutomationBp[];
    role_menus?: RoleMenuBp[];
    welcome?: {
        channel?: Ref; card_text?: string; notice?: boolean; starting_roles?: Ref[]; after?: 'join' | 'gates' | 'rules';
        onboarding?: OnboardingConfig | Record<string, unknown>;
        /** Server-run companions of welcome (additive, plan 12.4). */
        template_id?: string | null; variant_template_ids?: string[];
    };
    logs?: { mod_log_channel?: Ref | null; categories?: Record<string, boolean>; include_automated?: boolean; mod_log_copy?: { enabled: boolean; retention_days: 7 | 30 | 90 } };
    /** Cards posted by the applying device after the structure exists (feature tag `info_cards@1`). */
    info_cards?: InfoCardBp[];
    /** Sticky roles / activity counting (server-run settings, additive). */
    sticky_roles?: { enabled: boolean; window_days: number; blocked_roles?: Ref[]; restore_after_kick: boolean };
    activity?: { enabled: boolean; leaderboard: boolean; excluded_channels?: Ref[]; tz: string };
}

/** The server half of an export: the "described form" (each object carries both `ref` and `id`), redacted per plan 4.4. */
export type DescribedBlueprint = BlueprintV1;

/** Feature tags the Phase 3/4 API understands today (plan 4.6). */
export const BLUEPRINT_FEATURES_EMITTED = ['structure@1', 'safety@1', 'mod@1', 'rules@1', 'role_menus@1', 'welcome@1', 'onboarding@1', 'automations@1', 'activity@1', 'logs@1'] as const;
