import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FlaskConical, Info, ShieldAlert } from 'lucide-react';
import { conditionLeaves, triggerHasMember, type AutomationDocV2 } from '@cipherline/shared';
import { ClButton, ClInput, ClSelect } from '../../../cl';
import { kindPhrase, planWords, type PlanLine } from '../automationBuilderModel';
import { capFirst, channelsOfKind, mapAutomationError, simulateWords, tryUnsupported, type TryInput } from '../automationsModel';
import { distinctKinds } from '../automationTree';
import type { BuilderCtx, BuilderHandlers, MemberChoice } from './types';
import * as i18n from '../../../../i18n';

const NONE = '__none';
export const TRY_NOT_YET = i18n.msg('This server cannot try an automation on a member yet. Simulate still checks it; this part works once the server is updated.');

type Out =
    | { phase: 'idle' } | { phase: 'busy' } | { phase: 'error'; message: string } | { phase: 'unsupported' }
    | { phase: 'problems'; lines: string[] } | { phase: 'done'; headline: string; lines: PlanLine[]; who: string };

/**
 * "Try it on a member": pick one of this automation's triggers and a member, and the API works out (writing nothing) whether "Only if" lets it
 * through, which way each If goes and what would run, with the waits. Read only. Against an API that does not know `try` yet it says so calmly.
 * The member list is read only when this is opened.
 */
export const TryPanel: React.FC<{
    doc: AutomationDocV2; ctx: BuilderCtx; onTry?: BuilderHandlers['onTry']; ifLabel: (path: string) => string;
    /** Problems the draft has: trying waits until they are fixed (the caller shows them). */
    blocked: number; onBlocked: () => void;
}> = ({ doc, ctx, onTry, ifLabel, blocked, onBlocked }) => {
    const [open, setOpen] = useState(false);
    const kinds = distinctKinds(doc);
    const firstMember = kinds.find(triggerHasMember) ?? kinds[0] ?? '';
    const [kindPick, setKind] = useState<string>(firstMember);
    const kind = (kinds as string[]).includes(kindPick) ? kindPick : firstMember;
    const [members, setMembers] = useState<MemberChoice[] | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [userId, setUserId] = useState('');
    const [channelId, setChannelId] = useState(NONE);
    const [at, setAt] = useState('');
    const [out, setOut] = useState<Out>({ phase: 'idle' });

    const needsMember = triggerHasMember(kind);
    const needsChannel = kind === 'voice_joined' || kind === 'call_started';
    const usesClock = useMemo(() => conditionLeaves(doc).some(l => l.leaf.type === 'time_between' || l.leaf.type === 'day_of_week'), [doc]);
    const load = useCallback(async () => {
        if (!ctx.members) return;
        setLoadFailed(false);
        try { setMembers(await ctx.members.list()); } catch { setLoadFailed(true); }
    }, [ctx.members]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the member list once the panel is opened
    useEffect(() => { if (open && members === null) void load(); }, [open, members, load]);

    if (!onTry) return null;
    const who = (id: string) => members?.find(m => m.user_id === id)?.label ?? 'that member';
    const run = async () => {
        if (blocked > 0) { onBlocked(); setOut({ phase: 'idle' }); return; }
        const t: TryInput = { trigger_kind: kind };
        if (needsMember && userId) t.user_id = userId;
        if (needsChannel && channelId !== NONE) t.channel_id = channelId;
        if (usesClock && at) { const d = new Date(at); if (Number.isFinite(d.getTime())) t.at = d.toISOString(); }
        setOut({ phase: 'busy' });
        try {
            const r = await onTry(doc, t);
            const problems = Array.isArray(r.problems) ? r.problems : [];
            if (problems.length) { setOut({ phase: 'problems', lines: simulateWords(r).lines }); return; }
            if (!r.plan) { setOut({ phase: 'unsupported' }); return; }
            const w = planWords(doc, r.plan, ctx.names, ifLabel);
            setOut({ phase: 'done', headline: w.headline, lines: w.lines, who: needsMember && userId ? who(userId) : '' });
        } catch (e) {
            if (tryUnsupported(e)) setOut({ phase: 'unsupported' });
            else setOut({ phase: 'error', message: mapAutomationError(e, i18n.t('Trying it did not work. Try again.')).message });
        }
    };

    if (!open) {
        return (
            <div className="mab-try-closed">
                <ClButton size="sm" variant="ghost" onClick={() => setOpen(true)}><FlaskConical size={13} aria-hidden="true" /> {' '}{i18n.t('Try it on a member…')}</ClButton>
                <span className="mcm-hint">{i18n.t('See exactly which way it would go for one person. Nothing is changed.')}</span>
            </div>
        );
    }
    const kindOptions = kinds.map(k => ({ value: k as string, label: capFirst(kindPhrase(doc, k, ctx.names)) }));
    const memberOptions = (members ?? []).map(m => ({ value: m.user_id, label: m.label }));
    return (
        <section className="mab-sec mab-try" aria-label={i18n.t('Try it on a member')} data-testid="mab-try">
            <h4 className="mab-sec-h">{i18n.tx('Try it on a member <span>nothing is changed</span>', undefined, { span: (chunks) => <span className="mab-opt">{chunks}</span> })}</h4>
            <div className="mab-try-row">
                <div className="mab-field">
                    <span className="mab-flabel">{i18n.t('What happens')}</span>
                    <ClSelect<string> ariaLabel={i18n.t('What happens')} className="mab-sel" value={kind} options={kindOptions} onChange={v => { setKind(v); setOut({ phase: 'idle' }); }} />
                </div>
                {needsMember && (
                    <div className="mab-field">
                        <span className="mab-flabel">{i18n.t('To whom')}</span>
                        {!ctx.members ? <p className="mcm-hint">{i18n.t('Members are not available here.')}</p>
                            : loadFailed ? <p className="mcm-err" role="alert">{i18n.t('Members did not load.')}{' '}<button type="button" className="mk-link is-strong" onClick={() => void load()}>{i18n.t('Retry')}</button></p>
                                : members === null ? <p className="mcm-hint" role="status">{i18n.t('Loading members…')}</p>
                                    : <ClSelect<string> ariaLabel={i18n.t('Member')} className="mab-sel" placeholder={i18n.t('Pick a member')} value={userId} options={memberOptions}
                                        search={{ filter: (opts, q) => opts.filter(o => String(o.label).toLowerCase().includes(q.trim().toLowerCase())), placeholder: i18n.t('Find a member') }}
                                        onChange={v => { setUserId(v); setOut({ phase: 'idle' }); }} />}
                    </div>
                )}
                {needsChannel && (
                    <div className="mab-field">
                        <span className="mab-flabel">{i18n.t('In (optional)')}</span>
                        <ClSelect<string> ariaLabel={i18n.t('In channel')} className="mab-sel" value={channelId}
                            options={[{ value: NONE, label: i18n.t('Any channel') }, ...channelsOfKind(ctx.channels, 'voice').map(c => ({ value: c.channel_id, label: c.name }))]}
                            onChange={v => { setChannelId(v); setOut({ phase: 'idle' }); }} />
                    </div>
                )}
                {usesClock && (
                    <div className="mab-field">
                        <span className="mab-flabel">{i18n.t('At (your time, optional)')}</span>
                        <ClInput type="datetime-local" aria-label={i18n.t('At what time')} className="mab-text" value={at} onChange={e => { setAt(e.target.value); setOut({ phase: 'idle' }); }} />
                    </div>
                )}
            </div>
            <div className="mab-try-foot">
                <ClButton size="sm" variant="primary" loading={out.phase === 'busy'} disabled={needsMember && !!ctx.members && !userId} onClick={() => void run()}>{i18n.t('Try it')}</ClButton>
                {needsMember && !userId && <span className="mcm-hint">{i18n.t('Pick a member first.')}</span>}
            </div>
            {out.phase === 'unsupported' && <p className="mcm-hint mab-try-note" role="status" data-testid="mab-try-note"><Info size={14} aria-hidden="true" /> {i18n.tDynamic(TRY_NOT_YET)}</p>}
            {out.phase === 'error' && <div className="mab-sim is-bad" role="alert" data-testid="mab-try-result"><ShieldAlert size={16} aria-hidden="true" /><span>{out.message}</span></div>}
            {out.phase === 'problems' && (
                <div className="mab-sim is-bad" role="alert" data-testid="mab-try-result">
                    <div className="mab-sim-head"><ShieldAlert size={16} aria-hidden="true" /><strong>{i18n.t('Fix this first')}</strong></div>
                    {out.lines.map(l => <p key={l} className="mab-sim-line">{l}</p>)}
                </div>
            )}
            {out.phase === 'done' && (
                <div className="mab-sim" role="status" aria-live="polite" data-testid="mab-try-result">
                    <div className="mab-sim-head"><CheckCircle2 size={16} aria-hidden="true" /><strong>{(out.who ? i18n.t('For {who}: {headline}', { who: out.who, headline: out.headline }) : i18n.t('{headline}', { headline: out.headline }))}</strong></div>
                    <ol className="mab-plan">{out.lines.map((l, i) => <li key={i} className={`is-${l.kind}${l.ok ? '' : ' is-no'}`}>{l.text}</li>)}</ol>
                    <p className="mab-sim-foot">{i18n.t('This was only a check. Nothing was written and nobody was changed.')}</p>
                </div>
            )}
        </section>
    );
};
