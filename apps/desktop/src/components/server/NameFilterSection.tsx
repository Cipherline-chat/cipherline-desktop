import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { ClButton } from '../cl';
import { apiUrl } from '../../utils/apiPath';
import { getRulesEngine, openRulesRuntime } from '../../utils/rules/rulesRegistry';
import { compileProfileSet, flagNames, type FlaggedName } from '../../utils/rules/profileFilter';
import { ModerateMemberDialog } from './moderate/ModerateMemberDialog';
import type { ModAction } from './moderate/moderateModel';
import { t } from '../../i18n';

/**
 * "Names that match your name filter" (Moderation, Reports & tools). Shown ONLY when the server's signed rules contain a name rule (made by the Discord
 * import, from an AutoMod member-profile rule). Runs on THIS moderator's device: it decrypts nothing new, it asks the rule engine about each member's
 * username and nickname and lists the matches, with the usual Warn / Time out buttons. Not automatic when someone joins or renames: it runs when this
 * screen opens or on Check again. The server never sees a word or a verdict. See utils/rules/profileFilter.ts.
 */
interface MemberRow { user_id: string; username?: string; nickname?: string | null; role_ids?: string[] }
const MAX_SHOWN = 50;

export function NameFilterSection({ serverId, serverName, token, myPermissions, isOwner }: { serverId: string; serverName: string; token: string | null; myPermissions: bigint; isOwner: boolean }) {
    const [state, setState] = useState<{ phase: 'loading' } | { phase: 'none' } | { phase: 'ready'; flagged: FlaggedName[]; checked: number; pending: boolean }>({ phase: 'loading' });
    const [names, setNames] = useState<Record<string, string>>({});
    const [act, setAct] = useState<{ kind: ModAction; userId: string } | null>(null);

    const scan = useCallback(async () => {
        if (!token) { setState({ phase: 'none' }); return; }
        try {
            const rt = await openRulesRuntime(serverId);
            await rt?.refresh();
            const doc = rt?.getDocument() ?? null;
            const engine = await getRulesEngine();
            const set = compileProfileSet(engine, doc, rt?.getLists() ?? {});
            if (!set) { setState({ phase: 'none' }); return; }
            try {
                const r = await axios.get(apiUrl`/servers/${serverId}/members`, { headers: { Authorization: `Bearer ${token}` } });
                const members = (Array.isArray(r.data) ? r.data : []) as MemberRow[];
                const flagged = flagNames(set, members.map(m => ({ user_id: m.user_id, names: [m.nickname ?? '', m.username ?? ''], roles: m.role_ids ?? [] })), Math.floor(Date.now() / 1000));
                setNames(Object.fromEntries(members.map(m => [m.user_id, m.nickname || m.username || m.user_id.slice(0, 8)])));
                // The word lists may still be syncing on this device: say so rather than "nobody matches".
                const pending = !!rt?.getState().listsPending;
                setState({ phase: 'ready', flagged, checked: members.length, pending });
            } finally { set.dispose(); }
        } catch { setState({ phase: 'none' }); }
    }, [serverId, token]);

    useEffect(() => { void scan(); }, [scan]);

    if (state.phase !== 'ready') return null;
    return (
        <section className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-4 space-y-3" aria-label={t('Names that match your name filter')} data-testid="name-filter">
            <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                    <h3 className="text-sm font-semibold text-cl-text">{t('Names that match your name filter')}</h3>
                    <p className="text-xs text-cl-faint">{t('{checked, plural, one {Checked on this device against your encrypted word list (# member). It runs when you open this screen.} other {Checked on this device against your encrypted word list (# members). It runs when you open this screen.}}', { checked: state.checked })}</p>
                </div>
                <ClButton size="sm" onClick={() => void scan()}>{t('Check again')}</ClButton>
            </div>
            {state.pending && <p className="text-xs text-cl-faint" role="status">{t('The word list is still syncing on this device, so some matches may be missing. Check again in a moment.')}</p>}
            {state.flagged.length === 0 && !state.pending && <p className="text-xs text-cl-faint">{t('No member’s name matches.')}</p>}
            <ul className="m-0 p-0 list-none space-y-2">
                {state.flagged.slice(0, MAX_SHOWN).map(f => (
                    <li key={f.user_id} className="flex items-center gap-2 text-sm text-cl-text min-w-0">
                        <span className="truncate flex-1 min-w-0">{f.name}</span>
                        <ClButton size="sm" onClick={() => setAct({ kind: 'warn', userId: f.user_id })}>{t('Warn…')}</ClButton>
                        <ClButton size="sm" onClick={() => setAct({ kind: 'timeout', userId: f.user_id })}>{t('Time out…')}</ClButton>
                    </li>
                ))}
            </ul>
            {state.flagged.length > MAX_SHOWN && <p className="text-xs text-cl-faint">{t('Showing the first {MAX_SHOWN} of {count}.', { MAX_SHOWN, count: state.flagged.length })}</p>}
            {act && (
                <ModerateMemberDialog
                    action={act.kind} serverId={serverId} serverName={serverName} memberId={act.userId} memberName={names[act.userId] ?? 'this member'}
                    avatarUrl={null} token={token} myPermissions={myPermissions} isOwner={isOwner}
                    onDone={() => { setAct(null); void scan(); }} onClose={() => setAct(null)}
                />
            )}
        </section>
    );
}

export default NameFilterSection;
