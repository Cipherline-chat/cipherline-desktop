/* eslint-disable -- harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import axios from 'axios';
import { Lock, Volume2 } from 'lucide-react';
import '../src/index.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import '../src/styles/theme-midnight.css';
import '../src/styles/theme-contrast.css';
import '../src/styles/mod-lockdown.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import { DndContext } from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { RailTrack } from '../src/components/rail/RailTrack';
import { RailHoverTip, railHoverTip } from '../src/components/rail/RailHoverTip';
import { RailPartyBadge } from '../src/components/rail/RailPartyBadge';
import { ServerFolderTile } from '../src/components/rail/ServerFolderTile';
import { ServerFolderPopover } from '../src/components/rail/ServerFolderPopover';
import { RailBadge } from '../src/components/RailBadge';
import { useServerParties } from '../src/miniapps/runtime/serverParty';

/**
 * The server rail with the game badge: the REAL hook (its one request answered here), badge, folder tile, folder popover and
 * hover card. Tiles repeat Dashboard's own markup for the other badges. ?theme=dark|light|midnight|contrast &pop=1
 */
axios.defaults.adapter = async (config: any) => ({
    status: 200, statusText: 'OK', headers: {}, config,
    data: { poll_ms: 0, servers: [
        { server_id: 's1', count: 2, apps: ['Table Flip'], people: [{ name: 'Maya' }, { name: 'Jordan' }] },
        { server_id: 's2', count: 9, apps: ['Watch Party', 'Party Box'], people: ['Sam', 'Priya', 'Alex', 'A very long nickname that keeps on going', 'Kit', 'Noor'].map((name) => ({ name })) },
        { server_id: 's4', count: 1, apps: ['Word Noodle'], people: [{ name: 'Sam' }] },
        { server_id: 's5', count: 3, apps: ['Party Box'], people: [{ name: 'Ola' }] },
    ] },
});
const COLORS = ['#3B82F6', '#A855F7', '#F59E0B', '#10B981', '#EC4899', '#6366F1'];
const Icon = ({ i }: { i: number }) => <span style={{ width: '100%', height: '100%', borderRadius: 10, background: COLORS[i % 6], color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 600, fontSize: 13 }}>{`S${i}`}</span>;
/** s1 game only · s2 game + call + unread · s3 call only · folder of s4, s5. */
const CALL = new Set([2, 3]);
const q = new URLSearchParams(location.search);

function App() {
    const parties = useServerParties('t', 'me', 's1,s2,s3,s4,s5');
    const n = (i: number) => parties.get(`s${i}`)?.count ?? 0;
    const [open, setOpen] = React.useState(q.get('pop') === '1');
    const box = React.useRef<HTMLDivElement>(null);
    const folder: any = { id: 'f', name: 'Games', serverIds: ['s4', 's5'] };
    return (
        <div style={{ display: 'flex', height: '100vh' }}>
            <nav className="app-rail" style={{ width: 72, height: '100%', background: 'var(--cl-abyss)', borderRight: '1px solid var(--cl-border)', display: 'flex', flexDirection: 'column', alignItems: 'center', minHeight: 0, paddingTop: 12 }}>
                <RailTrack scroll activeIndex={0}>
                    {[1, 2, 3].map((i) => {
                        const p = parties.get(`s${i}`);
                        return (
                            <div key={i} className="relative group" data-rail-id={`srv:s${i}`}>
                                <div className="relative" onMouseLeave={() => railHoverTip.set(null)} data-testid={`tile-${i}`} onMouseEnter={(e) => railHoverTip.set({
                                    name: `Server ${i}`, anchor: (e.currentTarget as HTMLElement).getBoundingClientRect(), muted: false,
                                    call: CALL.has(i) ? { names: ['Maya'], overflow: 0, total: 1 } : null,
                                    party: p ? { names: p.names.slice(0, 5), overflow: Math.max(0, p.count - Math.min(p.names.length, 5)), total: p.count, apps: p.apps } : null,
                                })}>
                                    <button style={{ width: 44, height: 44, border: 'none', background: 'none', padding: 2 }}><Icon i={i} /></button>
                                    {i === 2 && <span className="absolute z-10 pointer-events-none" style={{ inset: -7 }}><RailBadge badge={{ count: 12, tone: 'alert' } as any} className="pointer-events-none" /></span>}
                                    {CALL.has(i) && (
                                        <div className="absolute -top-0.5 -left-1 z-10 pointer-events-none flex items-center justify-center rounded-full bg-cl-lume text-cl-on-lume ring-2 ring-[color:var(--cl-abyss)]" style={{ width: 16, height: 16 }}>
                                            <Volume2 size={9} strokeWidth={2.75} aria-hidden />
                                        </div>
                                    )}
                                    {p && <RailPartyBadge label={`${p.count} playing`} />}
                                    {i === 2 && <span className="ld-rail-lock" aria-hidden="true"><Lock size={10} strokeWidth={2.6} /></span>}
                                </div>
                            </div>
                        );
                    })}
                    {q.get('many') === '1' && Array.from({ length: 12 }, (_, k) => k + 10).map((i) => (
                        <div key={i} className="relative group" data-rail-id={`srv:s${i}`}>
                            <div className="relative">
                                <button style={{ width: 44, height: 44, border: 'none', background: 'none', padding: 2 }}><Icon i={i} /></button>
                                <span className="absolute z-10 pointer-events-none" style={{ inset: -7 }}><RailBadge badge={{ count: 3, tone: 'alert' } as any} className="pointer-events-none" /></span>
                                <div className="absolute -top-0.5 -left-1 z-10 pointer-events-none flex items-center justify-center rounded-full bg-cl-lume text-cl-on-lume ring-2 ring-[color:var(--cl-abyss)]" style={{ width: 16, height: 16 }}><Volume2 size={9} strokeWidth={2.75} aria-hidden /></div>
                                <RailPartyBadge label="playing" />
                            </div>
                        </div>
                    ))}
                    <div ref={box} data-rail-id="folder:f">
                        <ServerFolderTile folder={folder} open={open} containsActive={false} badge={{ count: 3, tone: 'alert' } as any} callCount={1} partyCount={n(4) + n(5)}
                            renderMini={(id) => <Icon i={Number(id.slice(1))} />} onToggle={() => setOpen(!open)} onContextMenu={() => {}} />
                    </div>
                </RailTrack>
            </nav>
            <div style={{ flex: 1, background: 'var(--cl-deep)' }} />
            {open && box.current && (
                <ServerFolderPopover folder={folder} servers={[{ id: 's4', name: 'Server 4' }, { id: 's5', name: 'Server 5' }] as any}
                    renderIcon={(id: string) => <Icon i={Number(id.slice(1))} />} getBadge={(id: string) => ({ count: id === 's4' ? 3 : 12, tone: 'alert' } as any)} getCallCount={(id: string) => (id === 's4' ? 1 : 0)}
                    getPartyCount={(id: string) => n(Number(id.slice(1)))} activeServerId={null} initialRename={false}
                    onClose={() => setOpen(false)} onOpenServer={() => {}} onRename={() => {}} onServerContextMenu={() => {}} dropLineFor={() => null} dragActiveKey={null} dragOverKey={null} lastDragEndAt={{ current: 0 }} />
            )}
            <RailHoverTip />
        </div>
    );
}

const theme = q.get('theme') ?? 'dark';
const setPref = (engine as any).setThemePreference;
if (setPref) void setPref(theme, {}); else engine.applyTheme(themes.resolveTheme(theme as any));
createRoot(document.getElementById('root')!).render(<DndContext><SortableContext items={[]}><App /></SortableContext></DndContext>);
