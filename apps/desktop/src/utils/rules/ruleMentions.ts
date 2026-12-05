/**
 * The engine's mentions from the wire `MentionEntry[]` (`{type:'user'|'role', id}` / `{type:'everyone'|'here'}`, written by
 * `extractMentionsFromText` on send; `packages/shared/content.ts`). Same derivation as the phone, so both sides count identically.
 */
export function ruleMentionsFromContent(raw: unknown): { user_ids?: string[]; role_ids?: string[]; everyone?: boolean } | undefined {
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    const ids = (t: string) => raw.filter(m => m && m.type === t && typeof m.id === 'string').map(m => m.id as string);
    const user_ids = ids('user'); const role_ids = ids('role');
    const everyone = raw.some(m => m && (m.type === 'everyone' || m.type === 'here'));
    return { user_ids, role_ids, ...(everyone ? { everyone: true } : {}) };
}
