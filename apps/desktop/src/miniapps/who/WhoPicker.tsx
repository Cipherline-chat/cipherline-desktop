/**
 * Roles and members of one server, picked with chips and a search. Cipherline draws it (who can see a form, contract §26;
 * who can do something, §41); no app ever sees what is picked.
 */
import React, { useMemo } from 'react';
import { X } from 'lucide-react';
import { ClSelect, type ClSelectOption } from '../../components/cl';
import { EncryptedAvatar } from '../../components/EncryptedAvatar';
import type { useServerRoster } from '../../hooks/useServerRoster';
import { t } from '../../i18n';

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const hex = (c: number) => (c >= 0 ? `#${c.toString(16).padStart(6, '0')}` : undefined);

type Roster = ReturnType<typeof useServerRoster>;

/** The roles and members of a picked list that are still here. Somebody who left is not offered and not shown. */
export function pickedOf(roster: Roster, roleIds: string[], userIds: string[]) {
    const roles = (roster?.roles ?? []).filter((r) => !r.is_everyone).slice().sort((a, b) => b.position - a.position);
    const members = new Map((roster?.members ?? []).map((m) => [m.user_id, { name: m.nickname || m.username, avatar: m.avatar_url }]));
    return { roles, members, pickedRoles: roles.filter((r) => roleIds.includes(r.role_id)), pickedMembers: roster ? userIds.filter((u) => members.has(u)) : [] };
}

export const WhoPicker: React.FC<{
    roster: Roster;
    token: string;
    /** Accessible name of the list of chips. */
    label: string;
    roleIds: string[];
    userIds: string[];
    onRoles: (f: (l: string[]) => string[]) => void;
    onPeople: (f: (l: string[]) => string[]) => void;
}> = ({ roster, token, label, roleIds, userIds, onRoles: setRoleIds, onPeople: setUserIds }) => {
    const { roles, members, pickedRoles, pickedMembers } = useMemo(() => pickedOf(roster, roleIds, userIds), [roster, roleIds, userIds]);
    const options = useMemo(() => {
        const out: Array<ClSelectOption<string> & { text: string }> = [];
        for (const r of roles) {
            if (roleIds.includes(r.role_id)) continue;
            out.push({ value: `role:${r.role_id}`, text: r.name, label: (
                <span className="mapp-aud-option"><span className="mapp-who-dot" style={{ background: hex(r.color) }} aria-hidden="true" /><span>{r.name}</span></span>
            ) });
        }
        for (const [id, m] of members) {
            if (userIds.includes(id)) continue;
            out.push({ value: `member:${id}`, text: m.name, label: (
                <span className="mapp-aud-option"><EncryptedAvatar attachmentId={m.avatar} token={token} userId={id} disableClickProfile className="mapp-aud-face" fallbackSize={10} /><span>{m.name}</span></span>
            ) });
        }
        return out;
    }, [roles, members, roleIds, userIds, token]);

    const add = (v: string) => {
        const id = v.slice(v.indexOf(':') + 1);
        if (v.startsWith('role:')) setRoleIds((l) => [...l, id]);
        else if (v.startsWith('member:')) setUserIds((l) => [...l, id]);
    };
    return (
        <>
                    {(pickedRoles.length > 0 || pickedMembers.length > 0) && (
                        <div className="mapp-who-chips" aria-label={label}>
                            {pickedRoles.map((r) => (
                                <span key={r.role_id} className="mapp-who-chip" data-testid="mapp-who-chip">
                                    <span className="mapp-who-dot" style={{ background: hex(r.color) }} aria-hidden="true" />
                                    <span className="mapp-who-chip-name">{r.name}</span>
                                    <button type="button" className="mapp-who-x" aria-label={t('Remove {name}', { name: r.name })} onClick={() => setRoleIds((l) => l.filter((x) => x !== r.role_id))}><X size={11} aria-hidden="true" /></button>
                                </span>
                            ))}
                            {pickedMembers.map((id) => {
                                const m = members.get(id)!;
                                return (
                                    <span key={id} className="mapp-who-chip is-member" data-testid="mapp-who-chip">
                                        <EncryptedAvatar attachmentId={m.avatar} token={token} userId={id} disableClickProfile className="mapp-aud-face" fallbackSize={10} />
                                        <span className="mapp-who-chip-name">{m.name}</span>
                                        <button type="button" className="mapp-who-x" aria-label={t('Remove {name}', { name: m.name })} onClick={() => setUserIds((l) => l.filter((x) => x !== id))}><X size={11} aria-hidden="true" /></button>
                                    </span>
                                );
                            })}
                        </div>
                    )}
                    <ClSelect<string>
                        ariaLabel={t('Add a role or member')}
                        placeholder={roster ? t('Add a role or member') : t('Loading…')}
                        disabled={!roster}
                        options={options}
                        value={'' as string}
                        onChange={add}
                        search={{
                            filter: (opts, q) => opts.filter((o) => fold((o as { text?: string }).text ?? '').includes(fold(q))),
                            placeholder: t('Search roles and members'),
                            rowHeight: 34,
                        }}
                    />
        </>
    );
};
