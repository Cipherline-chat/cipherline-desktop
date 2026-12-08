import React, { useRef, useState } from 'react';
import { Cloud, Copy, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { ClButton, ClMenu, ClMenuItem, ClToggle } from '../../../cl';
import { rowSummary, testPeriodOver } from '../automationBuilderModel';
import { RUNS_ON_SERVER, STATUS_WORD, isRunning, pausedWhy, statusOf, type AutomationRowView, type Names } from '../automationsModel';
import { t, tDynamic } from '../../../../i18n';

export interface RowActions {
    onTurnOn: (r: AutomationRowView) => void; onBackToTest: (r: AutomationRowView) => void; onToggle: (r: AutomationRowView, next: boolean) => void;
    onEdit: (r: AutomationRowView) => void; onDuplicate: (r: AutomationRowView) => void; onDelete: (r: AutomationRowView) => void;
    onSeeActivity: (r: AutomationRowView) => void;
}

/** Wide enough for "A copy that starts as Test only" on one line. */
const ROW_MENU_WIDTH = 248;

const RowMenu: React.FC<{ row: AutomationRowView; disabled: boolean; a: RowActions }> = ({ row, disabled, a }) => {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLButtonElement>(null);
    const pick = (fn: (r: AutomationRowView) => void) => () => { setOpen(false); fn(row); };
    return (
        <>
            <button ref={ref} type="button" className="mk-iconbtn" aria-label={t('More for {rowName}', { rowName: row.name })} title={t('More')} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(o => !o)}><MoreHorizontal size={16} /></button>
            {/* Its own width: without one a menu is only as wide as its trigger (this 30 px button), so every word broke onto its own line
                and the menu grew taller than the window. The rows scroll inside it when the window is short. */}
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={ref} align="end" label={t('Actions for {rowName}', { rowName: row.name })} focusFirst contentWidth={ROW_MENU_WIDTH}>
                <div className="mk-scroll">
                    <ClMenuItem icon={<Pencil size={14} />} onSelect={pick(a.onEdit)}>{t('Edit')}</ClMenuItem>
                    <ClMenuItem icon={<Copy size={14} />} onSelect={pick(a.onDuplicate)} description={t('A copy that starts as Test only')}>{t('Duplicate')}</ClMenuItem>
                    <ClMenuItem onSelect={pick(a.onSeeActivity)}>{t('See its run log')}</ClMenuItem>
                    <ClMenuItem icon={<Trash2 size={14} />} danger onSelect={pick(a.onDelete)}>{t('Delete…')}</ClMenuItem>
                </div>
            </ClMenu>
        </>
    );
};

/**
 * Yours: the saved automations in words, where each runs, On / Test only / Paused, and the few things you do to one. `readOnly` (a moderator):
 * the same rows with only View and Run log; no switch, no Turn on, no menu.
 */
export const YoursList: React.FC<{ rows: readonly AutomationRowView[]; names: Names; busy: ReadonlySet<string>; rowErr: Record<string, string>; a: RowActions; now?: number; readOnly?: boolean }> = ({ rows, names, busy, rowErr, a, now, readOnly = false }) => (
    <ul className="mcm-list" aria-label={t('Your automations')} data-testid="mcm-yours">
        {rows.map(r => {
            const st = statusOf(r);
            const why = pausedWhy(r.paused_reason, readOnly);
            const off = busy.has(r.id);
            return (
                <li key={r.id} className="mcm-row" data-testid="mcm-row">
                    <div className="mcm-row-main">
                        <div className="mcm-row-top">
                            <strong className="mcm-row-name" title={r.name}>{r.name}</strong>
                            <span className={`mk-tag is-${st === 'on' ? 'on' : st === 'test' ? 'test' : st === 'paused' ? 'attention' : 'off'}`}>{STATUS_WORD[st]}</span>
                        </div>
                        <div className="mcm-row-sum">{rowSummary(r.automation, names)}</div>
                        <div className="mcm-row-meta">
                            <span className="mcm-runs"><Cloud size={13} aria-hidden="true" /> {tDynamic(RUNS_ON_SERVER)}</span>
                            {typeof r.runs_7d === 'number' && <span>{t('{runs_7d, plural, one {# run in 7 days} other {# runs in 7 days}}', { runs_7d: r.runs_7d })}</span>}
                        </div>
                        {!readOnly && st === 'test' && testPeriodOver(r.updated_at, now) && <div className="mcm-row-why" data-testid="mab-test-over">{t('It has been in Test only for over a day. Look at the Run log, then turn it on if it did what you expected.')}</div>}
                        {why && <div className="mcm-row-why">{why}</div>}
                        {rowErr[r.id] && <div className="mcm-err" role="alert" data-testid="mcm-row-err">{rowErr[r.id]}</div>}
                    </div>
                    {readOnly ? (
                        <div className="mcm-row-ctl" data-testid="mcm-row-viewonly">
                            <button type="button" className="mk-link" aria-label={t('View {rName}', { rName: r.name })} onClick={() => a.onEdit(r)}>{t('View')}</button>
                            <button type="button" className="mk-link" aria-label={t('Run log for {rName}', { rName: r.name })} onClick={() => a.onSeeActivity(r)}>{t('Run log')}</button>
                        </div>
                    ) : (
                    <div className="mcm-row-ctl">
                        {st === 'test' && <ClButton size="sm" variant="primary" disabled={off} onClick={() => a.onTurnOn(r)}>{t('Turn on')}</ClButton>}
                        {st === 'on' && <button type="button" className="mk-link" disabled={off} onClick={() => a.onBackToTest(r)}>{t('Back to test only')}</button>}
                        <button type="button" className="mk-link" disabled={off} aria-label={t('Edit {rName}', { rName: r.name })} onClick={() => a.onEdit(r)}>{t('Edit')}</button>
                        <ClToggle checked={isRunning(r)} disabled={off} onChange={v => a.onToggle(r, v)} aria-label={(isRunning(r) ? t('{rName}: running, tap to pause', { rName: r.name }) : t('{rName}: paused, tap to turn on', { rName: r.name }))} />
                        <RowMenu row={r} disabled={off} a={a} />
                    </div>
                    )}
                </li>
            );
        })}
    </ul>
);
