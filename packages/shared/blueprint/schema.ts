// JSON Schema (draft 2020-12) for `cipherline.blueprint/v1`: the STRUCTURAL contract, for editors, the MCP's resources and other tools. The hand-written
// `validateBlueprint` is authoritative (it also checks refs, caps, names and the role-safety rule, which JSON Schema cannot express); a test keeps the
// enums here in step with the code. `schema.json` beside this file is generated from this object (`node blueprint/gen-schema.cjs`); a test fails on drift.

import { Permissions } from '../permissions';
import { BLUEPRINT_FEATURE_TAGS } from './capabilities';
import { BLUEPRINT_SCHEMA } from './types';

const ref = { type: 'string', pattern: '^[rkcamid]:[a-z0-9][a-z0-9-]{0,63}$' };
const perm = { enum: Object.keys(Permissions) };
const perms = { type: 'array', items: perm, uniqueItems: true };
const override = {
    type: 'object', additionalProperties: false, required: ['subject', 'allow', 'deny'],
    properties: { subject: ref, allow: perms, deny: perms },
};

export const BLUEPRINT_JSON_SCHEMA = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://cipherline.chat/schemas/blueprint-v1.json',
    title: 'Cipherline server blueprint',
    type: 'object',
    required: ['schema', 'meta'],
    patternProperties: { '^x-': {} },
    additionalProperties: false,
    properties: {
        schema: { const: BLUEPRINT_SCHEMA },
        meta: {
            type: 'object', required: ['title', 'features'], additionalProperties: false, patternProperties: { '^x-': {} },
            properties: {
                title: { type: 'string', minLength: 1, maxLength: 80 }, description: { type: 'string', maxLength: 500 },
                template: { type: 'object', required: ['id', 'version'], additionalProperties: false, properties: { id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,39}$' }, version: { type: 'string', pattern: '^\\d{1,4}\\.\\d{1,4}\\.\\d{1,4}$' } } },
                exported_from: { type: 'object', required: ['app_version', 'at'], properties: { app_version: { type: 'string' }, at: { type: 'string' } } },
                features: { type: 'array', items: { enum: [...BLUEPRINT_FEATURE_TAGS] }, uniqueItems: true },
            },
        },
        server: {
            type: 'object', required: ['name'], additionalProperties: false,
            properties: { name: { type: 'string', minLength: 2, maxLength: 50 }, description: { type: ['string', 'null'], maxLength: 200 }, default_notification_level: { enum: ['all', 'mentions'] }, system_channel: { oneOf: [ref, { type: 'null' }] } },
        },
        structure: {
            type: 'object', additionalProperties: false,
            required: ['roles', 'categories', 'channels'],
            properties: {
                everyone_permissions: { type: 'array', items: { enum: Object.keys(Permissions).filter((k) => k !== 'ADMINISTRATOR') }, uniqueItems: true },
                roles: {
                    type: 'array', maxItems: 250,
                    items: {
                        type: 'object', additionalProperties: false, required: ['ref', 'name', 'color', 'hoisted', 'mentionable', 'permissions', 'position'],
                        properties: { ref, name: { type: 'string', minLength: 1, maxLength: 50 }, color: { type: ['string', 'null'], pattern: '^#[0-9a-fA-F]{6}$' }, hoisted: { type: 'boolean' }, mentionable: { type: 'boolean' }, permissions: perms, position: { type: 'integer', minimum: 1 }, icon_emoji: { type: ['string', 'null'], maxLength: 64 }, secondary_color: { type: ['string', 'null'], pattern: '^#[0-9a-fA-F]{6}$' } },
                    },
                },
                categories: {
                    type: 'array', maxItems: 100,
                    items: { type: 'object', additionalProperties: false, required: ['ref', 'name', 'kind', 'position', 'overrides'], properties: { ref, name: { type: 'string', minLength: 1, maxLength: 50 }, kind: { enum: ['text', 'huddle'] }, position: { type: 'integer', minimum: 0 }, overrides: { type: 'array', items: override }, parent: { oneOf: [ref, { type: 'null' }] }, icon_name: { type: ['string', 'null'] }, header_style: { enum: ['label', 'header', 'pill', 'text', null] }, header_color: { type: ['string', 'null'], pattern: '^#[0-9a-fA-F]{6}$' } } },
                },
                channels: {
                    type: 'array', maxItems: 500,
                    items: {
                        type: 'object', additionalProperties: false, required: ['ref', 'name', 'kind', 'category', 'position', 'overrides'],
                        properties: { ref, name: { type: 'string', minLength: 1, maxLength: 50 }, kind: { enum: ['text', 'huddle'] }, category: { oneOf: [ref, { type: 'null' }] }, position: { type: 'integer', minimum: 0 }, topic: { type: ['string', 'null'], maxLength: 500 }, icon_name: { type: ['string', 'null'] }, slowmode_seconds: { type: 'integer', minimum: 0 }, age_restricted: { type: 'boolean' }, member_limit: { type: ['integer', 'null'], minimum: 1, maximum: 99 }, overrides: { type: 'array', items: override } },
                    },
                },
                dividers: {
                    type: 'array', maxItems: 100,
                    items: { type: 'object', additionalProperties: false, required: ['ref', 'category', 'style'], properties: { ref, category: { oneOf: [ref, { type: 'null' }] }, style: { enum: ['label', 'header', 'pill', 'text', 'line', 'dots', 'space'] }, label: { type: ['string', 'null'], maxLength: 32 }, color: { type: ['string', 'null'], pattern: '^#[0-9a-fA-F]{6}$' }, list: { enum: ['text', 'calls'] }, before: { oneOf: [ref, { type: 'null' }] }, position: { type: 'integer' } } },
                },
                layout: {},
            },
        },
        safety: {
            type: 'object', additionalProperties: false, required: ['level'],
            properties: {
                level: { enum: ['off', 'relaxed', 'balanced', 'strict'] }, overrides: { type: 'object', propertyNames: { enum: ['join', 'raid', 'antinuke', 'invites', 'dm', 'lockdown'] } },
                server_kind: { enum: ['friends', 'community', 'public'] }, rules_gate: { type: 'boolean' },
                rules: { type: 'array', maxItems: 25, items: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: { type: 'string', maxLength: 120 }, detail: { type: 'string', maxLength: 300 } } } },
            },
        },
        moderation: { type: 'object', propertyNames: { enum: ['ladder', 'honeypot', 'protected_roles', 'mod_settings', 'join_checks', 'logs', 'spam', 'landing', 'automod'] } },
        rules: {
            type: 'object', additionalProperties: false,
            properties: {
                rules: { type: 'array', maxItems: 50, items: { type: 'object', required: ['id', 'kind'], properties: { id: { type: 'string', maxLength: 128 }, kind: { type: 'string' }, mode: { enum: ['on', 'test'] } } } },
                lists: { type: 'array', maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['id', 'kind', 'source'], properties: { id: { type: 'string' }, name: { type: 'string', maxLength: 60 }, kind: { enum: ['keywords', 'domains', 'regex'] }, source: { enum: ['preset', 'client_part'] }, starter: { type: 'string', pattern: '^[a-z0-9-]{1,40}$' } } } },
            },
        },
        automations: { type: 'array', maxItems: 50, items: { type: 'object', required: ['ref', 'doc'], properties: { ref, doc: { type: 'object', required: ['schema', 'name', 'trigger', 'actions'] } } } },
        role_menus: { type: 'array', maxItems: 10, items: { type: 'object', required: ['ref', 'menu'], properties: { ref, menu: { type: 'object', required: ['name', 'mode', 'options'] } } } },
        welcome: { type: 'object', properties: { channel: ref, card_text: { type: 'string', maxLength: 2000 }, notice: { type: 'boolean' }, starting_roles: { type: 'array', maxItems: 10, items: ref }, after: { enum: ['join', 'gates', 'rules'] }, onboarding: { type: 'object' } } },
        logs: { type: 'object', properties: { mod_log_channel: { oneOf: [ref, { type: 'null' }] }, categories: { type: 'object' }, include_automated: { type: 'boolean' }, mod_log_copy: { type: 'object' } } },
        sticky_roles: { type: 'object', required: ['enabled', 'window_days', 'restore_after_kick'] },
        activity: { type: 'object', required: ['enabled', 'leaderboard', 'tz'] },
        info_cards: { type: 'array', maxItems: 25, items: { type: 'object', required: ['ref', 'channel', 'card'], properties: { ref, channel: ref, pin: { enum: ['top', 'bottom'] }, card: { type: 'object', required: ['title', 'body'] }, fallback_text: { type: 'string', maxLength: 2000 } } } },
    },
} as const;
