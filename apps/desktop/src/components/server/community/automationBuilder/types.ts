import type { AnyAutomationDoc, AutomationDocV2 } from '@cipherline/shared';
import type { ChannelLite, Names, RoleLite, SimulateResult, TryInput } from '../automationsModel';
import type { Problem } from '../automationBuilderModel';
import type { LoadTemplateResult, SaveTemplateResult, TemplateKind } from '../../../../utils/serverTemplates';

/** One scheduled message the "Post a scheduled message" step can release: words and a time only (the server never returns what it says). */
export interface ScheduledChoice { id: string; label: string }
/** One member for "Try it on a member": an id and the name shown (nickname, else username). */
export interface MemberChoice { user_id: string; label: string }

/** An outside address this server's automations may mail. The address is only ever shown masked. */
export interface EmailAddress { address_id: string; email: string; confirmed: boolean }

/** What every builder piece needs to know about the server: ids to names, and the pickers' choices. */
export interface BuilderCtx {
    /** The real server name, so a notice preview shows it instead of a sample. */
    serverName?: string;
    names: Names;
    /** Roles an automation may hand out (never powerful, never @everyone). */
    grantable: RoleLite[];
    /** Every role but @everyone (a trigger or a condition may look at any of them). */
    anyRole: RoleLite[];
    allRoles: RoleLite[];
    channels: ChannelLite[];
    /** Encrypted notice wordings: save one (returns the template id to store) and read one back. Without it the wording field is read-only. */
    templates?: { save: (kind: TemplateKind, text: string) => Promise<SaveTemplateResult>; load: (id: string, kind: TemplateKind) => Promise<LoadTemplateResult> };
    /** This server's one-off scheduled messages, and the "Write a new one" path (resolves with the new id, or null when cancelled). */
    scheduled?: { list: () => Promise<ScheduledChoice[]>; create?: () => Promise<string | null> };
    /**
     * "+ Create a role…" in the role pickers that hand a role out: opens the create dialog and resolves with the new role's id once
     * it is in `grantable` (null when cancelled). Absent when the viewer cannot manage roles, and then the row is not offered.
     */
    createRole?: () => Promise<string | null>;
    /** This server's members, for "Try it on a member" (read when that panel opens). Without it the panel says it is not available. */
    members?: { list: () => Promise<MemberChoice[]> };
    /** The server's warning ladder in words when it is ON ("3 warnings within 30 days: time out for 1 hour. ..."), else null. An automation
     *  that also reacts to warnings would punish the same warnings a second time, so the builder says so. */
    ladder?: string | null;
    /** The signed-in person: a manager can add only themselves to a team email. */
    me?: string;
    /** Outside addresses for team email (contract apps §17.5). */
    email?: {
        list: () => Promise<EmailAddress[]>;
        add: (email: string) => Promise<{ ok: true } | { ok: false; message: string }>;
        remove: (addressId: string) => Promise<void>;
    };
}

export type SaveResult = { ok: true } | { ok: false; message: string; problems: Problem[] };
export type SimState = { phase: 'idle' } | { phase: 'busy' } | { phase: 'error'; message: string } | { phase: 'done'; result: SimulateResult };
export interface BuilderHandlers {
    /** The builder hands over its v2 draft; the page sends `storedForm` of it (v1 when the automation is simple). */
    onSave: (doc: AutomationDocV2) => Promise<SaveResult>;
    onSimulate: (doc: AnyAutomationDoc, expand: boolean) => Promise<SimulateResult>;
    /** "Try it on a member": Simulate with `try`. Rejects like Simulate; an older API's refusal of `try` is the page's to recognise. */
    onTry?: (doc: AutomationDocV2, t: TryInput) => Promise<SimulateResult>;
}
