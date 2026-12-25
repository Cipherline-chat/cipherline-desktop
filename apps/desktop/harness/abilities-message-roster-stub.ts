/* eslint-disable -- visual harness, not shipped */
const roles = ['Coaches', 'Parents', 'Equipment managers with a very long role name that has to wrap', 'Referees'].map((name, i) => ({ role_id: `r${i}`, name, color: [0x5865f2, 0x3ba55d, 0xf0b232, -1][i], position: 10 - i, is_everyone: false }));
const members = ['Robin', 'Sam', 'Alex Morningstar-Featherington the Third', 'Kit', 'Noor'].map((username, i) => ({ user_id: `u${i}`, username, nickname: null, avatar_url: null, role_ids: [] }));
const roster = { roles, members };
export function useServerRoster() { return roster as any; }
