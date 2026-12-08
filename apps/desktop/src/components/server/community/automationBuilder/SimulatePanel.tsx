import React from 'react';
import { CheckCircle2, CalendarClock, ShieldAlert } from 'lucide-react';
import { formatRunTime, simulateWords, type SimulateResult } from '../automationsModel';
import type { EstimateSection } from '../automationBuilderModel';
import type { SimState } from './types';
import * as i18n from '../../../../i18n';

const ROLE_NOTE = /^Role conditions are evaluated/;
const Runs: React.FC<{ runs: string[]; tz?: string }> = ({ runs, tz }) => (
    <div>
        <p className="mab-sim-line"><CalendarClock size={14} aria-hidden="true" /> {' '}{i18n.t('{count, plural, one {Next run} other {Next # runs}}', { count: runs.length })}</p>
        <ol className="mab-runs" data-testid="mab-next-runs">{runs.map(t => <li key={t}>{formatRunTime(t, tz)}</li>)}</ol>
    </div>
);

/**
 * What Simulate found, in words (nothing is written). A schedule lists its next five runs in the viewer's own time zone, named; a join rule says how many
 * of the last week's joins it would have matched; a level rule says how many members it would change; problems come first and in plain sentences.
 * With several triggers (and an API that answers per trigger) each trigger gets its own heading.
 */
export const SimulatePanel: React.FC<{ state: SimState; fallbackTz?: string; testId?: string; sections?: EstimateSection[] | null; hasRoleConditions?: boolean }> = ({ state, fallbackTz, testId = 'mab-sim', sections, hasRoleConditions = true }) => {
    if (state.phase === 'idle') return null;
    if (state.phase === 'busy') return <div className="mab-sim" role="status" aria-live="polite" data-testid={testId}><span className="mcm-skel-a" /><span className="mcm-skel-b" />{i18n.t('Checking. Nothing is changed.')}</div>;
    if (state.phase === 'error') return <div className="mab-sim is-bad" role="alert" data-testid={testId}><ShieldAlert size={16} aria-hidden="true" /><span>{state.message}</span></div>;
    const r: SimulateResult = state.result;
    const runs = Array.isArray(r.next_runs) ? r.next_runs.slice(0, 5) : [];
    const words = simulateWords({ ...r, next_runs: undefined });
    // The server's "role conditions are not part of this estimate" note means nothing when there are none.
    if (!hasRoleConditions) words.lines = words.lines.filter(l => !ROLE_NOTE.test(l));
    const perTrigger = words.ok && sections && sections.length > 0;
    return (
        <div className={`mab-sim${words.ok ? '' : ' is-bad'}`} role="status" aria-live="polite" data-testid={testId}>
            <div className="mab-sim-head">{words.ok ? <CheckCircle2 size={16} aria-hidden="true" /> : <ShieldAlert size={16} aria-hidden="true" />}<strong>{(words.ok ? i18n.t('Nothing stops it from running.') : i18n.t('Fix this first'))}</strong></div>
            {perTrigger
                ? sections.map(s => (
                    <section key={s.title} className="mab-sim-sec" aria-label={s.title} data-testid="mab-sim-sec">
                        <h5 className="mab-sim-h">{s.title}</h5>
                        {s.lines.filter(l => hasRoleConditions || !ROLE_NOTE.test(l)).map(l => <p key={l} className="mab-sim-line">{l}</p>)}
                        {s.runs.length > 0 && <Runs runs={s.runs} tz={s.tz ?? fallbackTz} />}
                    </section>
                ))
                : (
                    <>
                        {words.lines.filter(l => !(words.ok && l === 'Nothing in it stops it from running.')).map(l => <p key={l} className="mab-sim-line">{l}</p>)}
                        {words.ok && runs.length > 0 && <Runs runs={runs} tz={r.tz ?? fallbackTz} />}
                    </>
                )}
            <p className="mab-sim-foot">{i18n.t('This was only a check. Nothing was written and nobody was changed.')}</p>
        </div>
    );
};
