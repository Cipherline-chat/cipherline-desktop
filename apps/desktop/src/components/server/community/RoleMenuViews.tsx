import React from 'react';
import { Check, Lock } from 'lucide-react';
import { viewMenu, type MemberMenu, type OptionView } from './roleMenuModel';
import '../../../styles/mod-build3b.css';
import { t } from '../../../i18n';

/**
 * A role menu as a MEMBER sees it. Presentational: the builder's preview feeds it a draft turned into a menu (nothing held), the chat
 * panel feeds it the server's answer. A click is `onPick(roleId)`; the server decides what it does in each mode.
 */
export const RoleMenuView: React.FC<{
    menu: MemberMenu; held?: ReadonlySet<string> | null; busy?: string | null; onPick?: (roleId: string) => void; phone?: boolean; testId?: string;
    /** Inside a dialog whose header already carries the menu's name and hint: no card box, no name, no hint (a lock note still shows). */
    bare?: boolean;
    /** In the channel strip: no card box; the name and hint sit in a left column and the choices wrap beside them. */
    flat?: boolean;
}> = ({ menu, held = null, busy = null, onPick, phone, testId, bare, flat }) => {
    const v = viewMenu(menu, held);
    return (
        <div className={`rmv${phone ? ' is-phone' : ''}${bare ? ' rmv--bare' : ''}${flat ? ' rmv--flat' : ''}`} data-testid={testId ?? 'rmv'} role="group" aria-label={menu.menu.name || t('Role menu')}>
            {flat ? (
                <div className="rmv-head">
                    <h4 className="rmv-name">{menu.menu.name || t('Untitled menu')}</h4>
                    {v.locked ? <p className="rmv-lock" role="status">{v.locked}</p> : <p className="rmv-hint">{v.hint}</p>}
                </div>
            ) : (<>
                {!bare && <h4 className="rmv-name">{menu.menu.name || t('Untitled menu')}</h4>}
                {v.locked ? <p className="rmv-lock" role="status">{v.locked}</p> : !bare && <p className="rmv-hint">{v.hint}</p>}
            </>)}
            {v.options.length === 0 ? <p className="rmv-empty">{t('No roles yet.')}</p> : (
                <ul className="rmv-opts">
                    {v.options.map(o => <li key={o.id}><OptionButton o={o} busy={busy === o.role_id} disabled={!onPick || busy !== null || !o.clickable} onPick={onPick} /></li>)}
                </ul>
            )}
        </div>
    );
};

const OptionButton: React.FC<{ o: OptionView; busy: boolean; disabled: boolean; onPick?: (roleId: string) => void }> = ({ o, busy, disabled, onPick }) => {
    const held = o.state === 'held';
    const title = o.why ?? undefined;
    return (
        <button type="button" className={`rmv-opt${held ? ' is-held' : ''}`} aria-pressed={held} aria-busy={busy || undefined} disabled={disabled}
            title={title} data-state={o.state} onClick={() => onPick?.(o.role_id)}>
            {o.emoji && <span aria-hidden="true">{o.emoji}</span>}
            <span className="rmv-label">{o.label || t('Unnamed')}</span>
            {held && <Check size={13} aria-hidden="true" />}
            {!held && (o.state === 'locked' || o.state === 'full' || o.state === 'at_max') && <Lock size={12} aria-hidden="true" />}
            {o.remaining !== null && !held && o.state !== 'locked' && <span className="rmv-left">{t('{remaining} left', { remaining: o.remaining })}</span>}
            {title && <span className="sr-only">. {title}</span>}
        </button>
    );
};
