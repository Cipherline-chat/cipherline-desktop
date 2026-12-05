import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { Resolution } from '@cipherline/shared';
import { reviewSummary, type ConflictRow, type ReviewModel, type ReviewRow } from '../../../utils/blueprint/templateApplyModel';
import '../../../styles/templates.css';

const Rows: React.FC<{ rows: ReviewRow[]; kind: 'add' | 'change' | 'red' | 'device'; mark: string }> = ({ rows, kind, mark }) => (
    <div className="tpl-rows" role="list">
        {rows.map((r) => (
            <div className={`tpl-row${r.red ? ' tpl-row--red' : ''}`} role="listitem" key={r.key}>
                <span className="tpl-row-mark" data-k={kind} aria-hidden="true">{mark}</span>
                <span className="tpl-row-text">{r.text}{r.detail && <span className="tpl-row-detail">{r.detail}</span>}</span>
            </div>
        ))}
    </div>
);

const Conflict: React.FC<{ c: ConflictRow; onChoose: (ref: string, r: Resolution) => void }> = ({ c, onChoose }) => (
    <div className="tpl-conflict" data-testid={`tpl-conflict-${c.ref}`}>
        <div className="tpl-conflict-msg">{c.message}</div>
        {c.lines.length > 0 && <div className="tpl-conflict-lines">{c.lines.join(' · ')}</div>}
        {c.ambiguous
            ? <div className="tpl-note">It was left alone, because there is more than one with that name. Rename one of them and review again.</div>
            : (
                <div className="tpl-choice" role="group" aria-label={`What to do about ${c.name}`}>
                    <button type="button" aria-pressed={c.resolution === 'keep_mine'} onClick={() => onChoose(c.ref, 'keep_mine')}>Keep yours</button>
                    <button type="button" aria-pressed={c.resolution === 'use_template'} onClick={() => onChoose(c.ref, 'use_template')}>Use the template’s</button>
                </div>
            )}
    </div>
);

/**
 * The review sheet (plan 5.4 and the moderation UX spec): what will be added, what will change (before → after), what you have to decide ("A role named Mods
 * already exists with different permissions: Keep yours / Use the template’s"), red rows for anything that would WEAKEN protection, what this device does
 * afterwards, and a collapsed "Not in this template, left as they are". Nothing here is ever deleted, and the sheet says so.
 */
export const TemplateDiffReview: React.FC<{
    model: ReviewModel;
    safetyMerge: 'keep_stronger' | 'use_template';
    hasSafetyChange: boolean;
    onMerge: (m: 'keep_stronger' | 'use_template') => void;
    onChoose: (ref: string, r: Resolution) => void;
    warnings: string[];
    notice?: string | null;
}> = ({ model, safetyMerge, hasSafetyChange, onMerge, onChoose, warnings, notice }) => (
    <div data-testid="tpl-review">
        <div className="tpl-note" role="status" style={{ marginBottom: 10 }}><b>{reviewSummary(model)}.</b> Nothing is deleted, and you can undo this for 7 days.</div>
        {notice && <div className="tpl-note" role="status" style={{ marginBottom: 10, color: 'var(--cl-glow-text, var(--cl-glow))' }}>{notice}</div>}
        {model.blocked.length > 0 && (
            <>
                <div className="tpl-group-title"><AlertTriangle size={12} aria-hidden="true" /> Can’t be applied</div>
                <ul className="tpl-problems" data-testid="tpl-blocked">{model.blocked.map((b) => <li key={b.key}>{b.text}</li>)}</ul>
            </>
        )}
        {model.conflicts.length > 0 && (
            <>
                <div className="tpl-group-title">Needs your decision <b>{model.conflicts.length}</b></div>
                {model.conflicts.map((c) => <Conflict key={c.ref} c={c} onChoose={onChoose} />)}
            </>
        )}
        {model.red.length > 0 && (
            <>
                <div className="tpl-group-title">Makes your server less protected <b>{model.red.length}</b></div>
                <Rows rows={model.red} kind="red" mark="!" />
            </>
        )}
        {model.adds.length > 0 && (
            <>
                <div className="tpl-group-title">Will be added <b>{model.adds.length}</b></div>
                <Rows rows={model.adds} kind="add" mark="+" />
            </>
        )}
        {model.changes.length > 0 && (
            <>
                <div className="tpl-group-title">Will change <b>{model.changes.length}</b></div>
                <Rows rows={model.changes} kind="change" mark="~" />
            </>
        )}
        {hasSafetyChange && (
            <div style={{ marginTop: 12 }} role="group" aria-label="How to merge protection">
                <div className="tpl-group-title">Protection</div>
                <div className="tpl-choice">
                    <button type="button" aria-pressed={safetyMerge === 'keep_stronger'} onClick={() => onMerge('keep_stronger')}>Keep whichever is stronger</button>
                    <button type="button" aria-pressed={safetyMerge === 'use_template'} onClick={() => onMerge('use_template')}>Use the template’s settings</button>
                </div>
                <div className="tpl-note" style={{ marginTop: 6 }}>{safetyMerge === 'keep_stronger' ? 'Applying a template never makes your server less protected.' : 'Anything weaker than today is marked in red above.'}</div>
            </div>
        )}
        {model.device.length > 0 && (
            <>
                <div className="tpl-group-title">This device does next <b>{model.device.length}</b></div>
                <Rows rows={model.device} kind="device" mark="›" />
            </>
        )}
        {warnings.map((w) => <div className="tpl-note" key={w} style={{ marginTop: 10 }}>{w}</div>)}
        {model.nothingToDo && model.conflicts.length === 0 && model.blocked.length === 0 && <div className="tpl-empty" style={{ marginTop: 10 }}>Your server already has everything in this setup. There is nothing to apply.</div>}
        {model.left.length > 0 && (
            <details className="tpl-left" style={{ marginTop: 12 }}>
                <summary>Not in this template, left as they are ({model.left.length})</summary>
                <div className="tpl-left-list">{model.left.slice(0, 40).map((l) => `${l.kind === 'channel' ? '#' : ''}${l.name}`).join(', ')}{model.left.length > 40 ? `, and ${model.left.length - 40} more` : ''}</div>
            </details>
        )}
    </div>
);

export default TemplateDiffReview;
