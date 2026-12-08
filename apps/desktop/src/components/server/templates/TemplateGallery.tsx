import React, { useCallback, useRef } from 'react';
import { BookOpen, Briefcase, Download, Bot, GitBranch, Gamepad2, Globe, GraduationCap, HeartHandshake, House, LayoutGrid, ShieldCheck, Trophy, Users, Video, FileUp } from 'lucide-react';
import { summarizeBlueprint, type TemplateEntry } from '@cipherline/shared';
import { DISCORD_IMPORT_SUB, DISCORD_TEMPLATE_SUB } from './galleryCopy';
import '../../../styles/templates.css';
import * as i18n from '../../../i18n';

const ICONS: Record<string, React.ReactNode> = {
    gaming: <Gamepad2 size={18} />, friends: <Users size={18} />, community: <Globe size={18} />, 'private-community': <ShieldCheck size={18} />, study: <GraduationCap size={18} />, creator: <Video size={18} />, 'open-source': <GitBranch size={18} />,
    business: <Briefcase size={18} />, esports: <Trophy size={18} />, 'book-club': <BookOpen size={18} />, support: <HeartHandshake size={18} />, family: <House size={18} />,
};
export const templateIcon = (id: string): React.ReactNode => ICONS[id] ?? <LayoutGrid size={18} />;

/** What a gallery tile can start: a built-in template, a blank server, or one of the two Discord imports. */
export type GalleryChoice = { kind: 'template'; id: string } | { kind: 'blank' } | { kind: 'discord-template' } | { kind: 'discord-guild' } | { kind: 'file' };

interface TileProps { title: string; sub: string; chips?: string[]; icon: React.ReactNode; plain?: boolean; checked?: boolean; testId: string; tabIndex: number; span?: string; onClick: () => void }
const TileButton: React.FC<TileProps> = ({ title, sub, chips, icon, plain, checked, testId, tabIndex, span, onClick }) => (
    <button type="button" role="radio" aria-checked={!!checked} data-selected={checked ? 'true' : undefined} tabIndex={tabIndex} className={`tpl-card${plain ? ' tpl-card--plain' : ''}${span ? ` ${span}` : ''}`} data-testid={testId} onClick={onClick}>
        <span className="tpl-card-top"><span className={`tpl-ico${plain ? ' tpl-ico--plain' : ''}`} aria-hidden="true">{icon}</span><span className="tpl-name">{title}</span></span>
        <span className="tpl-tag">{sub}</span>
        {chips && chips.length > 0 && <span className="tpl-chips">{chips.map((c, i) => <span key={c} className={`tpl-chip${i === 0 ? ' tpl-chip--lume' : ''}`}>{c}</span>)}</span>}
    </button>
);

interface Props {
    templates: readonly TemplateEntry[];
    /** Where the grid appears: "create" shows Blank + Discord imports; "apply" shows only templates and a file import. */
    mode: 'create' | 'apply';
    selected?: string | null;
    onChoose: (c: GalleryChoice) => void;
    canImportDiscordTemplate?: boolean;
    canImportDiscordGuild?: boolean;
    /** Appears when the API has nothing live yet (migration pending) or the capabilities could not be read. */
    emptyNote?: string;
    /** Replaces the "Import from Discord" line while an import runs (its progress), so the tile reopens that import instead of starting another. */
    discordSub?: string;
}

/**
 * The starter gallery: a grid of visual cards (plan 5.3). Arrow keys move between cards, Enter or Space picks, Tab leaves the grid (one tab stop: a roving
 * tabindex). A template whose features are not live is NOT in `templates` at all (the hide-don't-grey rule), so nothing here is ever disabled.
 */
export const TemplateGallery: React.FC<Props> = ({ templates, mode, selected = null, onChoose, canImportDiscordTemplate, canImportDiscordGuild, emptyNote, discordSub }) => {
    const gridRef = useRef<HTMLDivElement>(null);

    const move = useCallback((e: React.KeyboardEvent) => {
        const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'];
        if (!keys.includes(e.key)) return;
        const cards = Array.from(gridRef.current?.querySelectorAll<HTMLButtonElement>('button.tpl-card') ?? []);
        const i = cards.indexOf(document.activeElement as HTMLButtonElement);
        if (i < 0) return;
        e.preventDefault();
        // Rows can hold different numbers of cards (Create: two Discord cards, then three or two per row), so Up / Down go to the card in the
        // next row whose centre is nearest, and Left / Right walk the reading order.
        let next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? cards.length - 1 : i;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            const here = cards[i].getBoundingClientRect();
            const cx = here.left + here.width / 2;
            const rowTops = [...new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top)))].sort((a, b) => a - b);
            const r = rowTops.indexOf(Math.round(here.top)) + (e.key === 'ArrowDown' ? 1 : -1);
            if (r >= 0 && r < rowTops.length) {
                const inRow = cards.filter((c) => Math.round(c.getBoundingClientRect().top) === rowTops[r]);
                const best = inRow.reduce((a, c) => { const d = (x: HTMLButtonElement) => { const b = x.getBoundingClientRect(); return Math.abs(b.left + b.width / 2 - cx); }; return d(c) < d(a) ? c : a; });
                next = cards.indexOf(best);
            }
        }
        cards[Math.max(0, Math.min(cards.length - 1, next))]?.focus();
    }, []);

    let n = 0;
    const hasDiscord = !!canImportDiscordTemplate || !!canImportDiscordGuild;
    // Create lays out on six tracks: the Discord cards take half a row each (the whole row if only one is offered); the fresh starts go three to a
    // row when they fill rows of three, else two to a row, so no row is left with an orphan card (with the job runner on there are six, off four).
    const create = mode === 'create';
    const discordSpan = canImportDiscordTemplate && canImportDiscordGuild ? 'tpl-span-3' : 'tpl-span-6';
    const freshSpan = (1 + templates.length) % 3 === 0 ? 'tpl-span-2' : 'tpl-span-3';
    const tile = (p: Omit<TileProps, 'tabIndex'>) => <TileButton key={p.testId} {...p} tabIndex={p.checked ? 0 : (selected ? -1 : (n++ === 0 ? 0 : -1))} />;

    return (
        <div role="radiogroup" aria-label={i18n.t('Start from')} onKeyDown={move}>
            <div className={`tpl-grid${create ? ' tpl-grid--create' : ''}`} ref={gridRef}>
                {/* Create: the two Discord starts come FIRST (owner 2026-12-05), whole-server import before the layout-only link, then the fresh starts. */}
                {mode === 'create' && hasDiscord && <div className="tpl-section-label tpl-section-label--row">{i18n.t('Move from Discord')}</div>}
                {mode === 'create' && canImportDiscordGuild && tile({ testId: 'import-discord-server', title: i18n.t('Import from Discord'), sub: discordSub ?? i18n.tDynamic(DISCORD_IMPORT_SUB), icon: <Bot size={18} />, plain: true, span: discordSpan, onClick: () => onChoose({ kind: 'discord-guild' }) })}
                {mode === 'create' && canImportDiscordTemplate && tile({ testId: 'tpl-discord-template', title: i18n.t('Discord template'), sub: i18n.tDynamic(DISCORD_TEMPLATE_SUB), icon: <Download size={18} />, plain: true, span: discordSpan, onClick: () => onChoose({ kind: 'discord-template' }) })}
                {mode === 'create' && hasDiscord && <div className="tpl-section-label tpl-section-label--row">{i18n.t('Start fresh')}</div>}
                {mode === 'create' && tile({ testId: 'tpl-blank', title: i18n.t('Start from scratch'), sub: i18n.t('A blank server with one text channel and one call channel.'), icon: <LayoutGrid size={18} />, plain: true, span: freshSpan, onClick: () => onChoose({ kind: 'blank' }) })}
                {templates.map((t) => {
                    const s = summarizeBlueprint(t.blueprint);
                    return tile({ testId: `tpl-${t.id}`, title: t.title, sub: t.tagline, chips: s.chips, icon: templateIcon(t.id), checked: selected === t.id, span: create ? freshSpan : undefined, onClick: () => onChoose({ kind: 'template', id: t.id }) });
                })}
                {mode === 'apply' && tile({ testId: 'tpl-file', title: i18n.t('A setup file'), sub: i18n.t('Import a .cipherline-server.json you exported or were sent.'), icon: <FileUp size={18} />, plain: true, onClick: () => onChoose({ kind: 'file' }) })}
            </div>
            {templates.length === 0 && emptyNote && <div className="tpl-empty" role="status" style={{ marginTop: 10 }}>{emptyNote}</div>}
        </div>
    );
};

export default TemplateGallery;
