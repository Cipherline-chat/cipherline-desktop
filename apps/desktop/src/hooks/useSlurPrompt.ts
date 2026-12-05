/**
 * State behind the "Recommended: turn on the slur filter" prompt (see utils/rules/slurRecommendation.ts). ONE instance, in the Server
 * Settings modal, feeds both the Safety nav badge and the Needs attention row, so a dismissal updates both at once.
 *
 * Two cheap reads, only for someone who can manage rules (`enabled`): `GET safety` (the protection level; a 403 means "not you") and
 * `GET ruleset` (the published head's document, an unverified HINT: the prompt only needs to know whether a "Block slurs" rule is in it).
 * Re-read when `refreshKey` changes (the modal passes the active tab, so leaving Rules & filters after a Save clears the prompt).
 * Never polled. Any failure means "no prompt": this must never nag on a guess.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../utils/apiPath';
import secureLocalStore from '../utils/secureLocalStore';
import { slurFilterRecommended, slurPromptDismissKey } from '../utils/rules/slurRecommendation';

export function useSlurPrompt(args: { serverId: string; token: string | null; userId: string | null; enabled: boolean; refreshKey?: string }) {
    const { serverId, token, userId, enabled, refreshKey } = args;
    const [recommended, setRecommended] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token ?? ''}` } }), [token]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the flag lives in the encrypted store, read once per account and server
        if (!userId) { setDismissed(false); return; }
        try { setDismissed(secureLocalStore.getItem(slurPromptDismissKey(userId, serverId)) === '1'); } catch { setDismissed(false); }
    }, [userId, serverId]);

    useEffect(() => {
        let live = true;
        if (!enabled || !token || dismissed) { setRecommended(false); return () => { live = false; }; }
        void (async () => {
            try {
                const [safety, head] = await Promise.all([
                    axios.get(apiUrl`/servers/${serverId}/safety`, auth),
                    axios.get(apiUrl`/servers/${serverId}/ruleset`, auth),
                ]);
                const level = (safety.data as { level?: string } | undefined)?.level;
                const doc = (head.data as { doc?: { rules?: Array<{ id: string }> } | null } | undefined)?.doc ?? null;
                if (live) setRecommended(slurFilterRecommended(level, doc));
            } catch {
                if (live) setRecommended(false);
            }
        })();
        return () => { live = false; };
    }, [serverId, token, auth, enabled, dismissed, refreshKey]);

    const dismiss = useCallback(() => {
        setDismissed(true);
        if (userId) { try { secureLocalStore.setItem(`cipherline_slur_prompt_dismissed_${userId}_${serverId}`, '1'); } catch { /* not hydrated: dismissed for this session only */ } }
    }, [userId, serverId]);

    return { show: enabled && recommended && !dismissed, dismiss };
}
