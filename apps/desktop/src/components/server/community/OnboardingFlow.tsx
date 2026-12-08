import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Check, MessageCircleQuestion } from 'lucide-react';
import { ClButton, ClModal } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { DialogBody, DialogError, DialogFooter, DialogHeader } from '../../dialog/DialogFrame';
import { apiUrl } from '../../../utils/apiPath';
import { AUTOMATION_NOTICE_EVENT, type AutomationNoticeDetail } from '../../../utils/modEvents';
import { useRulesAcceptance } from '../../../hooks/useRulesAcceptance';
import {
    answerBody, mapOnboardingError, markSkipped, missingRequired, normaliseMemberOnboarding, shouldAsk, submitWords, toggleAnswer, wasSkipped, type Answers, type MemberOnboarding, type SubmitAnswer,
} from './onboardingModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-build3b.css';
import { t } from '../../../i18n';

export interface OnboardingFlowProps {
    serverName: string;
    onboarding: MemberOnboarding;
    busy: boolean;
    error: string | null;
    onSubmit: (answers: Answers) => void;
    onLater: () => void;
}

/**
 * The card a member answers the first time they open a server that asks questions (SPEC 5.13). Pure view: the host loads the questions and sends the
 * answers. "Later" is always available (the server never blocks a member on it); required questions must be answered before Done.
 */
export const OnboardingFlow: React.FC<OnboardingFlowProps> = ({ serverName, onboarding, busy, error, onSubmit, onLater }) => {
    const [answers, setAnswers] = useState<Answers>({});
    const [tried, setTried] = useState(false);
    const missing = useMemo(() => missingRequired(onboarding.questions, answers), [onboarding.questions, answers]);
    const submit = () => { setTried(true); if (missing.length === 0 && !busy) onSubmit(answers); };
    return (
        <ClModal open onClose={onLater} width={500} label={t('A few questions about you, for {serverName}', { serverName })} closeOnOverlay={false} cardClassName="dlg-card">
            <div className="dlg-form" data-testid="obq">
                <DialogHeader icon={<MessageCircleQuestion size={18} />} title={t('A few questions about you')}
                    subtitle={t('{serverName} would like to know. Your answers can give you roles. You can skip this for now.', { serverName })} />
                <DialogBody>
                <div className="obq">
                {onboarding.questions.map(q => {
                    const chosen = answers[q.id] ?? [];
                    const bad = tried && missing.some(m => m.id === q.id);
                    return (
                        <fieldset key={q.id} className="obq-q" data-testid="obq-question" aria-describedby={`obq-h-${q.id}`}>
                            <legend>{q.title}{q.required && <span className="mcb-mini"> {' '}{t('(required)')}</span>}</legend>
                            <span id={`obq-h-${q.id}`} className="mcb-mini">{(q.multiple ? t('Pick any that fit.') : t('Pick one.'))}</span>
                            {q.options.map(o => {
                                const on = chosen.includes(o.id);
                                return (
                                    <button key={o.id} type="button" className={`obq-a${on ? ' is-on' : ''}`} aria-pressed={on} data-testid="obq-answer"
                                        onClick={() => setAnswers(a => toggleAnswer(a, q, o.id))}>
                                        <span className="obq-label" style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{o.label}</span>
                                        {on && <Check size={15} aria-hidden="true" />}
                                    </button>
                                );
                            })}
                            {bad && <p className="mcm-err" role="alert">{t('Please answer this one.')}</p>}
                        </fieldset>
                    );
                })}
                </div>
                </DialogBody>
                {error && <DialogError><span data-testid="obq-error">{error}</span></DialogError>}
                <DialogFooter>
                    <ClButton size="sm" variant="ghost" onClick={onLater} data-testid="obq-later">{t('Later')}</ClButton>
                    <ClButton size="sm" variant="primary" loading={busy} disabled={busy} onClick={submit} data-testid="obq-done">{t('Done')}</ClButton>
                </DialogFooter>
            </div>
        </ClModal>
    );
};

/**
 * Mounted once (Dashboard): when the open server asks questions this member has not answered at the current version, shows the card. Silent when the server
 * has none, when a read fails (a prompt that is only an error is noise), and after "Later" until the questions change or the app restarts. A welcome notice
 * for this server re-checks at once (the member just joined).
 *
 * Rules come first (owner decision via the 2026-12-07 audit, same order as the phones' join flow): while the server asks this member to accept its rules,
 * the questions wait, and they appear the moment the rules are accepted (here, in the Server guide or in the join dialog: RULES_ACCEPTED_EVENT). They used
 * to pop up first, with the rules card hidden behind them. A rules read that fails does not hold the questions back (the server is the gate).
 */
export const OnboardingPrompt: React.FC<{ serverId: string | null; serverName?: string; token: string | null; /** Called with the server id after the answers were saved (Done). */ onDone?: (serverId: string) => void }> = ({ serverId, serverName, token, onDone }) => {
    const toast = useToast();
    const [ob, setOb] = useState<(MemberOnboarding & { serverId: string }) | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const rules = useRulesAcceptance(serverId, token, !!serverId && !!ob && ob.serverId === serverId);
    const rulesFirst = rules.status === 'idle' || rules.status === 'loading' || rules.needsAccept;

    const check = useCallback(async () => {
        if (!serverId || !token) { setOb(null); return; }
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/onboarding`, { headers: { Authorization: `Bearer ${token}` } });
            const m = normaliseMemberOnboarding(r.data);
            setOb(shouldAsk(m) && !wasSkipped(serverId, m.version) ? { ...m, serverId } : null);
            setError(null);
        } catch { setOb(null); }
    }, [serverId, token]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read when the open server changes
    useEffect(() => { void check(); }, [check]);

    useEffect(() => {
        const on = (e: Event) => {
            const d = (e as CustomEvent<AutomationNoticeDetail>).detail;
            if (d?.kind === 'welcome' && d.server_id === serverId) void check();
        };
        window.addEventListener(AUTOMATION_NOTICE_EVENT, on);
        return () => window.removeEventListener(AUTOMATION_NOTICE_EVENT, on);
    }, [serverId, check]);

    if (!ob || ob.serverId !== serverId || rulesFirst) return null;

    const later = () => { markSkipped(ob.serverId, ob.version); setOb(null); };
    const submit = async (answers: Answers) => {
        setBusy(true); setError(null);
        try {
            const headers = { Authorization: `Bearer ${token}` };
            const r = await axios.post<SubmitAnswer>(apiUrl`/servers/${ob.serverId}/onboarding`, answerBody(ob.questions, answers), { headers });
            let nameOf = (_id: string) => 'a new role';
            try {
                const roles = await axios.get<Array<{ role_id: string; name: string }>>(apiUrl`/servers/${ob.serverId}/roles`, { headers });
                const map = new Map((Array.isArray(roles.data) ? roles.data : []).map(x => [x.role_id.toLowerCase(), x.name]));
                nameOf = (id: string) => map.get(id.toLowerCase()) ?? 'a new role';
            } catch { /* names are a nicety */ }
            toast.push({ kind: 'success', message: submitWords(r.data, nameOf) });
            markSkipped(ob.serverId, ob.version);
            const doneId = ob.serverId;
            setOb(null);
            onDone?.(doneId);
        } catch (e) {
            const m = mapOnboardingError(e);
            setError(m.message);
            if (m.stale) void check();
        } finally { setBusy(false); }
    };

    return <OnboardingFlow serverName={serverName || 'This server'} onboarding={ob} busy={busy} error={error} onSubmit={a => void submit(a)} onLater={later} />;
};

export default OnboardingPrompt;
