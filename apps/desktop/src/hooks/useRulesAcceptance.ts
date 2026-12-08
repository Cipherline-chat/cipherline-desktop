/**
 * The accept-the-rules gate, client side (moderation Phase 3b-1). The SERVER enforces it (a post from someone who has not
 * accepted answers 403 RULES_NOT_ACCEPTED); this hook only fetches the rules card and records the acceptance so the UI can show
 * "read and accept" instead of a composer that would be refused. Members can always read.
 *
 * Several screens may hold this hook for the same server at once (the message box's line, the Server guide page, the join
 * dialog): an acceptance recorded by any of them is announced (`RULES_ACCEPTED_EVENT`) so every copy stops asking at once.
 */
import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../utils/apiPath';
import { RULES_SEND_REFUSED_EVENT } from '../utils/rules/rulesRegistry';
import { t } from '../i18n';

export interface RulesCard {
    rules: Array<{ title: string; detail?: string }>;
    gate: boolean;
    rules_version: number;
    accepted: boolean;
}

/** Fired on `window` after this device recorded an acceptance: `{ serverId }`. */
export const RULES_ACCEPTED_EVENT = 'cipherline:rules-accepted';

/** `loading` until the first answer; `failed` when the read failed (the composer then fails OPEN; a page can offer a retry). */
export type RulesLoadStatus = 'idle' | 'loading' | 'ready' | 'failed';

export function useRulesAcceptance(serverId: string | null, token: string | null, enabled = true) {
    const [card, setCard] = useState<RulesCard | null>(null);
    const [status, setStatus] = useState<RulesLoadStatus>('idle');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        if (!serverId || !token) { setCard(null); setStatus('idle'); return; }
        setStatus(s => (s === 'ready' ? s : 'loading'));
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/rules`, { headers: { Authorization: `Bearer ${token}` } });
            setCard({ rules: r.data.rules ?? [], gate: !!r.data.gate, rules_version: r.data.rules_version ?? 1, accepted: !!r.data.accepted });
            setStatus('ready');
        } catch { setCard(null); setStatus('failed'); } // fail open: the server is the gate, a failed read must not lock the composer
    }, [serverId, token]);

    useEffect(() => { if (enabled) void load(); else { setCard(null); setStatus('idle'); } }, [enabled, load]);

    // The server said "accept first" (the gate was switched on, or the rules changed, while this screen was open).
    useEffect(() => {
        const h = (e: Event) => {
            const d = (e as CustomEvent<{ code: string; serverId: string | null }>).detail;
            if (d?.code === 'RULES_NOT_ACCEPTED' && (!d.serverId || d.serverId === serverId)) void load();
        };
        window.addEventListener(RULES_SEND_REFUSED_EVENT, h);
        return () => window.removeEventListener(RULES_SEND_REFUSED_EVENT, h);
    }, [serverId, load]);

    // Accepted on another screen of this app (the Server guide, the join dialog): stop asking here too.
    useEffect(() => {
        const h = (e: Event) => {
            const d = (e as CustomEvent<{ serverId: string }>).detail;
            if (d?.serverId && d.serverId === serverId) { setCard(c => (c ? { ...c, accepted: true } : c)); setError(null); }
        };
        window.addEventListener(RULES_ACCEPTED_EVENT, h);
        return () => window.removeEventListener(RULES_ACCEPTED_EVENT, h);
    }, [serverId]);

    const accept = useCallback(async () => {
        if (!serverId || !token) return;
        setBusy(true); setError(null);
        try {
            await axios.post(apiUrl`/servers/${serverId}/rules/accept`, {}, { headers: { Authorization: `Bearer ${token}` } });
            setCard(c => (c ? { ...c, accepted: true } : c));
            window.dispatchEvent(new CustomEvent(RULES_ACCEPTED_EVENT, { detail: { serverId } }));
        } catch { setError(t('Couldn’t record that. Try again.')); } finally { setBusy(false); }
    }, [serverId, token]);

    return { card, status, needsAccept: !!card && card.gate && !card.accepted, accept, busy, error, reload: load };
}
