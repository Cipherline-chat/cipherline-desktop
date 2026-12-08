import React, { useRef } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ClButton, ClTextarea } from '../../cl';
import { TEMPLATE_VARIABLES } from '../../../utils/serverTemplates';
import { MAX_WORDINGS, WORDING_LIMIT, addWording, defaultWelcomeText, previewWording, removeWording, setWordingText, type WordingDraft } from './welcomeWordingModel';
import '../../../styles/mod-welcome.css';
import { t } from '../../../i18n';

export interface WelcomeWordingProps {
    value: WordingDraft[];
    onChange: (next: WordingDraft[]) => void;
    /** True while the stored wordings are being read and decrypted. */
    loading?: boolean;
    disabled?: boolean;
    /** The real server name for the preview's {server}. */
    serverName?: string | null;
}

/**
 * The welcome message editor: plain text with a closed list of fill-ins ({user}, {server}, {channel}), a live preview with sample names, and up to four
 * wordings (a member sees one of them, always the same one). Written and encrypted on this device; the server keeps only the ids.
 */
export const WelcomeWording: React.FC<WelcomeWordingProps> = ({ value, onChange, loading, disabled, serverName }) => {
    const refs = useRef(new Map<string, HTMLTextAreaElement>());
    const list: WordingDraft[] = value.length ? value : [{ key: 'w-blank', id: null, loaded: null, text: '' }];
    const insert = (w: WordingDraft, name: string) => {
        const el = refs.current.get(w.key);
        const at = el?.selectionStart ?? w.text.length;
        const end = el?.selectionEnd ?? at;
        const next = `${w.text.slice(0, at)}{${name}}${w.text.slice(end)}`;
        onChange(value.length ? setWordingText(value, w.key, next) : [{ ...w, text: next }]);
        queueMicrotask(() => { el?.focus(); const p = at + name.length + 2; el?.setSelectionRange(p, p); });
    };
    const unreadable = (w: WordingDraft) => !loading && w.id !== null && w.loaded === null && w.text === '';
    return (
        <div className="wlw" data-testid="wlw">
            {list.map((w, i) => (
                <div key={w.key} className="wlw-item" data-testid="wlw-item">
                    <div className="wlw-head">
                        {list.length > 1 && <strong className="mcb-label" style={{ margin: 0 }}>{t('Wording {count}', { count: i + 1 })}</strong>}
                        <span className={`wlw-count${w.text.length > WORDING_LIMIT ? ' is-over' : ''}`}>{w.text.length} / {WORDING_LIMIT}</span>
                        {list.length > 1 && value.length > 0 && (
                            <button type="button" className="mk-iconbtn" aria-label={t('Remove wording {count}', { count: i + 1 })} disabled={disabled} onClick={() => onChange(removeWording(value, w.key))}><Trash2 size={15} /></button>
                        )}
                    </div>
                    <ClTextarea
                        ref={el => { if (el) refs.current.set(w.key, el); else refs.current.delete(w.key); }}
                        aria-label={t('{count2, plural, one {Welcome message} other {Welcome message, wording {count}}}', { count: i + 1, count2: list.length })} rows={3} value={w.text} disabled={disabled || loading}
                        placeholder={loading ? t('Reading the saved message...') : defaultWelcomeText()}
                        onChange={e => (value.length ? onChange(setWordingText(value, w.key, e.target.value)) : onChange([{ ...w, text: e.target.value }]))}
                    />
                    {unreadable(w) && <p className="mcm-hint" role="status" data-testid="wlw-unreadable">{t('The saved message cannot be read on this device yet (the server\'s keys may still be syncing). Leave this empty to keep it, or type a new one to replace it.')}</p>}
                    <div className="wlw-vars" role="group" aria-label={t('Insert a name')}>
                        <span className="mcb-mini">{t('Insert:')}</span>
                        {TEMPLATE_VARIABLES.filter(v => v.name !== 'role').map(v => (
                            <button key={v.name} type="button" className="wlw-var" disabled={disabled || loading} title={v.label} onClick={() => insert(w, v.name)}>{`{${v.name}}`}</button>
                        ))}
                    </div>
                    <p className="wlw-preview" aria-label={t('Preview')} data-testid="wlw-preview">{previewWording(w.text, serverName)}</p>
                </div>
            ))}
            <div className="mcb-actions" style={{ justifyContent: 'space-between' }}>
                <span className="mcb-mini">{t('{count, plural, one {Members see this drawn by their own app. Add more wordings to vary it.} other {Members see this drawn by their own app. Each member sees one of the wordings, always the same one.}}', { count: list.length })}</span>
                <ClButton size="sm" variant="ghost" disabled={disabled || loading || list.length >= MAX_WORDINGS} onClick={() => onChange(addWording(value.length ? value : list))}><Plus size={14} aria-hidden="true" /> {' '}{t('Add another wording')}</ClButton>
            </div>
        </div>
    );
};

export default WelcomeWording;
