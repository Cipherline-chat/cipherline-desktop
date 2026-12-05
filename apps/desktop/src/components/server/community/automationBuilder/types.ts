import type { AnyAutomationDoc, AutomationDocV2 } from '@cipherline/shared';
import type { ChannelLite, Names, RoleLite, SimulateResult, TryInput } from '../automationsModel';
import type { Problem } from '../automationBuilderModel';
import type { LoadTemplateResult, SaveTemplateResult, TemplateKind } from '../../../../utils/serverTemplates';

/** One scheduled message the "Post a scheduled message" step can release: words and a time only (the server never returns what it says). */
export interface ScheduledChoice { id: string; label: string }
/** One member for "Try it on a member": an id and the name shown (nickname, else username). */
export interface MemberChoice { user_id: string; label: string }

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
    /** This server's members, for "Try it on a member" (read when that panel opens). Without it the panel says it is not available. */
    members?: { list: () => Promise<MemberChoice[]> };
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
