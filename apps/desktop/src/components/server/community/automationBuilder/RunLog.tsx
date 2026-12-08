import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { History, ShieldAlert } from 'lucide-react';
import { ClButton, ClSelect } from '../../../cl';
import { useToast } from '../../../../contexts/ToastContext';
import { apiUrl } from '../../../../utils/apiPath';
import { ageLabel } from '../../../../utils/modReports';
import { formatFullDateTime } from '../../../../utils/a11y/timeFormat';
import { peekRoster, refreshRoster, subscribeRoster } from '../../../../utils/serverRosterCache';
import { automationTriggers } from '@cipherline/shared';
import {
    OUTCOME_WORD, RUNS_PAGE, mapAutomationError, mergeFirstRuns, mergeRuns, nextCursor, outcomeTone, runTriggerWords,
    type AutomationRowView, type RunRow, type RunsPage,
} from '../automationsModel';
import { useRolesAndChannels } from '../communityParts';
import { runSentence, runSourceName, type RunNames, type RunRowWithDetail } from './runLogText';
import { t } from '../../../../i18n';

const OUTCOMES = ['done', 'skipped', 'paused', 'capped', 'failed', 'dry_run'] as const;
const ALL = '';

const Skel: React.FC<{ rows?: number }> = ({ rows = 5 }) => (
    <ul className="mcm-skel" aria-hidden="true" data-testid="mcm-skeleton">{Array.from({ length: rows }, (_, i) => <li key={i}><span className="mcm-skel-a" /><span className="mcm-skel-b" /></li>)}</ul>
);
const State: React.FC<{ icon: React.ReactNode; title: string; body?: string; action?: React.ReactNode; testId: string; role?: 'alert' | 'status' }> = ({ icon, title, body, action, testId, role = 'status' }) => (
    <div className="mcm-state" role={role} data-testid={testId}>{icon}<p>{title}</p>{body && <span>{body}</span>}{action}</div>
);

/**
 * Run log: the run log in words, newest first, filtered by automation and by outcome, with keyset paging (`before` = the last row's time).
 * It is read when the tab opens, when a filter changes and after a live poke from the server, never polled. Rows are ids and outcomes only.
 */
export const RunLog: React.FC<{
    serverId: string; token: string | null; rows: readonly AutomationRowView[]; presetAutomation?: string | null; refreshKey: number; onOpenAudit?: () => void;
}> = ({ serverId, token, rows, presetAutomation, refreshKey, onOpenAudit }) => {
    const toast = useToast();
    const headers = { Authorization: `Bearer ${token}` };
    const [automationId, setAutomationId] = useState<string>(presetAutomation ?? ALL);
    const [outcome, setOutcome] = useState<string>(ALL);
    const [runs, setRuns] = useState<RunRow[]>([]);
    const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'pending'>('loading');
    const [cursor, setCursor] = useState<string | null>(null);
    const [moreBusy, setMoreBusy] = useState(false);
    const [retention, setRetention] = useState(30);
    const seq = useRef(0);
    // Names for the ids in each row (who, which role, which channel): looked up here, never stored by the server.
    const { roles, channels } = useRolesAndChannels(serverId, token, true);
    const [, setRosterTick] = useState(0);
    useEffect(() => subscribeRoster(() => setRosterTick(n => n + 1)), []);
    useEffect(() => { if (token && !peekRoster(serverId)) void refreshRoster(serverId, token).catch(() => undefined); }, [serverId, token]);
    const roster = peekRoster(serverId);
    const runNames: RunNames = useMemo(() => {
        const r = new Map((roles ?? []).map(x => [x.role_id.toLowerCase(), x.name]));
        const c = new Map((channels ?? []).map(x => [x.channel_id.toLowerCase(), x.name]));
        const m = new Map((roster?.members ?? []).map(x => [x.user_id.toLowerCase(), x.nickname || x.username]));
        return { role: id => r.get(id.toLowerCase()) ?? null, channel: id => c.get(id.toLowerCase()) ?? null, member: id => (id ? m.get(id.toLowerCase()) ?? null : null) };
    }, [roles, channels, roster]);
    const runsRef = useRef<RunRow[]>([]);
    useEffect(() => { runsRef.current = runs; }, [runs]);

    const params = useCallback((before?: string) => ({ limit: RUNS_PAGE, ...(automationId ? { automation_id: automationId } : {}), ...(outcome ? { outcome } : {}), ...(before ? { before } : {}) }), [automationId, outcome]);

    const load = useCallback(async (silent: boolean) => {
        if (!token) return;
        const mine = ++seq.current;
        if (!silent) { setPhase('loading'); setRuns([]); }
        try {
            const r = await axios.get<RunsPage>(apiUrl`/servers/${serverId}/automations/runs`, { headers: { Authorization: `Bearer ${token}` }, params: params() });
            if (mine !== seq.current) return;
            if (r.data?.pending_migration) { setPhase('pending'); setRuns([]); return; }
            const first = Array.isArray(r.data?.runs) ? r.data.runs : [];
            setRuns(silent ? mergeFirstRuns(runsRef.current, first) : first);
            if (!silent || runsRef.current.length === 0) setCursor(nextCursor(first));
            if (typeof r.data?.retention_days === 'number') setRetention(r.data.retention_days);
            setPhase('ready');
        } catch { if (mine === seq.current) setPhase('error'); }
    }, [token, serverId, params]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- read when the tab opens or a filter changes
    useEffect(() => { void load(false); }, [load]);
    // A live poke refreshes quietly: new rows first, older pages kept. A filter change already reloads above.
    useEffect(() => { if (refreshKey > 0) void load(true); }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect

    const more = async () => {
        if (!token || !cursor || moreBusy) return;
        setMoreBusy(true);
        try {
            const r = await axios.get<RunsPage>(apiUrl`/servers/${serverId}/automations/runs`, { headers, params: params(cursor) });
            const page = Array.isArray(r.data?.runs) ? r.data.runs : [];
            setRuns(cur => mergeRuns(cur, page));
            setCursor(nextCursor(page));
        } catch (e) { toast.push({ kind: 'error', message: mapAutomationError(e, t('More runs did not load.')).message }); }
        finally { setMoreBusy(false); }
    };

    const filtered = automationId !== ALL || outcome !== ALL;
    // An automation with several triggers says which one started each run ("after someone joined"); a raw kind is never shown.
    const several = new Set(rows.filter(r => (r.trigger_kinds?.length ?? 0) > 1 || (r.automation && automationTriggers(r.automation).length > 1)).map(r => r.id));
    const automationOptions = [{ value: ALL, label: t('All automations') }, ...rows.map(r => ({ value: r.id, label: r.name }))];
    const outcomeOptions = [{ value: ALL, label: t('Any result') }, ...OUTCOMES.map(o => ({ value: o as string, label: OUTCOME_WORD[o] }))];

    return (
        <>
            <div className="mab-filters" data-testid="mab-run-filters">
                <ClSelect<string> ariaLabel={t('Show runs for')} className="mab-fsel" value={automationId} options={automationOptions} onChange={setAutomationId} />
                <ClSelect<string> ariaLabel={t('Show results')} className="mab-fsel" value={outcome} options={outcomeOptions} onChange={setOutcome} />
                {filtered && <button type="button" className="mk-link" onClick={() => { setAutomationId(ALL); setOutcome(ALL); }}>{t('Clear filters')}</button>}
            </div>
            {phase === 'loading' && <Skel />}
            {phase === 'pending' && <State testId="mcm-runs-pending" icon={<History size={20} aria-hidden="true" />} title={t('The run log isn\'t available on this server yet.')} />}
            {phase === 'error' && <State role="alert" testId="mcm-runs-error" icon={<ShieldAlert size={20} aria-hidden="true" />} title={t('The run log did not load.')} action={<ClButton size="sm" variant="ghost" onClick={() => void load(false)}>{t('Try again')}</ClButton>} />}
            {phase === 'ready' && runs.length === 0 && (
                filtered
                    ? <State testId="mcm-runs-empty" icon={<History size={20} aria-hidden="true" />} title={t('Nothing matches those filters.')} body={t('Pick a different automation or result.')} action={<ClButton size="sm" variant="ghost" onClick={() => { setAutomationId(ALL); setOutcome(ALL); }}>{t('Clear filters')}</ClButton>} />
                    : <State testId="mcm-runs-empty" icon={<History size={20} aria-hidden="true" />} title={t('Nothing has run yet.')} body={t('When an automation runs, or would have run in Test only, it shows up here.')} />
            )}
            {phase === 'ready' && runs.length > 0 && (
                <ul className="mcm-list" aria-label={t('Run log')} data-testid="mcm-runs">
                    {runs.map(r => {
                        const line = runSentence(r as RunRowWithDetail, runNames);

                        const started = r.automation_id && several.has(r.automation_id) ? runTriggerWords(r.trigger_kind) : null;
                        return (
                            <li key={r.id} className="mcm-row is-run" data-testid="mcm-run">
                                <div className="mcm-row-main">
                                    <div className="mcm-row-top">
                                        <strong className="mcm-row-name">{runSourceName(r)}</strong>
                                        <span className={`mk-tag is-${outcomeTone(r.outcome)}`}>{OUTCOME_WORD[r.outcome] ?? r.outcome}</span>
                                    </div>
                                    <div className="mcm-row-sum" data-testid="mcm-run-text">{started ? `${line.text.replace(/\.$/, '')} ${started}.` : line.text}{line.why ? ` ${line.why}` : ''}</div>
                                </div>
                                <time className="mcm-when" dateTime={r.at} title={Number.isFinite(Date.parse(r.at)) ? formatFullDateTime(new Date(r.at)) : undefined}>{ageLabel(r.at)}</time>
                            </li>
                        );
                    })}
                </ul>
            )}
            {phase === 'ready' && cursor !== null && <div className="mcm-more"><ClButton size="sm" variant="ghost" loading={moreBusy} onClick={() => void more()}>{t('Show older activity')}</ClButton></div>}
            {phase === 'ready' && runs.length > 0 && cursor === null && <p className="mcm-count">{t('{retention, plural, one {The run log is kept for 1 day.} other {The run log is kept for # days.}}', { retention })}</p>}
            {phase === 'ready' && runs.length === 0 && !filtered && <p className="mcm-count">{t('{retention, plural, one {The run log is kept for 1 day.} other {The run log is kept for # days.}}', { retention })}</p>}
            <p className="mcm-count" data-testid="mcm-audit-note">
                {onOpenAudit ? <>{t('Settings history lives in the audit log.')}{' '}<button type="button" className="mk-link" onClick={onOpenAudit}>{t('Open the audit log')}</button></> : t('Settings history lives in the audit log.')}
            </p>
        </>
    );
};
