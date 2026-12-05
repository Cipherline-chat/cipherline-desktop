/**
 * Strict validation of every argument the renderer passes over the `mcp:*` IPC channels. The sender check
 * (installIpcSenderGuard) already proves the caller is our own window; this proves the SHAPE, so a compromised or buggy
 * renderer cannot smuggle anything into the service. Returns null on any mismatch (never coerces). Pure.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const argBool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const noControl = (s: string): boolean => { for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 32) return false; return true; };
export const argUserId = (v: unknown): string | null => (typeof v === 'string' && v.length >= 1 && v.length <= 64 && noControl(v) ? v : null);
export const argServerId = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : null);
export const argConnId = (v: unknown): number | 'all' | null => (v === 'all' ? 'all' : typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 1_000_000_000 ? v : null);
export const argDecision = (v: unknown): 'allow' | 'remember' | 'deny' | null => (v === 'allow' || v === 'remember' || v === 'deny' ? v : null);
export const argConsentDecision = (v: unknown): 'allow' | 'deny' | null => (v === 'allow' || v === 'deny' ? v : null);
export const argChangeSetId = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : null);
export const argChangeDecision = (v: unknown): 'approve' | 'reject' | null => (v === 'approve' || v === 'reject' ? v : null);
/** The review fingerprint is a sha256 hex string the main process minted; nothing else is accepted. */
export const argFingerprint = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : null);
/** Optional typed reason: absent / null is fine, anything else must be a short string without control characters. */
export const argReason = (v: unknown): string | null | undefined => (v === undefined || v === null ? null : typeof v === 'string' && v.length <= 300 && noControl(v) ? v : undefined);
/**
 * The groups of a change set a person can "Leave this out" of (src/utils/mcpAssistant/batch.ts BATCH_GROUPS: the six blueprint parts the apply API takes
 * in `parts`, plus the device-side filters patch and lockdown). The renderer cannot be imported here (the rootDir trap), so mcpAssistantContract.test.ts
 * pins the two lists together by reading the source.
 */
export const LEAVE_OUT_GROUPS = ['structure', 'safety', 'rules', 'moderation', 'welcome', 'automations', 'filters', 'lockdown'] as const;
/** Optional list of groups left out of an approval: absent / null is none; anything else must be a short list of KNOWN groups with no duplicates (never coerced). */
export const argLeaveOut = (v: unknown): string[] | null => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > LEAVE_OUT_GROUPS.length) return null;
    if (!v.every((g) => typeof g === 'string' && (LEAVE_OUT_GROUPS as readonly string[]).includes(g))) return null;
    return new Set(v).size === v.length ? [...(v as string[])] : null;
};
export const argAssistantName = (v: unknown): string | null => (typeof v === 'string' && v.length >= 1 && v.length <= 80 && noControl(v) ? v : null);
