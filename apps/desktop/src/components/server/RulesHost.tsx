import { useEffect, useRef } from 'react';
import { useToast } from '../../contexts/ToastContext';
import { isLockdownActive, mergeLockdownEvent, setLockdownActive } from './lockdown/lockdownModStore';
import { RULESET_EVENT, type RulesetEventDetail } from '../../utils/rules/rulesEvents';
import {
    RULES_SEND_REFUSED_EVENT, bindRulesSession, setRulesAccountCreatedAt, installRulesAxiosInterceptor, noteServerChannels, onRulesetChanged, openRulesRuntime, peekRuntime, requestPolicyKey,
} from '../../utils/rules/rulesRegistry';
import { onChannelKeyStored } from '../../utils/channelKeyEvents';
import { startAutomodVerifier } from '../../utils/rules/automodVerifierHost';
import { t } from '../../i18n';
import { listsRetryDelay } from '../../utils/rules/rulesRetry';

/**
 * The always-mounted rules host, rendered once by Dashboard next to SafetyHost (moderation Phase 3b-1). No UI of its own beyond
 * toasts: it binds the session to the rules registry, installs the one axios interceptor that stamps channel posts, opens the
 * runtime for the server you are looking at (cache first, then the network), refetches on `server:ruleset` (after the jitter the
 * registry adds), retries custom lists while keys sync, and tells you plainly when the server refused a send for a rules reason.
 */
export function RulesHost({ token, userId, deviceId, serverId, channelIds, ownerOf, accountCreatedAt }: {
    token: string | null;
    userId: string | null;
    deviceId: string | null;
    serverId: string | null;
    channelIds: readonly string[];
    /** Each server's owner (automod never punishes the owner). */
    ownerOf?: (serverId: string) => string | null;
    /** This account's creation time (ISO), for rules that look at account age. */
    accountCreatedAt?: string | null;
}) {
    const toast = useToast();
    const ownerRef = useRef(ownerOf);
    useEffect(() => { ownerRef.current = ownerOf; });

    useEffect(() => { setRulesAccountCreatedAt(accountCreatedAt); }, [accountCreatedAt]);

    useEffect(() => {
        installRulesAxiosInterceptor();
        bindRulesSession(token && userId && deviceId ? { token, userId, deviceId } : null);
    }, [token, userId, deviceId]);

    // Automod on this device (moderation 5.3): runs only for the servers this moderator switched it on for, on this device.
    useEffect(() => {
        if (!token || !userId || !deviceId) return;
        return startAutomodVerifier((sid) => ownerRef.current?.(sid) ?? null);
    }, [token, userId, deviceId]);

    useEffect(() => {
        if (!serverId) return;
        noteServerChannels(serverId, channelIds);
    }, [serverId, channelIds]);

    useEffect(() => {
        if (!serverId || !token || !userId || !deviceId) return;
        let stopped = false;
        let offKey: (() => void) | null = null;
        let attempt = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let unsub: (() => void) | null = null;
        let watched: unknown = null;
        // The runtime tells us when lists become pending, so an idle server costs no timer wakeups
        // (this was a 1 s poll for as long as the window lived).
        const attach = () => {
            const rt = peekRuntime(serverId);
            if (!rt || rt === watched) return;
            unsub?.();
            watched = rt;
            unsub = rt.subscribe(() => {
                if (stopped || !rt.getState().listsPending) return;
                if (timer) clearTimeout(timer);
                timer = setTimeout(tick, 0);
            });
        };
        const tick = () => {
            if (stopped) return;
            attach();
            const rt = peekRuntime(serverId);
            if (rt?.getState().listsPending) {
                const next = listsRetryDelay(++attempt);
                void requestPolicyKey(serverId).then(() => rt.retryLists()).catch(() => undefined).finally(() => { if (!stopped) timer = setTimeout(tick, next); });
            } else {
                attempt = 0;
                // Slow safety poll only for a runtime that did not exist yet; pending lists wake us via subscribe.
                timer = setTimeout(tick, 15_000);
            }
        };
        // Rules come first: fetch the set, and when it says its lists wait for the policy channel's key, ask for the key and retry at once.
        void openRulesRuntime(serverId).then(async (rt) => {
            if (stopped || !rt) return;
            // The key landing is the real trigger: retry the lists the instant the policy channel's key is stored (the backoff timer is the fallback).
            offKey = onChannelKeyStored((cid) => {
                if (cid !== rt.getPolicyChannelId() || !rt.getState().listsPending) return;
                void rt.retryLists().catch(() => undefined);
            });
            await rt.refresh();
            if (!stopped && rt.getState().listsPending) { if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); }
        });
        timer = setTimeout(tick, 500);
        return () => { stopped = true; if (timer) clearTimeout(timer); unsub?.(); offKey?.(); };
    }, [serverId, token, userId, deviceId]);

    useEffect(() => {
        const onChanged = (e: Event) => {
            const d = (e as CustomEvent<RulesetEventDetail>).detail;
            if (d) onRulesetChanged(d.server_id);
        };
        window.addEventListener(RULESET_EVENT, onChanged);
        return () => window.removeEventListener(RULESET_EVENT, onChanged);
    }, []);

    useEffect(() => {
        const onRefused = (e: Event) => {
            const d = (e as CustomEvent<{ code: string; message: string; serverId?: string | null }>).detail;
            if (!d) return;
            // A send that raced the start of a "staff only" lockdown: from now on the message box shows the reason instead (no second refusal).
            if (d.code === 'LOCKDOWN_STAFF_ONLY' && d.serverId) {
                mergeLockdownEvent(d.serverId, { staff_only: true });
                if (!isLockdownActive(d.serverId)) setLockdownActive(d.serverId, null);
            }
            if (d.code === 'RULESET_STALE') toast.push({ kind: 'info', title: t('Server rules changed'), message: t('Press send again to check your message against the new rules.') });
            else if (d.code === 'RULESET_ENGINE_TOO_OLD') toast.push({ kind: 'warning', title: t('Update Cipherline to chat here'), message: d.message || t('This channel uses a newer server rule.') });
            else if (d.code === 'LOCKDOWN_STAFF_ONLY') toast.push({ kind: 'info', title: t('Only staff can chat right now'), message: d.message || t('This server is in lockdown. You can still read everything.') });
            else if (d.code === 'RULES_NOT_ACCEPTED') toast.push({ kind: 'info', title: t('Accept the rules to chat'), message: d.message || t('Read and accept this server’s rules first.') });
        };
        window.addEventListener(RULES_SEND_REFUSED_EVENT, onRefused);
        return () => window.removeEventListener(RULES_SEND_REFUSED_EVENT, onRefused);
    }, [toast]);

    return null;
}
