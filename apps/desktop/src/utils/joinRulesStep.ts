/**
 * The join dialog's rules step (owner 2026-12-02, screen 08): right after Join, a server that asks members to agree to its rules shows
 * them in the same dialog, before its join questions. PURE: the `GET /servers/:id/rules` answer in, the rules to show out.
 *
 * Mirrors useRulesAcceptance's `needsAccept` (gate on and not yet accepted). The server is the gate (a post from someone who has not
 * agreed answers 403 RULES_NOT_ACCEPTED); this only decides whether the dialog asks first. Anything malformed means "don't ask":
 * the channel still asks, so failing open here never lets anyone skip the server's own check.
 */
export interface JoinRule { title: string; detail?: string }

/** The server allows 25 rules; anything past 50 is not a real rules card. */
const MAX_RULES = 50;

export function rulesToAgree(data: unknown): JoinRule[] | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as Record<string, unknown>;
    if (d.gate !== true || d.accepted) return null;
    const rows = Array.isArray(d.rules) ? d.rules.slice(0, MAX_RULES) : [];
    const out: JoinRule[] = [];
    for (const r of rows) {
        if (!r || typeof r !== 'object') continue;
        const { title, detail } = r as Record<string, unknown>;
        if (typeof title !== 'string' || !title.trim()) continue;
        out.push(typeof detail === 'string' && detail.trim() ? { title, detail } : { title });
    }
    return out;
}
