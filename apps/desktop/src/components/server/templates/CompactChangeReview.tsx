import React, { useId, useMemo, useState } from 'react';
import {
    AlertTriangle, Check, ChevronRight, Filter, Folder, Hash, HelpCircle, ListChecks, Loader2, Server, Settings2, Shield, ShieldCheck, Smartphone, Sparkles, Trash2, User, Users,
    Volume2, Zap, DoorOpen, Gavel, LayoutList, CornerDownRight, ChevronDown,
} from 'lucide-react';
import type { DividerStyle, Resolution } from '@cipherline/shared';
import { ChannelDividerVisual } from '../ChannelDividerRow';
import { ChannelIconRenderer } from '../ChannelIconPicker';
import { ClCheckbox } from '../../cl';
import {
    compactReview, decisionCopy, deletionLabel, deletionSummary, type Area, type AreaId, type ChangeTree, type Counts, type Decision, type DeleteRow, type ItemKind, type PreviewRow, type PreviewTag, type TreeItem,
} from '../../../utils/blueprint/changeTree';
import '../../../styles/change-review.css';
import { t } from '../../../i18n';

/**
 * "Review changes", compact (owner, 2026-12-08: "you don't have to lay out all the changes in one huge list"). Shared by "Apply a template" and an
 * AI assistant's change set. Top to bottom:
 *   1. counts and the undo line;
 *   2. "Your channels after this": the channel list as it will look, each new / renamed / moved / changed channel tagged, in a short scroll box;
 *   3. "Delete N": one red dropdown with everything deleted, a tick per item and "Select all" (the ticks are the same "Needs your OK" ticks Apply waits on);
 *   4. one small dropdown per area (channel changes, roles, moderation, protection, welcome, automations, role pickers, server, member actions), each
 *      holding its rows and the decisions ("Keep yours" / "Use the …") that belong to it.
 * Nothing here applies anything: the host's Apply button does, after the gate it already has.
 */

const KindIcon: React.FC<{ kind: ItemKind; size?: number }> = ({ kind, size = 14 }) => {
    const p = { size, strokeWidth: 2.2, 'aria-hidden': true } as const;
    switch (kind) {
        case 'category': return <Folder {...p} />;
        case 'channel': return <Hash {...p} />;
        case 'call': return <Volume2 {...p} />;
        case 'role': return <Shield {...p} />;
        case 'everyone': return <Users {...p} />;
        case 'automation': return <Zap {...p} />;
        case 'menu': return <ListChecks {...p} />;
        case 'server': return <Server {...p} />;
        case 'member': return <User {...p} />;
        case 'filter': return <Filter {...p} />;
        case 'device': return <Smartphone {...p} />;
        default: return <Settings2 {...p} />;
    }
};
const AreaIcon: React.FC<{ id: AreaId | 'deletes' | 'decisions' }> = ({ id }) => {
    const p = { size: 15, strokeWidth: 2.2, 'aria-hidden': true } as const;
    switch (id) {
        case 'channels': return <LayoutList {...p} />;
        case 'roles': return <Shield {...p} />;
        case 'moderation': return <Gavel {...p} />;
        case 'protection': return <ShieldCheck {...p} />;
        case 'welcome': return <DoorOpen {...p} />;
        case 'automations': return <Zap {...p} />;
        case 'menus': return <ListChecks {...p} />;
        case 'server': return <Server {...p} />;
        case 'members': return <User {...p} />;
        case 'deletes': return <Trash2 {...p} />;
        case 'decisions': return <HelpCircle {...p} />;
        default: return <Sparkles {...p} />;
    }
};

const TAG_LABEL: Record<Exclude<PreviewTag, null>, () => string> = {
    new: () => t('New'), renamed: () => t('Renamed'), moved: () => t('Moved'), changed: () => t('Changed'), decide: () => t('Your decision'),
};
const Tag: React.FC<{ tag: PreviewTag }> = ({ tag }) => (tag ? <span className="ccr-tag" data-tag={tag}>{TAG_LABEL[tag]()}</span> : null);
const itemTag = (it: TreeItem): PreviewTag | 'deleted' => (it.mark === 'remove' ? 'deleted' : it.mark === 'add' ? 'new' : it.mark === 'decide' ? 'decide' : it.renameTo ? 'renamed' : it.mark === 'move' ? 'moved' : it.mark === 'device' || it.mark === 'change' ? 'changed' : null);
const hashOf = (k: ItemKind) => (k === 'channel' ? '#' : '');

const Chips: React.FC<{ c: Counts }> = ({ c }) => (
    <span className="ccr-chips" role="status">
        {c.add > 0 && <span className="ccr-chip" data-m="add">{t('{count} added', { count: c.add })}</span>}
        {c.change > 0 && <span className="ccr-chip" data-m="change">{t('{count} changed', { count: c.change })}</span>}
        {c.remove > 0 && <span className="ccr-chip" data-m="remove">{t('{count} deleted', { count: c.remove })}</span>}
        {c.decide > 0 && <span className="ccr-chip" data-m="decide">{t('{count} to decide', { count: c.decide })}</span>}
    </span>
);

// ------------------------------------------------------------------ the end-state channel list

// Drawn the way the channel list draws it (ServerChannelList / CategoryHeading): a top-level category as an UPPERCASE label, or, for a divider
// category, as its divider; a sub-category indented on a guide line with its icon; dividers as the real divider (ChannelDividerVisual).
const asDivider = (look: { style: string; color: string | null }, label: string) => ({ style: look.style as DividerStyle, label, color: look.color });

const PreviewList: React.FC<{ rows: PreviewRow[] }> = ({ rows }) => (
    <>
        {rows.map((r) => {
            if (r.kind === 'divider') return (
                <li key={r.key} className="ccr-pv-div" data-testid="ccr-pv-row" data-kind="divider" data-tag={r.tag ?? ''}>
                    <div className="ccr-pv-divline">{r.look && <ChannelDividerVisual compact divider={asDivider(r.look, r.name)} />}</div>
                    <Tag tag={r.tag} />
                </li>
            );
            if (r.kind === 'category' && r.sub) return (
                <li key={r.key} className="ccr-pv-sub" data-testid="ccr-pv-row" data-kind="subcategory" data-tag={r.tag ?? ''}>
                    <div className="ccr-pv-subname">
                        <ChevronDown size={12} aria-hidden="true" className="ccr-pv-subchev" />
                        {r.icon ? <ChannelIconRenderer name={r.icon} size={13} className="ccr-pv-subicon" /> : <CornerDownRight size={13} aria-hidden="true" className="ccr-pv-subicon" />}
                        <span className="ccr-pv-text">{r.name}</span>
                        {r.was && <span className="ccr-was">{t('was {name}', { name: r.was })}</span>}
                        <Tag tag={r.tag} />
                    </div>
                    {r.children && r.children.length > 0 && <ul className="ccr-pv-ul" role="list"><PreviewList rows={r.children} /></ul>}
                </li>
            );
            if (r.kind === 'category') return (
                <li key={r.key} className="ccr-pv-cat" data-testid="ccr-pv-row" data-kind={r.look ? 'divider-category' : 'category'} data-tag={r.tag ?? ''}>
                    <div className="ccr-pv-catname">
                        <ChevronDown size={13} strokeWidth={2.6} aria-hidden="true" className="ccr-pv-chev" />
                        {r.look ? (
                            <div className="ccr-pv-divline"><ChannelDividerVisual compact divider={asDivider(r.look, r.name)} /></div>
                        ) : (<>
                            {r.icon && <ChannelIconRenderer name={r.icon} size={13} className="ccr-pv-caticon" />}
                            <span className="ccr-pv-text">{r.name}</span>
                        </>)}
                        {r.was && <span className="ccr-was">{t('was {name}', { name: r.was })}</span>}
                        <Tag tag={r.tag} />
                    </div>
                    {r.children && r.children.length > 0 && <ul className="ccr-pv-ul" role="list"><PreviewList rows={r.children} /></ul>}
                </li>
            );
            return (
                <li key={r.key} className="ccr-pv-ch" data-testid="ccr-pv-row" data-kind={r.kind} data-tag={r.tag ?? ''}>
                    <span className="ccr-pv-icon"><KindIcon kind={r.kind} size={13} /></span>
                    <span className="ccr-pv-text">{r.name}</span>
                    {r.was && <span className="ccr-was">{t('was {name}', { name: `${hashOf(r.kind)}${r.was}` })}</span>}
                    <Tag tag={r.tag} />
                </li>
            );
        })}
    </>
);

// ------------------------------------------------------------------ a dropdown

const Drop: React.FC<{
    id: string; icon: React.ReactNode; title: React.ReactNode; summary?: React.ReactNode; badges?: React.ReactNode; right?: React.ReactNode;
    tone?: 'red' | 'decide'; defaultOpen?: boolean; children: React.ReactNode;
}> = ({ id, icon, title, summary, badges, right, tone, defaultOpen = false, children }) => {
    const [open, setOpen] = useState(defaultOpen);
    const bodyId = useId();
    return (
        <section className="ccr-drop" data-testid={`ccr-drop-${id}`} data-open={open ? 'true' : 'false'} data-tone={tone ?? ''}>
            <div className="ccr-drop-head">
                <button type="button" className="ccr-drop-btn" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}>
                    <ChevronRight size={14} strokeWidth={2.6} className="ccr-chev" aria-hidden="true" />
                    <span className="ccr-drop-icon">{icon}</span>
                    <span className="ccr-drop-title">{title}</span>
                    {summary && <span className="ccr-drop-sum">{summary}</span>}
                    {badges && <span className="ccr-drop-badges">{badges}</span>}
                </button>
                {right && <div className="ccr-drop-right">{right}</div>}
            </div>
            {open && <div className="ccr-drop-body" id={bodyId}>{children}</div>}
        </section>
    );
};

// ------------------------------------------------------------------ a decision, compact

const DecisionRow: React.FC<{ d: Decision; theirs: 'template' | 'assistant'; onChoose?: (ref: string, r: Resolution) => void; pending: boolean; busy: boolean }> = ({ d, theirs, onChoose, pending, busy }) => {
    const copy = decisionCopy(d, theirs);
    const theirsLabel = theirs === 'template' ? t('Use the template’s') : t('Use the assistant’s');
    const effective: Resolution = d.unsupported ? 'keep_mine' : d.chosen;
    const status = d.ambiguous
        ? t('It was left alone, because there is more than one with that name. Rename one of them and review again.')
        : d.unsupported
            ? t('Cipherline can’t switch this one over yet (it needs a server update), so yours stays as it is.')
            : effective === 'use_template'
                ? (theirs === 'template' ? t('Yours will be replaced with the template’s.') : t('Yours will be replaced with the assistant’s version.'))
                : t('Yours stays as it is.');
    return (
        <div className="ccr-dec" data-testid={`tpl-conflict-${d.ref}`} id={`ccr-dec-${d.ref}`} data-chosen={effective} data-unsupported={d.unsupported ? 'true' : 'false'}>
            <div className="ccr-dec-text">
                <div className="ccr-dec-title"><HelpCircle size={13} strokeWidth={2.6} aria-hidden="true" />{copy.title}</div>
                <div className="ccr-dec-body">{copy.body}</div>
                {d.lines.length > 0 && <ul className="ccr-lines">{d.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
            </div>
            {!d.ambiguous && onChoose && (
                <div className="ccr-seg" role="radiogroup" aria-label={t('What to do about {cName}', { cName: copy.title })}>
                    {([['keep_mine', t('Keep yours')], ['use_template', theirsLabel]] as const).map(([r, label]) => {
                        const on = effective === r;
                        return (
                            <button
                                key={r} type="button" role="radio" aria-checked={on} className="ccr-seg-btn" disabled={busy || (r === 'use_template' && d.unsupported)}
                                onClick={() => { if (!on) onChoose(d.ref, r); }}
                                onKeyDown={(e) => { if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); onChoose(d.ref, r === 'keep_mine' ? 'use_template' : 'keep_mine'); } }}
                                tabIndex={on ? 0 : -1}
                            >
                                {pending && !on ? <Loader2 size={12} className="tpl-spin" aria-hidden="true" /> : on ? <Check size={12} strokeWidth={3} aria-hidden="true" /> : <span className="ccr-seg-dot" aria-hidden="true" />}
                                {label}
                            </button>
                        );
                    })}
                </div>
            )}
            <div className="ccr-dec-status" role="status">{pending ? t('Updating the list…') : status}</div>
        </div>
    );
};

// ------------------------------------------------------------------ rows inside a dropdown

export interface ReviewApprovals {
    /** The "Needs your OK" text (the tick's id) for an assistant's edit/delete row, or null when it needs no tick. */
    textFor: (directKey: string) => string | null;
    ticked: ReadonlySet<string>;
    onTick: (texts: string[], on: boolean) => void;
}

const ItemRow: React.FC<{ it: TreeItem; approvals?: ReviewApprovals }> = ({ it, approvals }) => {
    const tag = itemTag(it);
    const tick = it.directKey && approvals ? approvals.textFor(it.directKey) : null;
    const name = (
        <span className="ccr-item-name">
            <span className={it.renameTo ? 'ccr-old' : undefined}>{hashOf(it.kind)}{it.name}</span>
            {it.renameTo && <><span className="ccr-arrow" aria-hidden="true">→</span><span>{hashOf(it.kind)}{it.renameTo}</span></>}
        </span>
    );
    return (
        <li className={`ccr-item${it.red ? ' ccr-item--red' : ''}`} data-testid="ccr-item" data-key={it.key} data-mark={it.mark}>
            <span className="ccr-item-icon"><KindIcon kind={it.kind} /></span>
            <span className="ccr-item-main">
                <span className="ccr-item-line">
                    {tick ? <ClCheckbox checked={approvals!.ticked.has(tick)} onChange={(on) => approvals!.onTick([tick], on)} label={<span className="ccr-tick-label">{name}</span>} /> : name}
                    {tag && tag !== 'deleted' && <Tag tag={tag} />}
                    {it.note && <span className={`ccr-note${it.red ? ' ccr-note--red' : ''}`}>{it.note}</span>}
                </span>
                {it.details.length > 0 && <span className="ccr-item-details">{it.details.map((d, i) => <span key={`${i}-${d}`}>{d}</span>)}</span>}
            </span>
        </li>
    );
};

const DeleteItem: React.FC<{ d: DeleteRow; approvals?: ReviewApprovals }> = ({ d, approvals }) => {
    const tick = d.directKey && approvals ? approvals.textFor(d.directKey) : null;
    const name = <span className="ccr-del-name"><KindIcon kind={d.kind} size={13} /><span>{hashOf(d.kind)}{d.name}</span></span>;
    return (
        <li className="ccr-del" data-testid="ccr-delete" data-key={d.key}>
            <span className="ccr-del-line">
                {tick ? <ClCheckbox checked={approvals!.ticked.has(tick)} onChange={(on) => approvals!.onTick([tick], on)} label={<span className="ccr-tick-label">{name}</span>} /> : name}
                {d.note && <span className="ccr-note ccr-note--red">{d.note}</span>}
            </span>
            {d.inside.length > 0 && <span className="ccr-del-inside">{t('Also deleted: {list}', { list: d.inside.join(', ') })}</span>}
        </li>
    );
};

const deleteLabel = (d: DeleteRow): string => (d.kind === 'role' ? t('role {name}', { name: d.name }) : d.kind === 'category' && d.inside.length ? t('{name} (and {count} inside)', { name: d.name, count: d.inside.length }) : `${hashOf(d.kind)}${d.name}`);
const summaryOf = (names: string[], max = 3): string => (names.length <= max ? names.join(', ') : t('{list} and {count} more', { list: names.slice(0, max).join(', '), count: names.length - max }));

// ------------------------------------------------------------------ the whole review

export interface CompactChangeReviewProps {
    tree: ChangeTree;
    decisions: Decision[];
    theirs: 'template' | 'assistant';
    /** Absent: the decisions are shown, but this review cannot change them (yours is kept). */
    onChoose?: (ref: string, r: Resolution) => void;
    pendingRef?: string | null;
    busy?: boolean;
    blocked?: string[];
    /** The line beside the counts (what undo covers). */
    note?: React.ReactNode;
    notice?: string | null;
    warnings?: string[];
    nothingToDo?: boolean;
    /** Extra content after the dropdowns (the template's Protection choice). */
    afterDecisions?: React.ReactNode;
    leftAlone?: string[];
    /** The assistant's "Needs your OK" ticks, shown beside the deletes and member actions they cover. */
    approvals?: ReviewApprovals;
    /** Extra dropdowns from the host (the assistant's blocked words, which only this device can show). */
    extra?: React.ReactNode;
}

export const CompactChangeReview: React.FC<CompactChangeReviewProps> = ({
    tree, decisions, theirs, onChoose, pendingRef = null, busy = false, blocked = [], note, notice, warnings = [], nothingToDo, afterDecisions, leftAlone, approvals, extra,
}) => {
    const c = useMemo(() => compactReview(tree), [tree]);
    const del = deletionSummary(tree.deletions);
    const byRef = new Map(decisions.map((d) => [d.ref, d]));
    const placed = new Set<string>();
    const decisionsIn = (a: Area): Decision[] => {
        const out: Decision[] = [];
        for (const ref of a.decideRefs) { const d = byRef.get(ref); if (d && !placed.has(ref)) { placed.add(ref); out.push(d); } }
        // a decision whose row left the plan (settled, or kept as yours) still belongs to the area of its kind
        for (const d of decisions) if (!placed.has(d.ref) && areaForDecision(d) === a.id) { placed.add(d.ref); out.push(d); }
        return out;
    };
    const areaRows = c.areas.map((a) => ({ a, decs: decisionsIn(a) }));
    const orphans = decisions.filter((d) => !placed.has(d.ref));
    const deleteTicks = c.deletes.flatMap((d) => { const x = d.directKey && approvals ? approvals.textFor(d.directKey) : null; return x ? [x] : []; });
    const allDeletesTicked = deleteTicks.length > 0 && deleteTicks.every((x) => approvals!.ticked.has(x));
    const decCard = (d: Decision) => <DecisionRow key={d.ref} d={d} theirs={theirs} onChoose={onChoose} pending={pendingRef === d.ref} busy={busy} />;
    const undecided = (ds: Decision[]) => ds.filter((d) => !d.settled && d.chosen !== 'use_template' && !d.ambiguous).length;

    return (
        <div className="ccr" data-testid="tpl-review">
            <div className="ccr-top">
                <Chips c={tree.totals} />
                {note && <span className="ccr-undo">{note}</span>}
            </div>
            {notice && <div className="tpl-note ccr-notice" role="status">{notice}</div>}
            {blocked.length > 0 && (
                <div className="ccr-blocked" data-testid="tpl-blocked">
                    <div className="ccr-h"><AlertTriangle size={13} aria-hidden="true" /> {t('Can’t be applied')}</div>
                    <ul className="tpl-problems">{blocked.map((b) => <li key={b}>{b}</li>)}</ul>
                </div>
            )}

            {c.preview.length > 0 && (
                <section className="ccr-preview" data-testid="ccr-preview" aria-label={t('Your channels after this')}>
                    <div className="ccr-h ccr-h--bar">
                        <span>{t('Your channels after this')}</span>
                        <span className="ccr-sub">{[
                            c.previewCounts.categories > 0
                                ? t('{channels, plural, one {# channel} other {# channels}} in {categories, plural, one {# category} other {# categories}}', { channels: c.previewCounts.channels, categories: c.previewCounts.categories })
                                : t('{channels, plural, one {# channel} other {# channels}}', { channels: c.previewCounts.channels }),
                            ...(c.previewCounts.dividers > 0 ? [t('{count, plural, one {# divider} other {# dividers}}', { count: c.previewCounts.dividers })] : []),
                        ].join(' · ')}</span>
                    </div>
                    <ul className="ccr-pv" role="list"><PreviewList rows={c.preview} /></ul>
                </section>
            )}

            {(c.deletes.length > 0 || c.areas.length > 0 || orphans.length > 0 || extra) && (
                <div className="ccr-drops">
                    {c.deletes.length > 0 && (
                        <Drop
                            id="deletes" tone="red" icon={<AreaIcon id="deletes" />}
                            title={t('Delete {what}', { what: deletionLabel(tree.deletions) ?? '' })}
                            summary={<span className="ccr-sum-red">{summaryOf(c.deletes.map(deleteLabel), 4)}</span>}
                            right={deleteTicks.length > 0 ? (
                                <span data-testid="ccr-delete-all"><ClCheckbox checked={allDeletesTicked} onChange={(on) => approvals!.onTick(deleteTicks, on)} label={<span className="ccr-tick-label ccr-tick-label--sm">{t('Select all')}</span>} /></span>
                            ) : undefined}
                        >
                            {del && <div className="ccr-del-warn" role="note">{del}</div>}
                            <ul className="ccr-list" role="list">{c.deletes.map((d) => <DeleteItem key={d.key} d={d} approvals={approvals} />)}</ul>
                        </Drop>
                    )}
                    {areaRows.map(({ a, decs }) => {
                        const open = undecided(decs);
                        return (
                            <Drop
                                key={a.id} id={a.id} icon={<AreaIcon id={a.id} />} title={a.title} tone={a.red > 0 ? 'red' : open > 0 ? 'decide' : undefined}
                                summary={summaryOf(a.items.flatMap((i) => (i.name === a.title && i.details.length ? i.details : [`${hashOf(i.kind)}${i.renameTo ?? i.name}`])))}
                                badges={<>
                                    {a.red > 0 && <span className="ccr-badge" data-b="red">{t('Needs your OK')}</span>}
                                    {decs.length > 0 && <span className="ccr-badge" data-b="decide">{t('{count, plural, one {# decision} other {# decisions}}', { count: decs.length })}</span>}
                                    <span className="ccr-badge">{a.items.length}</span>
                                </>}
                            >
                                {decs.length > 0 && <div className="ccr-decs">{decs.map(decCard)}</div>}
                                <ul className="ccr-list" role="list">{a.items.filter((i) => !(i.decideRef && decs.some((d) => d.ref === i.decideRef) && i.details.length === 0)).map((i) => <ItemRow key={i.key} it={i} approvals={approvals} />)}</ul>
                            </Drop>
                        );
                    })}
                    {orphans.length > 0 && (
                        <Drop id="decisions" tone={undecided(orphans) > 0 ? 'decide' : undefined} icon={<AreaIcon id="decisions" />} title={t('Your decisions')} summary={summaryOf(orphans.map((d) => decisionCopy(d, theirs).title))} badges={<span className="ccr-badge" data-b="decide">{orphans.length}</span>}>
                            <div className="ccr-decs">{orphans.map(decCard)}</div>
                        </Drop>
                    )}
                    {extra}
                </div>
            )}
            {afterDecisions}
            {warnings.map((w) => <div className="tpl-note" key={w}>{w}</div>)}
            {nothingToDo && decisions.length === 0 && blocked.length === 0 && <div className="tpl-empty">{t('Your server already has everything in this setup. There is nothing to apply.')}</div>}
            {leftAlone && leftAlone.length > 0 && (
                <details className="tpl-left">
                    <summary>{t('Not in this template, left as they are ({count})', { count: leftAlone.length })}</summary>
                    <div className="tpl-left-list">{leftAlone.slice(0, 40).join(', ')}{leftAlone.length > 40 ? '…' : ''}</div>
                </details>
            )}
        </div>
    );
};

/** The area a decision belongs to once its conflict has left the plan (it is then a change in that area). */
function areaForDecision(d: Decision): AreaId {
    if (d.ref.startsWith('moderation.')) return 'moderation';
    if (d.ref === 'welcome') return 'welcome';
    if (d.ref.startsWith('r:')) return 'roles';
    return 'channels';
}

/** A dropdown the host can add (the same look). */
export const ReviewDrop = Drop;

export default CompactChangeReview;
