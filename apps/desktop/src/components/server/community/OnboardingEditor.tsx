import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useUnsavedReport } from '../../../hooks/useUnsavedChangesGuard';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { ClButton, ClInput, ClToggle } from '../../cl';
import type { OnboardingQuestion } from '@cipherline/shared';
import { KitNote, SettingRow } from '../kit/ModKit';
import { RolePicker, StaffRoleWarning } from './communityParts';
import { grantableRoles, type RoleLite } from './automationsModel';
import {
    LABEL_MAX, MAX_OPTIONS_PER_QUESTION, MAX_QUESTIONS, TITLE_MAX, addAnswer, addQuestion, draftFrom, moveQuestion, onboardingProblems, patchAnswer, patchQuestion,
    removeAnswer, removeQuestion, type DraftQuestion,
} from './onboardingModel';
import '../../../styles/mod-kit.css';
import '../../../styles/mod-community.css';
import '../../../styles/mod-build3b.css';
import { t } from '../../../i18n';

export interface OnboardingEditorProps {
    enabled: boolean;
    questions: readonly OnboardingQuestion[];
    roles: readonly RoleLite[];
    saving: boolean;
    error?: string;
    /** Save the whole section. Resolves true when the server accepted it. */
    onSave: (enabled: boolean, questions: DraftQuestion[]) => Promise<boolean>;
    onClose: () => void;
}

/**
 * Onboarding questions editor (SPEC 5.13): a few questions, each with answers that can hand out roles. Nothing is saved until Save; the server checks the
 * roles again (none powerful, none above you). Members answer in a card the first time they open the server (OnboardingFlow).
 */
export const OnboardingEditor: React.FC<OnboardingEditorProps> = ({ enabled, questions, roles, saving, error, onSave, onClose }) => {
    const [qs, setQs] = useState<DraftQuestion[]>(() => draftFrom({ questions: [...questions] }));
    const [on, setOn] = useState(enabled || questions.length === 0);
    const [tried, setTried] = useState(false);
    const pickable = useMemo(() => grantableRoles([...roles]), [roles]);
    // Re-sync when the server's copy really changes under the editor, but only while nothing is typed: a failed save reloads the settings (a new array
    // with the same content), and that must never wipe what the manager wrote.
    const synced = useRef({ key: JSON.stringify({ enabled, questions }), qs, on });
    useEffect(() => {
        const key = JSON.stringify({ enabled, questions });
        if (key === synced.current.key) return;
        const untouched = JSON.stringify({ on, qs }) === JSON.stringify({ on: synced.current.on, qs: synced.current.qs });
        const nextQs = draftFrom({ questions: [...questions] });
        const nextOn = enabled || questions.length === 0;
        synced.current = { key, qs: nextQs, on: nextOn };
        if (!untouched) return;
        setQs(nextQs); setOn(nextOn);
    }, [questions, enabled, qs, on]);

    const problems = useMemo(() => onboardingProblems(qs, roles, on), [qs, roles, on]);
    const nameOf = (id: string) => roles.find(r => r.role_id.toLowerCase() === id.toLowerCase())?.name ?? 'a deleted role';
    const dirty = JSON.stringify({ enabled: on, qs }) !== JSON.stringify({ enabled, qs: draftFrom({ questions: [...questions] }) });
    useUnsavedReport(dirty, { label: t('Onboarding questions') });

    const save = async () => {
        setTried(true);
        if (problems.length || saving) return;
        if (await onSave(on, qs)) onClose();
    };

    return (
        <div className="mcb" data-testid="ob-editor">
            <p className="mcm-hint">{t('New members see these when they open the server. Each answer can give a role. Up to {MAX_QUESTIONS} questions.', { MAX_QUESTIONS })}</p>
            {qs.length === 0 && <div className="mcm-state is-slim" data-testid="ob-empty"><p>{t('No questions yet.')}</p></div>}
            <ul className="mcm-list" aria-label={t('Onboarding questions')} style={{ gap: 12 }}>
                {qs.map((q, i) => (
                    <li key={q.id} className="mcb-q" data-testid="ob-question">
                        <div className="mcb-q-head">
                            <ClInput aria-label={t('Question {value}', { value: i + 1 })} value={q.title} maxLength={TITLE_MAX} placeholder={t('What do you like to play?')} error={tried && !q.title.trim()}
                                onChange={e => setQs(x => patchQuestion(x, q.id, { title: e.target.value }))} />
                            <button type="button" className="mk-iconbtn" aria-label={t('Move question {value} up', { value: i + 1 })} disabled={i === 0} onClick={() => setQs(x => moveQuestion(x, q.id, -1))}><ArrowUp size={15} /></button>
                            <button type="button" className="mk-iconbtn" aria-label={t('Move question {value} down', { value: i + 1 })} disabled={i === qs.length - 1} onClick={() => setQs(x => moveQuestion(x, q.id, 1))}><ArrowDown size={15} /></button>
                            <button type="button" className="mk-iconbtn" aria-label={t('Delete question {value}', { value: i + 1 })} onClick={() => setQs(x => removeQuestion(x, q.id))}><Trash2 size={15} /></button>
                        </div>
                        <div className="mcb-block-row">
                            <label className="mcm-inline"><ClToggle checked={q.multiple} onChange={v => setQs(x => patchQuestion(x, q.id, { multiple: v }))} aria-label={t('Question {value}: members can pick several', { value: i + 1 })} /> <span>{t('Pick several')}</span></label>
                            <label className="mcm-inline"><ClToggle checked={q.required} onChange={v => setQs(x => patchQuestion(x, q.id, { required: v }))} aria-label={t('Question {value}: required', { value: i + 1 })} /> <span>{t('Required')}</span></label>
                        </div>
                        <div role="group" aria-label={t('Answers to question {value}', { value: i + 1 })} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {q.options.map((o, j) => (
                                <div key={o.id} className="mcb-ans" data-testid="ob-answer">
                                    <ClInput aria-label={t('Answer {value} of question {value2}', { value: j + 1, value2: i + 1 })} value={o.label} maxLength={LABEL_MAX} placeholder={t('Answer')}
                                        onChange={e => setQs(x => patchAnswer(x, q.id, o.id, { label: e.target.value }))} />
                                    <RolePicker roles={pickable} value={o.role_ids} max={5} label={t('Roles for answer {value} of question {value2}', { value: j + 1, value2: i + 1 })} emptyHint="No role can be handed out automatically yet." gives
                                        onChange={ids => setQs(x => patchAnswer(x, q.id, o.id, { role_ids: ids }))} />
                                    <button type="button" className="mk-iconbtn" aria-label={t('Remove answer {value} of question {value2}', { value: j + 1, value2: i + 1 })} disabled={q.options.length <= 1} onClick={() => setQs(x => removeAnswer(x, q.id, o.id))}><Trash2 size={15} /></button>
                                </div>
                            ))}
                        </div>
                        <StaffRoleWarning roles={pickable} ids={q.options.flatMap(o => o.role_ids)} where={t('Anyone who picks that answer gets those powers. Use a moderator role only if you mean to.')} />
                        <div className="mcb-actions" style={{ justifyContent: 'space-between' }}>
                            <span className="mcb-mini">{(q.options.some(o => o.role_ids.length) ? (new Set(q.options.flatMap(o => o.role_ids)).size > 3 ? t('{count} of {MAX_OPTIONS_PER_QUESTION} answers. Gives {nameOf} and more.', { count: q.options.length, MAX_OPTIONS_PER_QUESTION, nameOf: [...new Set(q.options.flatMap(o => o.role_ids))].map(nameOf).slice(0, 3).join(', ') }) : t('{count} of {MAX_OPTIONS_PER_QUESTION} answers. Gives {nameOf}.', { count: q.options.length, MAX_OPTIONS_PER_QUESTION, nameOf: [...new Set(q.options.flatMap(o => o.role_ids))].map(nameOf).slice(0, 3).join(', ') })) : t('{count} of {MAX_OPTIONS_PER_QUESTION} answers. No roles given yet.', { count: q.options.length, MAX_OPTIONS_PER_QUESTION }))}</span>
                            <ClButton size="sm" variant="ghost" disabled={q.options.length >= MAX_OPTIONS_PER_QUESTION} onClick={() => setQs(x => addAnswer(x, q.id))}><Plus size={14} aria-hidden="true" /> {' '}{t('Add an answer')}</ClButton>
                        </div>
                    </li>
                ))}
            </ul>
            <div className="mcb-actions" style={{ justifyContent: 'flex-start' }}>
                <ClButton size="sm" variant="ghost" disabled={qs.length >= MAX_QUESTIONS} onClick={() => setQs(x => addQuestion(x))} data-testid="ob-add"><Plus size={14} aria-hidden="true" /> {' '}{t('Add a question')}</ClButton>
            </div>
            <SettingRow label={t('Ask new members')} hint={t('Off keeps the questions but nobody is asked. Members who already answered are not asked again unless you change the questions.')}>
                <ClToggle checked={on} onChange={setOn} aria-label={t('Ask new members these questions')} />
            </SettingRow>
            <KitNote tone="info">{t('Roles with powerful permissions are never handed out this way.')}</KitNote>
            {tried && problems.length > 0 && <ul className="mcb-problems" role="alert" data-testid="ob-problems">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
            <div className="mcb-actions">
                {error && <span className="mcm-err" role="alert" data-testid="ob-error">{error}</span>}
                <ClButton size="sm" variant="ghost" onClick={onClose}>{t('Cancel')}</ClButton>
                <ClButton size="sm" variant="primary" loading={saving} disabled={saving || !dirty} onClick={() => void save()} data-testid="ob-save">{t('Save questions')}</ClButton>
            </div>
        </div>
    );
};

export default OnboardingEditor;
