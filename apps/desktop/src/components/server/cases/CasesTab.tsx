import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Search, ScrollText, ShieldAlert } from 'lucide-react';
import { ClButton, ClCheckbox, ClFilterMenu, ClSearch } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { MOD_CASE_EVENT } from '../../../utils/modEvents';
import { ageLabel } from '../../../utils/modReports';
import { formatFullDateTime } from '../../../utils/a11y/timeFormat';
import { KitNote } from '../kit/ModKit';
import { CaseDetail } from './CaseDetail';
import {
    ACTION_FILTER_OPTIONS, EMPTY_FILTERS, STATUS_FILTER_OPTIONS, STATUS_WORD, actionLabel, actionTone, caseActor, canClose, closableNumbers, closeSummary, filtersToParams,
    hasFilters, mapCaseError, memberName, mergeFirstPage, reasonLine, shownStatus, type AutoFilter, type CaseFilters, type CasesPage, type ModCase,
} from './casesModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-cases.css';
import * as i18n from '../../../i18n';

export interface CasesTabProps {
    serverId: string;
    token: string | null;
    myPermissions: bigint;
    isOwner: boolean;
    /** Open this case's detail on mount (a deep link: "open case 12"). */
    initialCaseNumber?: number | null;
}

type Phase = 'loading' | 'ready' | 'error' | 'forbidden' | 'pending';
const DONE_BY: ReadonlyArray<{ value: AutoFilter; label: string }> = [{ value: 'auto', get label() { return i18n.t('Automatic'); } }, { value: 'manual', get label() { return i18n.t('A moderator'); } }];

const Skeleton: React.FC = () => (
    <ul className="mc-skel" aria-hidden="true" data-testid="mc-skeleton">
        {[0, 1, 2, 3, 4, 5].map(i => <li key={i}><span className="mc-skel-n" /><span className="mc-skel-lines"><span /><span /></span><span className="mc-skel-tag" /></li>)}
    </ul>
);

/**
 * Cases: every moderation action on this server as a numbered case (warn, timeout, kick, ban, softban, unban), newest
 * first, with search, filters, a detail window and a mass "close" for handled ones. Live: a `server:case` poke refreshes
 * the list. Reasons are PUBLIC (the member sees them) and cases keep no notes and no evidence.
 */
export const CasesTab: React.FC<CasesTabProps> = ({ serverId, token, myPermissions, isOwner, initialCaseNumber = null }) => {
    const toast = useToast();
    const [qInput, setQInput] = useState('');
    const [filters, setFilters] = useState<CaseFilters>(EMPTY_FILTERS);
    const [rows, setRows] = useState<ModCase[]>([]);
    const [next, setNext] = useState<number | null>(null);
    const [phase, setPhase] = useState<Phase>('loading');
    const [more, setMore] = useState(false);
    const [sel, setSel] = useState<Set<number>>(new Set());
    const [open, setOpen] = useState<number | null>(initialCaseNumber);
    const [tick, setTick] = useState(0);
    const [closing, setClosing] = useState(false);
    const seq = useRef(0);
    const rowsRef = useRef<ModCase[]>([]);
    useEffect(() => { rowsRef.current = rows; }, [rows]);
    const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);

    useEffect(() => { if (initialCaseNumber) setOpen(initialCaseNumber); }, [initialCaseNumber]);

    // The search box feeds the filter after a short pause.
    useEffect(() => {
        const t = setTimeout(() => setFilters(f => (f.q === qInput ? f : { ...f, q: qInput })), 250);
        return () => clearTimeout(t);
    }, [qInput]);

    const fail = (e: unknown) => {
        const err = mapCaseError(e);
        setPhase(err.kind === 'forbidden' ? 'forbidden' : err.kind === 'pending' ? 'pending' : 'error');
    };

    const loadFirst = useCallback(async (silent: boolean) => {
        if (!token) return;
        const mine = ++seq.current;
        if (!silent) { setPhase('loading'); setRows([]); setSel(new Set()); }
        try {
            const r = await axios.get<CasesPage>(apiUrl`/servers/${serverId}/cases`, { headers, params: filtersToParams(filters) });
            if (mine !== seq.current) return;
            if (r.data?.pending_migration) { setPhase('pending'); setRows([]); return; }
            const first = Array.isArray(r.data?.cases) ? r.data.cases : [];
            setRows(silent ? mergeFirstPage(rowsRef.current, first) : first);
            // A silent refresh keeps the cursor of what is already loaded.
            if (!silent || rowsRef.current.length === 0) setNext(r.data?.next_before ?? null);
            setPhase('ready');
        } catch (e) { if (mine === seq.current) fail(e); }
    }, [token, serverId, headers, filters]);

    useEffect(() => { void loadFirst(false); }, [loadFirst]);
    const reloadSilently = useCallback(() => { setTick(t => t + 1); void loadFirst(true); }, [loadFirst]);

    // A moderation action anywhere on this server pokes `server:case`: refetch (never poll).
    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (d?.server_id === serverId) reloadSilently();
        };
        window.addEventListener(MOD_CASE_EVENT, h);
        return () => window.removeEventListener(MOD_CASE_EVENT, h);
    }, [serverId, reloadSilently]);

    const loadMore = async () => {
        if (!token || next === null || more) return;
        setMore(true);
        try {
            const r = await axios.get<CasesPage>(apiUrl`/servers/${serverId}/cases`, { headers, params: filtersToParams(filters, { before: next }) });
            const page = Array.isArray(r.data?.cases) ? r.data.cases : [];
            setRows(cur => [...cur, ...page.filter(c => !cur.some(x => x.case_number === c.case_number))]);
            setNext(r.data?.next_before ?? null);
        } catch (e) { toast.push({ kind: 'error', message: mapCaseError(e, i18n.t('More cases did not load.')).message }); }
        finally { setMore(false); }
    };

    const set = (patch: Partial<CaseFilters>) => setFilters(f => ({ ...f, ...patch }));
    const clear = () => { setQInput(''); setFilters(EMPTY_FILTERS); };
    const closable = useMemo(() => rows.filter(canClose), [rows]);
    const picked = closableNumbers(rows, sel);
    const allPicked = closable.length > 0 && closable.every(c => sel.has(c.case_number));
    const toggle = (n: number) => setSel(s => { const x = new Set(s); if (x.has(n)) x.delete(n); else x.add(n); return x; });

    const closeSelected = async () => {
        if (!token || closing || picked.length === 0) return;
        setClosing(true);
        try {
            const r = await axios.post(apiUrl`/servers/${serverId}/cases/close`, { case_numbers: picked }, { headers });
            const s = closeSummary(Array.isArray(r.data?.results) ? r.data.results : [], picked.length);
            toast.push({ kind: s.clean ? 'success' : 'info', message: s.message });
            setSel(new Set());
            reloadSilently();
        } catch (e) { toast.push({ kind: 'error', message: mapCaseError(e).message }); }
        finally { setClosing(false); }
    };

    const filtered = hasFilters(filters);
    const statusValue = filters.status ? [filters.status] : [];
    return (
        <div className="mc" data-testid="mc">
            <div className="mc-bar">
                <ClSearch icon={<Search size={15} aria-hidden="true" />} value={qInput} onChange={e => setQInput(e.target.value)} placeholder={i18n.t('Search a case number, a reason or a member')} aria-label={i18n.t('Search cases')} className="mc-search" />
                <div className="mc-pills">
                    <ClFilterMenu label={i18n.t('Action')} options={ACTION_FILTER_OPTIONS} value={filters.action ? [filters.action] : []} onChange={v => set({ action: v[0] ?? '' })} clearLabel="Any action" searchable={false} />
                    <ClFilterMenu label={i18n.t('Status')} options={STATUS_FILTER_OPTIONS} value={statusValue} onChange={v => set({ status: v[0] ?? '' })} clearLabel="Any status" searchable={false} />
                    <ClFilterMenu label={i18n.t('Done by')} options={DONE_BY} value={filters.automatic === 'any' ? [] : [filters.automatic]} onChange={v => set({ automatic: (v[0] as AutoFilter | undefined) ?? 'any' })} clearLabel="Anyone" searchable={false} />
                    {filtered && <button type="button" className="mk-link" onClick={clear}>{i18n.t('Clear filters')}</button>}
                </div>
            </div>
            <p className="mc-public" data-testid="mc-public">{i18n.t('Reasons on a case are public: the member sees them. Cases keep no private notes and no evidence.')}</p>

            {picked.length > 0 && (
                <div className="mc-bulk" role="region" aria-label={i18n.t('Selected cases')} data-testid="mc-bulk">
                    <span>{i18n.t('{count} selected', { count: picked.length })}</span>
                    <ClButton size="sm" variant="primary" loading={closing} onClick={() => void closeSelected()}>{i18n.t('{count, plural, one {Close # case} other {Close # cases}}', { count: picked.length })}</ClButton>
                    <button type="button" className="mk-link" onClick={() => setSel(new Set())}>{i18n.t('Clear')}</button>
                </div>
            )}

            {phase === 'loading' && <Skeleton />}
            {phase === 'forbidden' && <div className="mc-state" role="alert"><ShieldAlert size={20} aria-hidden="true" /><p>{i18n.t('You can\'t view cases on this server. They are visible to moderators.')}</p></div>}
            {phase === 'pending' && <div className="mc-state" role="status" data-testid="mc-pending"><ScrollText size={20} aria-hidden="true" /><p>{i18n.t('Cases aren\'t available on this server yet.')}</p><span>{i18n.t('Moderation still works. Actions are recorded once the server is updated.')}</span></div>}
            {phase === 'error' && <div className="mc-state" role="alert" data-testid="mc-error"><ShieldAlert size={20} aria-hidden="true" /><p>{i18n.t('Cases did not load.')}</p><ClButton size="sm" variant="ghost" onClick={() => void loadFirst(false)}>{i18n.t('Try again')}</ClButton></div>}
            {phase === 'ready' && rows.length === 0 && (
                <div className="mc-state" data-testid="mc-empty"><ScrollText size={20} aria-hidden="true" />
                    <p>{(filtered ? i18n.t('No cases match.') : i18n.t('No cases yet.'))}</p>
                    <span>{(filtered ? i18n.t('Try fewer filters.') : i18n.t('When a moderator warns, times out, kicks or bans someone, it shows up here.'))}</span>
                    {filtered && <ClButton size="sm" variant="ghost" onClick={clear}>{i18n.t('Clear filters')}</ClButton>}
                </div>
            )}
            {phase === 'ready' && rows.length > 0 && (
                <div className="mc-table" role="table" aria-label={i18n.t('Cases')}>
                    <div className="mc-head" role="row">
                        <span className="mc-c-chk" role="columnheader">{closable.length > 0 && <ClCheckbox checked={allPicked} onChange={v => setSel(v ? new Set(closable.map(c => c.case_number)) : new Set())} label={<span className="sr-only">{i18n.t('Select all closable cases')}</span>} />}</span>
                        <span className="mc-c-n" role="columnheader">#</span>
                        <span className="mc-c-who" role="columnheader">{i18n.t('Member and reason')}</span>
                        <span className="mc-c-act" role="columnheader">{i18n.t('Action')}</span>
                        <span className="mc-c-st" role="columnheader">{i18n.t('Status')}</span>
                        <span className="mc-c-when" role="columnheader">{i18n.t('When')}</span>
                    </div>
                    <ul className="mc-rows">
                        {rows.map(c => {
                            const st = shownStatus(c);
                            const can = canClose(c);
                            return (
                                <li key={c.case_number} className={`mc-row${sel.has(c.case_number) ? ' is-picked' : ''}`} role="row" data-testid="mc-row">
                                    <span className="mc-c-chk" role="cell">{can && <ClCheckbox checked={sel.has(c.case_number)} onChange={() => toggle(c.case_number)} label={<span className="sr-only">{i18n.t('Select case {case_number}', { case_number: c.case_number })}</span>} />}</span>
                                    <button type="button" className="mc-rowbtn" onClick={() => setOpen(c.case_number)} aria-label={i18n.t('Open case {case_number}', { case_number: c.case_number })}>
                                        <span className="mc-c-n mc-num">#{c.case_number}</span>
                                        <span className="mc-c-who mc-who"><strong>{memberName(c)}</strong><span className={c.reason ? 'mc-reason' : 'mc-reason is-none'}>{reasonLine(c)}</span><span className="mc-by">{i18n.t('by {c}', { c: caseActor(c) })}</span></span>
                                        <span className="mc-c-act"><span className={`mc-tag is-${actionTone(c.action)}`}>{actionLabel(c)}</span></span>
                                        <span className="mc-c-st"><span className={`mc-st is-${st}`}>{STATUS_WORD[st]}</span></span>
                                        <span className="mc-c-when mc-when" title={Number.isFinite(Date.parse(c.created_at)) ? formatFullDateTime(new Date(c.created_at)) : undefined}>{ageLabel(c.created_at)}</span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                    {next !== null && <div className="mc-more"><ClButton size="sm" variant="ghost" loading={more} onClick={() => void loadMore()}>{i18n.t('Show older cases')}</ClButton></div>}
                </div>
            )}
            {phase === 'ready' && rows.length > 0 && next === null && <KitNote tone="info">{i18n.t('That is every case that matches. Cases are kept for a year after they end.')}</KitNote>}

            {open !== null && (
                <CaseDetail
                    serverId={serverId} token={token} caseNumber={open} myPermissions={myPermissions} isOwner={isOwner} liveTick={tick}
                    onClose={() => setOpen(null)} onOpenCase={n => setOpen(n)} onChanged={reloadSilently}
                />
            )}
        </div>
    );
};

export default CasesTab;
