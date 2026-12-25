/**
 * The host-drawn chooser behind `mentions.pick` (contract §9.6): drawn by Cipherline, outside the frame, so the app
 * never sees the channel list or the roster, only the one row the member clicks. One at a time; Esc or Cancel = null.
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Hash, AtSign } from 'lucide-react';
import { Miniapps } from '@cipherline/shared';
import { ClButton, ClModal } from '../../components/cl';
import { DialogBody, DialogFooter, DialogHeader } from '../../components/dialog/DialogFrame';
import { t } from '../../i18n';
import type { MentionChoice } from './host';
import { finishPicker, subscribePicker, currentPicker, type OpenPicker } from './pickerState';
import '../ui/miniapps.css';
import { useBorrowedKeyboard } from '../bridge/keyboardHandover';

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const MAX_ROWS = 100;

export const MentionPickerHost: React.FC = () => {
    const cur = useSyncExternalStore(subscribePicker, currentPicker, currentPicker);
    if (!cur) return null;
    return <PickerDialog key={cur.candidates.channels.length + ':' + cur.candidates.members.length} open={cur} />;
};

const PickerDialog: React.FC<{ open: OpenPicker }> = ({ open }) => {
    useBorrowedKeyboard();
    const { candidates, kinds, app, resolve } = open;
    const [tab, setTab] = useState<Miniapps.MentionKind>(kinds[0]);
    const [q, setQ] = useState('');
    const inputRef = useRef<HTMLInputElement>(null);
    useEffect(() => { inputRef.current?.focus(); }, [tab]);
    const finish = (c: MentionChoice | null) => finishPicker(resolve, c);
    const rows = useMemo(() => {
        const list = tab === 'channel' ? candidates.channels : candidates.members;
        const f = fold(q.trim().replace(/^[#@]/, ''));
        return list.filter((r) => !f || fold(r.label).includes(f)).slice(0, MAX_ROWS);
    }, [tab, q, candidates]);
    const title = kinds.length === 2 ? t('Mention a channel or person') : kinds[0] === 'channel' ? t('Mention a channel') : t('Mention a person');
    return (
        <ClModal open onClose={() => finish(null)} width={420} label={title} cardClassName="dlg-card">
            <DialogHeader icon={tab === 'channel' ? <Hash size={18} /> : <AtSign size={18} />} title={title} subtitle={t('{app} only gets the one you pick.', { app })} />
            <DialogBody>
                {kinds.length === 2 && (
                    <div className="mapp-mention-tabs" role="tablist">
                        {kinds.map((k) => (
                            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setQ(''); }}>
                                {k === 'channel' ? t('Channels') : t('People')}
                            </button>
                        ))}
                    </div>
                )}
                <input
                    ref={inputRef} className="mapp-mention-search" value={q} onChange={(e) => setQ(e.target.value)} maxLength={64}
                    placeholder={tab === 'channel' ? t('Search channels') : t('Search people')} aria-label={tab === 'channel' ? t('Search channels') : t('Search people')}
                    onKeyDown={(e) => { if (e.key === 'Enter' && rows[0]) finish({ ref: rows[0].token, kind: tab, label: rows[0].label }); }}
                />
                <ul className="mapp-mention-list" role="listbox" aria-label={title}>
                    {rows.map((r) => (
                        <li key={r.token}>
                            <button type="button" role="option" aria-selected={false} onClick={() => finish({ ref: r.token, kind: tab, label: r.label })}>
                                <span className="mapp-mention-mark" aria-hidden="true">{tab === 'channel' ? '#' : '@'}</span>
                                <span className="mapp-mention-name">{r.label}</span>
                            </button>
                        </li>
                    ))}
                    {rows.length === 0 && <li className="mapp-mention-empty">{t('Nothing matches.')}</li>}
                </ul>
            </DialogBody>
            <DialogFooter hint={null}>
                <ClButton variant="ghost" size="sm" onClick={() => finish(null)}>{t('Cancel')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
