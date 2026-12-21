/**
 * Shared by Server Settings → Apps and App settings: one row of an app's manifest setting (drawn by the host, never by
 * the app).
 */
import React, { useEffect, useState } from 'react';
import { ClInput, ClSelect, ClToggle } from '../../components/cl';
import type { SettingDecl } from '../contract';



export const SettingRow: React.FC<{ decl: SettingDecl; value: boolean | number | string; disabled: boolean; onChange: (v: boolean | number | string) => void }> = ({ decl, value, disabled, onChange }) => {
    const [draft, setDraft] = useState(String(value));
    useEffect(() => setDraft(String(value)), [value]);
    const commit = () => {
        if (decl.type === 'number') {
            const n = Number(draft);
            if (!Number.isFinite(n) || (decl.min != null && n < decl.min) || (decl.max != null && n > decl.max)) { setDraft(String(value)); return; }
            if (n !== value) onChange(n);
        } else if (decl.type === 'text') {
            const v = draft.slice(0, decl.max_length ?? 100);
            if (v !== value) onChange(v);
        }
    };
    return (
        <div className="mapp-admin-row">
            <div className="mapp-admin-row-text">
                <div className="mapp-admin-row-label">{decl.label}</div>
                {decl.description && <div className="app-card-sub">{decl.description}</div>}
            </div>
            {decl.type === 'switch' && <ClToggle checked={value === true} disabled={disabled} aria-label={decl.label} onChange={(v) => onChange(v)} />}
            {decl.type === 'choice' && (
                <ClSelect ariaLabel={decl.label} disabled={disabled} value={String(value)} onChange={(v) => onChange(v)}
                    options={(decl.choices ?? []).map(c => ({ value: c.id, label: c.label }))} />
            )}
            {(decl.type === 'number' || decl.type === 'text') && (
                <ClInput className="mapp-admin-input" aria-label={decl.label} disabled={disabled} value={draft}
                    inputMode={decl.type === 'number' ? 'numeric' : undefined} maxLength={decl.type === 'text' ? (decl.max_length ?? 100) : 12}
                    onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
            )}
        </div>
    );
};

