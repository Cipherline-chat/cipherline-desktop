import { useRef, useState } from 'react';
import { Download, MoreHorizontal, Pencil, Trash2, Upload, X } from 'lucide-react';
import { ClInput, ClMenu, ClMenuItem } from '../../cl';
import { RULES_LIMITS } from '@cipherline/shared';
import { PRESET_COPY, cleanWords, responseOf, type PresetState } from '../../../utils/rules/rulePresets';
import { SCAM_DOMAIN_SEED, SLUR_SEED } from '../../../utils/rules/presetLists';
import { KitNote } from '../kit/ModKit';
import { CHIP_PREVIEW, RESPONSE_COPY, splitWords } from './filterMeta';

/** Chips for a list: the first few, then "+N more" which reveals the rest. */
function ChipList({ words, onRemove, label }: { words: string[]; onRemove?: (w: string) => void; label: string }) {
    const [all, setAll] = useState(false);
    const shown = all ? words : words.slice(0, CHIP_PREVIEW);
    const hidden = words.length - shown.length;
    return (
        <div className="mr-wordchips" role="list" aria-label={label}>
            {shown.map(w => (
                <span key={w} className="mr-wordchip" role="listitem">
                    <span className="mr-wordchip-text">{w}</span>
                    {onRemove && <button type="button" className="mk-chip-btn" aria-label={`Remove ${w}`} onClick={() => onRemove(w)}><X size={12} aria-hidden="true" /></button>}
                </span>
            ))}
            {hidden > 0 && <button type="button" className="mk-link" onClick={() => setAll(true)}>+{hidden} more</button>}
            {all && words.length > CHIP_PREVIEW && <button type="button" className="mk-link" onClick={() => setAll(false)}>Show fewer</button>}
        </div>
    );
}

/** Pure: the text of an exported list, one entry per line. */
export const exportWords = (words: string[]): string => `${words.join('\n')}\n`;

/**
 * Word & link lists (SPEC 5.4), over what the engine really has: ONE editable word list of your own (kept encrypted, never in the signed
 * rule set), plus the starter lists that ship in the rule set (read-only here). There is no multi-list storage and no allow-list
 * for links yet, so neither is offered. PRESENTATION ONLY.
 */
export function ListsPanel({ state, onWords, onListName, onTurnOn, onGoFilters, why, disabled }: {
    state: PresetState;
    onWords: (words: string[]) => void;
    onListName: (name: string) => void;
    onTurnOn: () => void;
    onGoFilters: () => void;
    /** Why "Block your own words" can't act yet (no words), or null. */
    why: string | null;
    disabled?: boolean;
}) {
    const [draft, setDraft] = useState('');
    const [bulk, setBulk] = useState(false);
    const [bulkText, setBulkText] = useState('');
    const [menu, setMenu] = useState(false);
    const [confirmClear, setConfirmClear] = useState(false);
    const [importErr, setImportErr] = useState<string | null>(null);
    const menuBtn = useRef<HTMLButtonElement>(null);
    const nameRef = useRef<HTMLInputElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const words = cleanWords(state.customWords);
    const resp = responseOf(state, 'custom_words');
    const add = (text: string) => { const w = splitWords(text); if (w.length) onWords(cleanWords([...state.customWords, ...w])); setDraft(''); };
    const full = words.length >= RULES_LIMITS.maxListEntries;

    const exportList = () => {
        const url = URL.createObjectURL(new Blob([exportWords(words)], { type: 'text/plain' }));
        const a = document.createElement('a');
        a.href = url; a.download = `${state.customListName.trim() || 'word-list'}.txt`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const importFile = async (f: File | undefined) => {
        if (!f) return;
        setImportErr(null);
        if (f.size > 256 * 1024) { setImportErr('That file is too big for a word list.'); return; }
        try { onWords(cleanWords([...state.customWords, ...splitWords(await f.text())])); } catch { setImportErr('Couldn’t read that file.'); }
    };

    return (
        <div className="mr-stack" data-testid="rules-lists">
            <KitNote tone="caution">Every member’s app holds these lists so it can check messages, so don’t put anything private in them. Cipherline’s servers can’t read your own list: it is encrypted.</KitNote>

            <section className="ms-card" aria-label="Your words">
                <header className="ms-card-head">
                    <ClInput ref={nameRef} className="mr-listname" aria-label="Name of your word list" value={state.customListName} maxLength={60} onChange={e => onListName(e.target.value)} />
                    <span className="mk-tag is-off">{words.length} {words.length === 1 ? 'word' : 'words'}</span>
                    <span className="ms-push" />
                    <button ref={menuBtn} type="button" className="mk-iconbtn" aria-haspopup="menu" aria-expanded={menu} aria-label="List options" title="List options" onClick={() => setMenu(o => !o)}>
                        <MoreHorizontal size={16} aria-hidden="true" />
                    </button>
                    <ClMenu open={menu} onClose={() => setMenu(false)} anchorRef={menuBtn} align="end" label="List options" focusFirst contentWidth={220}>
                        <ClMenuItem icon={<Pencil size={14} />} onSelect={() => { setMenu(false); nameRef.current?.focus(); }}>Rename</ClMenuItem>
                        <ClMenuItem icon={<Upload size={14} />} onSelect={() => { setMenu(false); fileRef.current?.click(); }}>Import a text file…</ClMenuItem>
                        <ClMenuItem icon={<Download size={14} />} disabled={words.length === 0} onSelect={() => { setMenu(false); exportList(); }}>Export as text</ClMenuItem>
                        <ClMenuItem icon={<Trash2 size={14} />} danger disabled={words.length === 0} onSelect={() => { setMenu(false); setConfirmClear(true); }}>Clear the list…</ClMenuItem>
                    </ClMenu>
                    <input ref={fileRef} type="file" accept=".txt,.csv,text/plain" hidden aria-label="Import words from a text file" onChange={e => { void importFile(e.target.files?.[0]); e.target.value = ''; }} />
                </header>

                {confirmClear && (
                    <KitNote tone="caution" action={
                        <span className="mr-inline">
                            <button type="button" className="ms-btn is-sm is-danger" onClick={() => { onWords([]); setConfirmClear(false); }}>Remove all {words.length}</button>
                            <button type="button" className="ms-btn is-sm is-quiet" onClick={() => setConfirmClear(false)}>Keep them</button>
                        </span>}>
                        Remove all {words.length} {words.length === 1 ? 'word' : 'words'} from this list? This can’t be undone.
                    </KitNote>
                )}
                {importErr && <p className="mr-status is-warn" role="alert">{importErr}</p>}

                {words.length === 0
                    ? <div className="mr-empty" role="status"><strong>No words yet</strong><span>Add a word or phrase below. Press Enter to add it.</span></div>
                    : <ChipList words={words} label="Words on your list" onRemove={w => onWords(state.customWords.filter(x => x.trim().toLowerCase() !== w.toLowerCase()))} />}

                <div className="mr-addword">
                    <ClInput aria-label="Add a word or phrase" placeholder={full ? 'This list is full' : 'Add a word or phrase'} value={draft} maxLength={RULES_LIMITS.maxEntryChars} disabled={disabled || full}
                        onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(draft); } }} />
                    <button type="button" className="ms-btn" disabled={disabled || full || !draft.trim()} onClick={() => add(draft)}>Add</button>
                    <button type="button" className="mk-link" aria-expanded={bulk} onClick={() => { setBulk(b => !b); setBulkText(state.customWords.join('\n')); }}>{bulk ? 'Hide text editor' : 'Edit as text'}</button>
                </div>
                {bulk && (
                    <textarea className="mr-textarea" aria-label="Blocked words, one per line" rows={6} value={bulkText} placeholder="One word or phrase per line"
                        onChange={e => { setBulkText(e.target.value); onWords(e.target.value.split('\n')); }} />
                )}

                <p className="mr-muted">Matches whole words, and catches capitals, accents, look-alike letters (like b4d for bad), stretched letters (baaad) and letters spaced apart (b a d, for words of 4 or more letters). Up to {RULES_LIMITS.maxListEntries} entries.</p>

                <div className="mr-then">
                    <span className="mk-rule-word">Then</span>
                    {resp === 'off'
                        ? <><span className="mr-muted">“{PRESET_COPY.custom_words.label}” is off, so this list isn’t used yet.</span><button type="button" className="mk-link" onClick={onTurnOn}>Turn it on</button></>
                        : <><span>{RESPONSE_COPY[resp].label}</span><button type="button" className="mk-link" onClick={onGoFilters}>Change in Filters</button></>}
                </div>
                {why && words.length === 0 && resp !== 'off' && <p className="mr-status is-warn" role="status">{why}</p>}
            </section>

            <section className="ms-card" aria-label="Known scam sites">
                <header className="ms-card-head">
                    <h3 className="ms-card-h">Known scam sites</h3>
                    <span className="mk-tag is-off">Starter list</span>
                    <span className="mk-tag is-off">{SCAM_DOMAIN_SEED.length} sites</span>
                </header>
                <ChipList words={[...SCAM_DOMAIN_SEED]} label="Known scam sites" />
                <p className="mr-muted">Used by “Block known scam and phishing links”. It travels inside your signed rules, so an app update never changes what it means. Read-only.</p>
            </section>

            <section className="ms-card" aria-label="Slurs">
                <header className="ms-card-head">
                    <h3 className="ms-card-h">Slurs</h3>
                    <span className="mk-tag is-off">Built in</span>
                    <span className="mk-tag is-off" data-testid="slur-count">{SLUR_SEED.length} entries</span>
                </header>
                <p className="mr-muted">
                    Used by “Block slurs”: hateful, identity-based slurs only, not ordinary swearing. The words aren’t shown here on purpose. Capitals, accents, hidden characters,
                    look-alike letters (like 4 for a), stretched letters and letters spaced apart are caught too. It travels encrypted like your own list, so Cipherline’s servers can’t read it. Add anything else under “Block your own words”.
                </p>
            </section>
        </div>
    );
}
