/** One made-up server: invented people, every state a call channel can be in. */
export const ME = 'me';
export const PEOPLE: Array<[id: string, name: string, role?: 'admins' | 'mods']> = [
    [ME, 'Robin', 'mods'], ['elena', 'Elena', 'mods'], ['kenji', 'kenji', 'admins'], ['mira', 'mira_b'], ['sam', 'Sam'], ['wren', 'wren'],
    ['priya', 'Priya'], ['tomas', 'tomasz'], ['hana', 'hana'], ['noor', 'Noor'], ['theo', 'theo.w'], ['jun', 'Jun'], ['rio', 'Rio'], ['okoye', 'okoye'],
    ['ada', 'Ada'], ['blake', 'blake'], ['avery', 'Avery'], ['casey', 'casey_k'], ['devon', 'Devon', 'mods'], ['emery', 'emery'], ['finley', 'Finley'],
    ['gale', 'gale'], ['harper', 'Harper', 'admins'], ['indy', 'indy'], ['jordan', 'Jordan'], ['kai', 'kai'], ['lane', 'Lane'], ['marlow', 'marlow'],
    ['nova', 'Nova'], ['quinn', 'quinn'], ['reese', 'Reese'], ['sasha', 'sasha'], ['toby', 'Toby'], ['uma', 'uma'],
];
export const NAME = Object.fromEntries(PEOPLE.map(([id, n]) => [id, n])) as Record<string, string>;
export const ROLE = Object.fromEntries(PEOPLE.map(([id, , r]) => [id, r])) as Record<string, string | undefined>;

export interface MockCall { id: string; name: string; people: string[]; since: string; mins: number; mine?: boolean }
export interface MockChannel { id: string; name: string; parent: string | null; pos: number; calls: MockCall[]; limit?: number; locked?: boolean }
export const CALLS: Record<string, MockChannel> = Object.fromEntries(([
    { id: 'porch', name: 'Front Porch', parent: null, pos: 3000, calls: [{ id: 'c1', name: "Sam's Call", people: ['sam', 'wren'], since: '12:40', mins: 12 }] },
    { id: 'hangout', name: 'Hangout', parent: 'community', pos: 2000, calls: [{ id: 'c2', name: 'Late night chat', people: [ME, 'elena', 'kenji', 'mira'], since: '1:12:08', mins: 72, mine: true }] },
    { id: 'study', name: 'Quiet Study', parent: 'community', pos: 4000, calls: [] },
    { id: 'watch', name: 'Watch Room', parent: 'community', pos: 6000, calls: [
        { id: 'c3', name: 'Movie night', people: ['priya', 'tomas', 'hana'], since: '38:15', mins: 38 },
        { id: 'c4', name: 'Anime rewatch', people: ['noor', 'theo'], since: '9:02', mins: 9 }] },
    { id: 'ranked', name: 'Ranked', parent: 'games', pos: 2000, limit: 5, calls: [{ id: 'c5', name: 'Ranked grind', people: ['jun', 'rio', 'okoye', 'ada', 'blake'], since: '8:31', mins: 8 }] },
    { id: 'raid', name: 'Raid Night', parent: 'games', pos: 3000, calls: [{ id: 'c6', name: 'Raid Night', people: ['devon', 'avery', 'casey', 'emery', 'finley', 'gale', 'harper', 'indy', 'jordan', 'kai', 'lane', 'marlow', 'nova', 'quinn'], since: '41:08', mins: 41 }] },
    { id: 'officers', name: 'Guild Officers', parent: 'games', pos: 5000, locked: true, calls: [] },
    { id: 'tabletop', name: 'Saturday Tabletop Campaign', parent: 'games', pos: 6000, calls: [] },
] as MockChannel[]).map(c => [c.id, c]));

export interface Flags { speaking?: boolean; muted?: boolean; deafened?: boolean; share?: boolean; cam?: boolean }
export const FLAGS: Record<string, Flags> = {
    elena: { speaking: true }, kenji: { muted: true }, mira: { share: true }, wren: { muted: true }, priya: { share: true }, tomas: { muted: true },
    theo: { speaking: true }, rio: { speaking: true }, okoye: { muted: true }, devon: { share: true }, avery: { speaking: true }, casey: { muted: true },
    gale: { deafened: true }, jordan: { muted: true }, kai: { cam: true }, nova: { muted: true },
};
