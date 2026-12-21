import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Plus, X } from 'lucide-react';
import { ClInput } from '../../cl';
import { KitNote } from '../kit/ModKit';
import { RowCard, SettingRow, type SafetyCtx } from './parts';
import { RolePicker } from '../community/communityParts';
import type { RoleLite } from '../community/automationsModel';
import { CANNED_REASONS } from '../../../utils/moderationOptions';
import { apiUrl } from '../../../utils/apiPath';
import {
    PROTECT_KEYS, REASON_LIMITS, cleanReasons, protectedRolesOf, reasonsOf, sameReasons, type ProtectKey, type ReasonLite,
} from './modToolsLogic';
import * as i18n from '../../../i18n';

/**
 * Safety -> Who moderates: the two moderator settings that had no editor anywhere (server settings audit 2026-12-19, owner: "fix the
 * editor or build one"). Canned reasons fill the reason chips in the warn / timeout / kick / ban dialogs; protected roles can't be acted on.
 * Both save through `ctx.saveMod` (one `mod` PUT, toast + Undo); the API validates again (mod-config.types.ts).
 */

export function ReasonsCard({ ctx }: { ctx: SafetyCtx }) {
    const saved = reasonsOf(ctx.view);
    const [draft, setDraft] = useState<ReasonLite[]>(saved);
    const [savedKey, setSavedKey] = useState(JSON.stringify(saved));
    // Follow the server's copy (a save, an Undo, another moderator) unless a field is being edited right now.
    const key = JSON.stringify(saved);
    if (key !== savedKey) { setSavedKey(key); setDraft(saved); }

    const commit = (next: ReasonLite[], message: string) => {
        const clean = cleanReasons(next);
        if (sameReasons(clean, saved)) return;
        void ctx.saveMod({ mod: { mod_settings: { reasons: clean } } }, message, { mod: { mod_settings: { reasons: saved } } });
    };
    const patch = (i: number, p: Partial<ReasonLite>) => setDraft(d => d.map((r, j) => (j === i ? { ...r, ...p } : r)));

    return (
        <RowCard title={i18n.t('Reasons to pick from')} hint={i18n.t('The quick reasons in the Warn, Time out, Kick and Ban dialogs. The member sees the reason’s text.')} testId="safety-reasons">
            {draft.length === 0 ? (
                <KitNote action={
                    <button type="button" className="ms-btn is-sm" disabled={ctx.saving}
                        onClick={() => commit(CANNED_REASONS.map(r => ({ name: i18n.tDynamic(r), text: i18n.tDynamic(r) })), i18n.t('Reasons saved. Edit them below.'))}>
                        {i18n.t('Edit these')}
                    </button>
                }>
                    {i18n.t('Moderators pick from the app’s own reasons: {list}.', { list: CANNED_REASONS.map(r => i18n.tDynamic(r)).join(', ') })}
                </KitNote>
            ) : (
                <div className="ms-reasons" data-testid="mod-reasons">
                    <div className="ms-reasons-head" aria-hidden="true"><span>{i18n.t('Name on the chip')}</span><span>{i18n.t('What the member reads')}</span><span /></div>
                    {draft.map((r, i) => (
                        <div className="ms-reasons-row" key={i}>
                            <ClInput aria-label={i18n.t('Name of reason {n}', { n: i + 1 })} value={r.name} maxLength={REASON_LIMITS.name} disabled={ctx.saving}
                                onChange={e => patch(i, { name: e.target.value })} onBlur={() => commit(draft, i18n.t('Reason saved'))}
                                onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }} />
                            <ClInput aria-label={i18n.t('Text of reason {n}', { n: i + 1 })} value={r.text} maxLength={REASON_LIMITS.text} disabled={ctx.saving}
                                placeholder={i18n.t('For example: Please keep it friendly. Insults aren’t allowed here.')}
                                onChange={e => patch(i, { text: e.target.value })} onBlur={() => commit(draft, i18n.t('Reason saved'))}
                                onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }} />
                            <button type="button" className="ms-btn is-quiet is-sm" disabled={ctx.saving} aria-label={i18n.t('Remove reason {n}', { n: i + 1 })} title={i18n.t('Remove this reason')}
                                onClick={() => commit(draft.filter((_, j) => j !== i), i18n.t('Reason removed'))}><X size={14} aria-hidden="true" /></button>
                        </div>
                    ))}
                    <div className="ms-ladder-foot">
                        {draft.length < REASON_LIMITS.count && (
                            <button type="button" className="ms-btn is-sm" disabled={ctx.saving} onClick={() => setDraft(d => [...d, { name: '', text: '' }])}><Plus size={13} aria-hidden="true" /> {i18n.t('Add a reason')}</button>
                        )}
                        <span className="ms-faint">{i18n.t('A reason needs a name and a text. With none, the app’s own reasons come back.')}</span>
                    </div>
                </div>
            )}
        </RowCard>
    );
}

const PROTECT_LABEL: Record<ProtectKey, { label: () => string; hint: () => string }> = {
    all: { label: () => i18n.t('Can’t be acted on at all'), hint: () => i18n.t('No warning, timeout, kick or ban, by a moderator or by an automation.') },
    warn: { label: () => i18n.t('Can’t be warned'), hint: () => i18n.t('Warnings only.') },
    timeout: { label: () => i18n.t('Can’t be timed out'), hint: () => i18n.t('Timeouts only, including the warning ladder’s.') },
    kick: { label: () => i18n.t('Can’t be kicked'), hint: () => i18n.t('Kicks only.') },
    ban: { label: () => i18n.t('Can’t be banned'), hint: () => i18n.t('Bans only.') },
};

export function ProtectedRolesCard({ ctx }: { ctx: SafetyCtx }) {
    const [roles, setRoles] = useState<RoleLite[] | null>(null);
    const [failed, setFailed] = useState(false);
    const load = useCallback(async () => {
        if (!ctx.token) return;
        try {
            const r = await axios.get(apiUrl`/servers/${ctx.serverId}/roles`, { headers: { Authorization: `Bearer ${ctx.token}` } });
            setRoles((Array.isArray(r.data) ? r.data as RoleLite[] : []).filter(x => !x.is_everyone).sort((a, b) => b.position - a.position)); setFailed(false);
        } catch { setFailed(true); }
    }, [ctx.serverId, ctx.token]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { void load(); }, [load]);
    const saved = protectedRolesOf(ctx.view);
    // Ticks are gathered for a moment and saved as ONE change (Safety saves are rate-limited; a burst of ticks must not become a burst of PUTs).
    const [pending, setPending] = useState<Partial<Record<ProtectKey, string[]>>>({});
    const prot = { ...saved, ...pending };
    useEffect(() => {
        const keys = Object.keys(pending) as ProtectKey[];
        if (!keys.length) return;
        const h = window.setTimeout(() => {
            const undo = Object.fromEntries(keys.map(k => [k, saved[k]]));
            void ctx.saveMod({ mod: { protected_roles: pending } }, i18n.t('Protected roles saved'), { mod: { protected_roles: undo } }).finally(() => setPending({}));
        }, 900);
        return () => window.clearTimeout(h);
    }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps -- saves the latest ticks once they settle
    const set = (k: ProtectKey, ids: string[]) => setPending(p => ({ ...p, [k]: ids }));
    return (
        <RowCard title={i18n.t('Protected roles')} hint={i18n.t('Members with these roles can’t be acted on, even by a moderator who outranks them. Nobody can act on the owner.')} testId="safety-protected">
            {failed && <KitNote tone="caution" action={<button type="button" className="ms-btn is-sm" onClick={() => void load()}>{i18n.t('Try again')}</button>}>{i18n.t('Could not load the roles.')}</KitNote>}
            {PROTECT_KEYS.map(k => (
                <SettingRow key={k} label={PROTECT_LABEL[k].label()} hint={PROTECT_LABEL[k].hint()}>
                    <RolePicker roles={roles ?? []} value={prot[k]} max={REASON_LIMITS.protectedRoles} disabled={ctx.saving || roles === null} label={PROTECT_LABEL[k].label()}
                        emptyHint={i18n.t('No roles yet.')} footNote={null} onChange={ids => set(k, ids)} />
                </SettingRow>
            ))}
        </RowCard>
    );
}
