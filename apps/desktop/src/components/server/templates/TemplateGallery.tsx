import React, { useCallback, useRef } from 'react';
import { BookOpen, Briefcase, Download, Bot, GitBranch, Gamepad2, Globe, GraduationCap, HeartHandshake, House, LayoutGrid, ShieldCheck, Trophy, Users, Video, FileUp } from 'lucide-react';
import { summarizeBlueprint, type TemplateEntry } from '@cipherline/shared';
import { DISCORD_IMPORT_SUB, DISCORD_TEMPLATE_SUB } from './galleryCopy';
import '../../../styles/templates.css';

const ICONS: Record<string, React.ReactNode> = {
    gaming: <Gamepad2 size={18} />, friends: <Users size={18} />, community: <Globe size={18} />, 'private-community': <ShieldCheck size={18} />, study: <GraduationCap size={18} />, creator: <Video size={18} />, 'open-source': <GitBranch size={18} />,
    business: <Briefcase size={18} />, esports: <Trophy size={18} />, 'book-club': <BookOpen size={18} />, support: <HeartHandshake size={18} />, family: <House size={18} />,
};
export const templateIcon = (id: string): React.ReactNode => ICONS[id] ?? <LayoutGrid size={18} />;

/** What a gallery tile can start: a built-in template, a blank server, or one of the two Discord imports. */
export type GalleryChoice = { kind: 'template'; id: string } | { kind: 'blank' } | { kind: 'discord-template' } | { kind: 'discord-guild' } | { kind: 'file' };

interface TileProps { title: string; sub: string; chips?: string[]; icon: React.ReactNode; plain?: boolean; checked?: boolean; testId: string; tabIndex: number; onClick: () => void }
const TileButton: React.FC<TileProps> = ({ title, sub, chips, icon, plain, checked, testId, tabIndex, onClick }) => (
    <button type="button" role="radio" aria-checked={!!checked} data-selected={checked ? 'true' : undefined} tabIndex={tabIndex} className={`tpl-card${plain ? ' tpl-card--plain' : ''}`} data-testid={testId} onClick={onClick}>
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
        const cols = (() => { const top = cards[0]?.offsetTop; const n = cards.filter((c) => c.offsetTop === top).length; return Math.max(1, n); })();
        const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowDown' ? i + cols : e.key === 'ArrowUp' ? i - cols : e.key === 'Home' ? 0 : cards.length - 1;
        cards[Math.max(0, Math.min(cards.length - 1, next))]?.focus();
    }, []);

    let n = 0;
    const tile = (p: Omit<TileProps, 'tabIndex'>) => <TileButton key={p.testId} {...p} tabIndex={p.checked ? 0 : (selected ? -1 : (n++ === 0 ? 0 : -1))} />;

    return (
        <div role="radiogroup" aria-label="Start from" onKeyDown={move}>
            <div className="tpl-grid" ref={gridRef}>
                {mode === 'create' && tile({ testId: 'tpl-blank', title: 'Start from scratch', sub: 'A blank server with one text channel and one call channel.', icon: <LayoutGrid size={18} />, plain: true, onClick: () => onChoose({ kind: 'blank' }) })}
                {templates.map((t) => {
                    const s = summarizeBlueprint(t.blueprint);
                    return tile({ testId: `tpl-${t.id}`, title: t.title, sub: t.tagline, chips: s.chips, icon: templateIcon(t.id), checked: selected === t.id, onClick: () => onChoose({ kind: 'template', id: t.id }) });
                })}
                {mode === 'create' && canImportDiscordTemplate && tile({ testId: 'tpl-discord-template', title: 'Discord template', sub: DISCORD_TEMPLATE_SUB, icon: <Download size={18} />, plain: true, onClick: () => onChoose({ kind: 'discord-template' }) })}
                {mode === 'create' && canImportDiscordGuild && tile({ testId: 'import-discord-server', title: 'Import from Discord', sub: discordSub ?? DISCORD_IMPORT_SUB, icon: <Bot size={18} />, plain: true, onClick: () => onChoose({ kind: 'discord-guild' }) })}
                {mode === 'apply' && tile({ testId: 'tpl-file', title: 'A setup file', sub: 'Import a .cipherline-server.json you exported or were sent.', icon: <FileUp size={18} />, plain: true, onClick: () => onChoose({ kind: 'file' }) })}
            </div>
            {templates.length === 0 && emptyNote && <div className="tpl-empty" role="status" style={{ marginTop: 10 }}>{emptyNote}</div>}
        </div>
    );
};

export default TemplateGallery;
