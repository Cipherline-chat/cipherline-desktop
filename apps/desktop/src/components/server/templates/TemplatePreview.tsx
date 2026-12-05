import React from 'react';
import { Hash, Lock, Volume2, Shield, ListChecks, Filter, Sparkles, Users, Server as ServerIcon, Info } from 'lucide-react';
import { summarizeBlueprint, roleSummary, type BlueprintV1 } from '@cipherline/shared';
import '../../../styles/templates.css';

/**
 * What a template (or a setup file) will set up, in plain language (plan 5.3): the channel tree and roles on the left; "What's set up for you" on the right
 * (protection in one sentence, the rules, what each filter does, what runs where). Everything comes from the shared summariser so the words match every other
 * surface. "Show details" folds open the exact permissions per role. Read-only: nothing here changes anything.
 */
export const TemplatePreview: React.FC<{ blueprint: BlueprintV1 }> = ({ blueprint }) => {
    const s = summarizeBlueprint(blueprint);
    const roles = [...(blueprint.structure?.roles ?? [])].sort((a, b) => b.position - a.position);
    return (
        <div className="tpl-preview" data-testid="tpl-preview">
            <div className="tpl-pane">
                <section className="tpl-box" aria-label="Channels">
                    <div className="tpl-box-title"><ServerIcon size={13} aria-hidden="true" /> Channels</div>
                    <div className="tpl-tree">
                        {s.groups.map((g) => (
                            <div key={g.name ?? 'loose'}>
                                {g.name && <div className="tpl-cat">{g.private && <Lock size={11} aria-label="Private" />}{g.name}</div>}
                                {g.channels.map((c) => (
                                    <div className="tpl-ch" key={c.name}>
                                        {c.kind === 'huddle' ? <Volume2 size={14} aria-hidden="true" /> : c.private ? <Lock size={14} aria-hidden="true" /> : <Hash size={14} aria-hidden="true" />}
                                        <span className="tpl-ch-name">{c.name}</span>
                                        {c.note && <span className="tpl-ch-note">{c.note}</span>}
                                    </div>
                                ))}
                            </div>
                        ))}
                    </div>
                </section>
                {roles.length > 0 && (
                    <section className="tpl-box" aria-label="Roles">
                        <div className="tpl-box-title"><Users size={13} aria-hidden="true" /> Roles</div>
                        <div className="tpl-roles">
                            {s.roles.map((r) => (
                                <div className="tpl-role" key={r.name}>
                                    <span className="tpl-role-dot" style={r.color ? { background: r.color } : undefined} aria-hidden="true" />
                                    <span><span className="tpl-role-name">{r.name}</span><span className="tpl-role-plain"> {r.plain}</span></span>
                                </div>
                            ))}
                        </div>
                        <details className="tpl-fold" style={{ marginTop: 8 }}>
                            <summary>Show details</summary>
                            {roles.map((r) => <div className="tpl-perm-row" key={r.ref}><b>{r.name}</b>: {r.permissions.length ? r.permissions.map((p) => p.toLowerCase().replace(/_/g, ' ')).join(', ') : 'no extra permissions'} <span style={{ opacity: .7 }}>({roleSummary(r.permissions)})</span></div>)}
                        </details>
                    </section>
                )}
            </div>
            <div className="tpl-pane">
                <section className="tpl-box" aria-label="What’s set up for you">
                    <div className="tpl-box-title"><Shield size={13} aria-hidden="true" /> What’s set up for you</div>
                    <div className="tpl-sentence"><strong>{s.protection.label}.</strong> {s.protection.sentence}</div>
                    {s.protection.extras.length > 0 && <ul className="tpl-list">{s.protection.extras.map((x) => <li key={x}>{x}</li>)}</ul>}
                </section>
                {s.rules.length > 0 && (
                    <section className="tpl-box" aria-label="Server rules">
                        <div className="tpl-box-title"><ListChecks size={13} aria-hidden="true" /> Server rules</div>
                        <ul className="tpl-list">{s.rules.map((r) => <li key={r}>{r}</li>)}</ul>
                    </section>
                )}
                {s.filters.length > 0 && (
                    <section className="tpl-box" aria-label="Message filters">
                        <div className="tpl-box-title"><Filter size={13} aria-hidden="true" /> Message filters <span className="tpl-where">On members’ devices</span></div>
                        <ul className="tpl-list">
                            {s.filters.map((f) => <li key={f.label}><span><strong style={{ color: 'var(--cl-text)' }}>{f.label}</strong>{f.testOnly ? ' (test mode first)' : ''}. {f.sentence}</span></li>)}
                        </ul>
                    </section>
                )}
                {s.steps.length > 0 && (
                    <section className="tpl-box" aria-label="Welcome, roles and automations">
                        <div className="tpl-box-title"><Sparkles size={13} aria-hidden="true" /> Welcome and roles</div>
                        <ul className="tpl-list">{s.steps.filter((x) => x.runsOn === 'server').map((x) => <li key={x.label}>{x.label}</li>)}</ul>
                        <div className="tpl-note" style={{ marginTop: 8 }}>These run on Cipherline’s servers, using only roles and join events, never message text.</div>
                    </section>
                )}
                <div className="tpl-note" style={{ display: 'flex', gap: 7, alignItems: 'flex-start' }}><Info size={14} style={{ flex: 'none', marginTop: 2 }} aria-hidden="true" /><span>{s.notes.join(' ')}</span></div>
            </div>
        </div>
    );
};

export default TemplatePreview;
