/**
 * What a bot can do, can see and can never see: the read-only consent list (owner 2026-12-11, same contract as the
 * website install page, apps/website/src/developers/ConsentPanel.tsx). No switches: unticking a permission would only
 * break the bot, so the list shows what it asks for and each row has an (i) with a one-line explanation. Bits the
 * installer doesn't hold in this server are struck through: the server never grants them (I5).
 *
 * Used by the install review (cap = what the installer can hand out) and the directory detail (cap = null).
 */
import React, { useId, useState } from 'react';
import { AlertTriangle, Check, Eye, EyeOff, Info } from 'lucide-react';
import { neverRows, permissionRows, scopeRows, type ConsentRow } from './botPermissionRows';
import { t } from '../../i18n';
import './bot-directory.css';

const Rows: React.FC<{ rows: ConsentRow[]; icon: React.ReactNode; cap?: bigint | null }> = ({ rows, icon, cap }) => {
    const pre = useId();
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const flip = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    return (
        <ul className="bcs-rows">
            {rows.map((r) => {
                const hid = `${pre}-${r.id}`;
                const isOpen = open.has(r.id);
                const off = cap != null && r.bit != null && (cap & r.bit) !== r.bit;
                return (
                    <li key={r.id} className="bcs-row" data-danger={r.danger || undefined} data-off={off || undefined}>
                        <span className="bcs-row-main">
                            <span className="bcs-row-ic" aria-hidden="true">{icon}</span>
                            <span className="bcs-row-label">{r.label}</span>
                            {r.danger && <span className="bcs-risk">{t('High risk')}</span>}
                            <button
                                type="button" className="bcs-info" aria-expanded={isOpen} aria-controls={hid}
                                aria-label={t('What "{label}" means', { label: r.label })}
                                onClick={() => flip(r.id)}
                            ><Info size={14} aria-hidden="true" /></button>
                        </span>
                        {off && <span className="bcs-row-off">{t('You don\'t have this one in this server, so it won\'t get it.')}</span>}
                        <span id={hid} className="bcs-row-why" hidden={!isOpen}>{r.hint}</span>
                    </li>
                );
            })}
        </ul>
    );
};

export const BotConsentList: React.FC<{ botName: string; requested: bigint; scopes: readonly string[]; cap: bigint | null }> = ({ botName, requested, scopes, cap }) => {
    const doRows = permissionRows(requested);
    const missing = cap != null && doRows.some((r) => r.bit != null && (cap & r.bit) !== r.bit);
    const anyDanger = doRows.some((r) => r.danger);
    return (
        <div className="bcs">
            <section className="bcs-block">
                <div className="bcs-head"><Check size={14} aria-hidden="true" /> {t('Can do')}{doRows.length > 0 && <span className="bcs-n">{doRows.length}</span>}</div>
                {doRows.length === 0
                    ? <div className="bcs-empty">{t('Nothing beyond adding its commands.')}</div>
                    : <Rows rows={doRows} icon={<Check size={12} />} cap={cap} />}
                {anyDanger && (
                    <div className="bcs-note bcs-note--danger" role="note"><AlertTriangle size={13} aria-hidden="true" /> {t('High risk ones let {bot} change or remove things. Raid protection still watches what it does.', { bot: botName })}</div>
                )}
                {missing && <div className="bcs-note" role="note">{t('Parts of {bot} may not work here, because you can\'t give it everything it asks for.', { bot: botName })}</div>}
            </section>
            <section className="bcs-block">
                <div className="bcs-head"><Eye size={14} aria-hidden="true" /> {t('Can see')} <span className="bcs-sub">{t('server info, never what people write')}</span></div>
                {scopes.length === 0 ? <div className="bcs-empty">{t('Only the server layout.')}</div> : <Rows rows={scopeRows(scopes)} icon={<Eye size={12} />} />}
            </section>
            <section className="bcs-block">
                <div className="bcs-head"><EyeOff size={14} aria-hidden="true" /> {t('Can never see')} <span className="bcs-sub">{t('end-to-end encryption')}</span></div>
                <Rows rows={neverRows()} icon={<EyeOff size={12} />} />
            </section>
        </div>
    );
};

export default BotConsentList;
