import { useRef, useState } from 'react';
import { Download, MoreHorizontal, Pencil, Trash2, Upload, X } from 'lucide-react';
import { ClInput, ClMenu, ClMenuItem } from '../../cl';
import { RULES_LIMITS } from '@cipherline/shared';
import { PRESET_COPY, cleanWords, responseOf, type PresetState } from '../../../utils/rules/rulePresets';
import { SCAM_DOMAIN_SEED, SLUR_SEED } from '../../../utils/rules/presetLists';
import { KitNote } from '../kit/ModKit';
import { CHIP_PREVIEW, RESPONSE_COPY, splitWords } from './filterMeta';
import { t } from '../../../i18n';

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
                    {onRemove && <button type="button" className="mk-chip-btn" aria-label={t('Remove {w}', { w })} onClick={() => onRemove(w)}><X size={12} aria-hidden="true" /></button>}
                </span>
            ))}
            {hidden > 0 && <button type="button" className="mk-link" onClick={() => setAll(true)}>{t('+{hidden} more', { hidden })}</button>}
            {all && words.length > CHIP_PREVIEW && <button type="button" className="mk-link" onClick={() => setAll(false)}>{t('Show fewer')}</button>}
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
        if (f.size > 256 * 1024) { setImportErr(t('That file is too big for a word list.')); return; }
        try { onWords(cleanWords([...state.customWords, ...splitWords(await f.text())])); } catch { setImportErr(t('Couldn’t read that file.')); }
    };

    return (
        <div className="mr-stack" data-testid="rules-lists">
            <KitNote tone="caution">{t('Every member’s app holds these lists so it can check messages, so don’t put anything private in them. Cipherline’s servers can’t read your own list: it is encrypted.')}</KitNote>

            <section className="ms-card" aria-label={t('Your words')}>
                <header className="ms-card-head">
                    <ClInput ref={nameRef} className="mr-listname" aria-label={t('Name of your word list')} value={state.customListName} maxLength={60} onChange={e => onListName(e.target.value)} />
                    <span className="mk-tag is-off">{t('{count, plural, one {# word} other {# words}}', { count: words.length })}</span>
                    <span className="ms-push" />
                    <button ref={menuBtn} type="button" className="mk-iconbtn" aria-haspopup="menu" aria-expanded={menu} aria-label={t('List options')} title={t('List options')} onClick={() => setMenu(o => !o)}>
                        <MoreHorizontal size={16} aria-hidden="true" />
                    </button>
                    <ClMenu open={menu} onClose={() => setMenu(false)} anchorRef={menuBtn} align="end" label={t('List options')} focusFirst contentWidth={220}>
                        <ClMenuItem icon={<Pencil size={14} />} onSelect={() => { setMenu(false); nameRef.current?.focus(); }}>{t('Rename')}</ClMenuItem>
                        <ClMenuItem icon={<Upload size={14} />} onSelect={() => { setMenu(false); fileRef.current?.click(); }}>{t('Import a text file…')}</ClMenuItem>
                        <ClMenuItem icon={<Download size={14} />} disabled={words.length === 0} onSelect={() => { setMenu(false); exportList(); }}>{t('Export as text')}</ClMenuItem>
                        <ClMenuItem icon={<Trash2 size={14} />} danger disabled={words.length === 0} onSelect={() => { setMenu(false); setConfirmClear(true); }}>{t('Clear the list…')}</ClMenuItem>
                    </ClMenu>
                    <input ref={fileRef} type="file" accept=".txt,.csv,text/plain" hidden aria-label={t('Import words from a text file')} onChange={e => { void importFile(e.target.files?.[0]); e.target.value = ''; }} />
                </header>

                {confirmClear && (
                    <KitNote tone="caution" action={
                        <span className="mr-inline">
                            <button type="button" className="ms-btn is-sm is-danger" onClick={() => { onWords([]); setConfirmClear(false); }}>{t('Remove all {count}', { count: words.length })}</button>
                            <button type="button" className="ms-btn is-sm is-quiet" onClick={() => setConfirmClear(false)}>{t('Keep them')}</button>
                        </span>}>
                        {t('{count, plural, one {Remove all # word from this list? This can’t be undone.} other {Remove all # words from this list? This can’t be undone.}}', { count: words.length })}</KitNote>
                )}
                {importErr && <p className="mr-status is-warn" role="alert">{importErr}</p>}

                {words.length === 0
                    ? <div className="mr-empty" role="status"><strong>{t('No words yet')}</strong><span>{t('Add a word or phrase below. Press Enter to add it.')}</span></div>
                    : <ChipList words={words} label={t('Words on your list')} onRemove={w => onWords(state.customWords.filter(x => x.trim().toLowerCase() !== w.toLowerCase()))} />}

                <div className="mr-addword">
                    <ClInput aria-label={t('Add a word or phrase')} placeholder={full ? t('This list is full') : t('Add a word or phrase')} value={draft} maxLength={RULES_LIMITS.maxEntryChars} disabled={disabled || full}
                        onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(draft); } }} />
                    <button type="button" className="ms-btn" disabled={disabled || full || !draft.trim()} onClick={() => add(draft)}>{t('Add')}</button>
                    <button type="button" className="mk-link" aria-expanded={bulk} onClick={() => { setBulk(b => !b); setBulkText(state.customWords.join('\n')); }}>{(bulk ? t('Hide text editor') : t('Edit as text'))}</button>
                </div>
                {bulk && (
                    <textarea className="mr-textarea" aria-label={t('Blocked words, one per line')} rows={6} value={bulkText} placeholder={t('One word or phrase per line')}
                        onChange={e => { setBulkText(e.target.value); onWords(e.target.value.split('\n')); }} />
                )}

                <p className="mr-muted">{t('Matches whole words, and catches capitals, accents, look-alike letters (like b4d for bad), stretched letters (baaad) and letters spaced apart (b a d, for words of 4 or more letters). Up to {maxListEntries} entries.', { maxListEntries: RULES_LIMITS.maxListEntries })}</p>

                <div className="mr-then">
                    <span className="mk-rule-word">{t('Then')}</span>
                    {resp === 'off'
                        ? <><span className="mr-muted">{t('“{custom_wordsLabel}” is off, so this list isn’t used yet.', { custom_wordsLabel: PRESET_COPY.custom_words.label })}</span><button type="button" className="mk-link" onClick={onTurnOn}>{t('Turn it on')}</button></>
                        : <><span>{RESPONSE_COPY[resp].label}</span><button type="button" className="mk-link" onClick={onGoFilters}>{t('Change in Filters')}</button></>}
                </div>
                {why && words.length === 0 && resp !== 'off' && <p className="mr-status is-warn" role="status">{why}</p>}
            </section>

            <section className="ms-card" aria-label={t('Known scam sites')}>
                <header className="ms-card-head">
                    <h3 className="ms-card-h">{t('Known scam sites')}</h3>
                    <span className="mk-tag is-off">{t('Starter list')}</span>
                    <span className="mk-tag is-off">{t('{count} sites', { count: SCAM_DOMAIN_SEED.length })}</span>
                </header>
                <ChipList words={[...SCAM_DOMAIN_SEED]} label={t('Known scam sites')} />
                <p className="mr-muted">{t('Used by “Block known scam and phishing links”. It travels inside your signed rules, so an app update never changes what it means. Read-only.')}</p>
            </section>

            <section className="ms-card" aria-label={t('Slurs')}>
                <header className="ms-card-head">
                    <h3 className="ms-card-h">{t('Slurs')}</h3>
                    <span className="mk-tag is-off">{t('Built in')}</span>
                    <span className="mk-tag is-off" data-testid="slur-count">{t('{count} entries', { count: SLUR_SEED.length })}</span>
                </header>
                <p className="mr-muted">
                    {t('Used by “Block slurs”: hateful, identity-based slurs only, not ordinary swearing. The words aren’t shown here on purpose. Capitals, accents, hidden characters, look-alike letters (like 4 for a), stretched letters and letters spaced apart are caught too. It travels encrypted like your own list, so Cipherline’s servers can’t read it. Add anything else under “Block your own words”.')}</p>
            </section>
        </div>
    );
}
