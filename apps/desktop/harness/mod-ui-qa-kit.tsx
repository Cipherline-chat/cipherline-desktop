/* eslint-disable -- visual harness, not shipped */
import React, { useState } from 'react';
import { Radar, ShieldCheck, Link as LinkIcon, Zap } from 'lucide-react';
import { ClSelect, ClToggle, ClFilterMenu } from '../src/components/cl';
import {
    SettingRow, PageHeader, ModuleCard, SentenceRule, SentenceNumber, SentenceUnit, ActionChips, ScopePicker, KitNote,
} from '../src/components/server/kit/ModKit';
import { TypeToConfirmDialog } from '../src/components/server/kit/TypeToConfirmDialog';
import { EVERYWHERE, type ScopeValue, type SentenceUnitId } from '../src/components/server/kit/sentence';

/** The shared moderation controls over a scrolling pane, to show placement: menus portal out of the scroll box, flip, and end-align. */
export const KitGallery: React.FC<{ confirm?: boolean }> = ({ confirm }) => {
    const [a, setA] = useState(5); const [b, setB] = useState(10); const [u, setU] = useState<SentenceUnitId>('seconds');
    const [chips, setChips] = useState([{ id: 'slow', label: 'Slow them down', detail: '30 s', tone: 'warn' as const }, { id: 'warn', label: 'Warn', tone: 'neutral' as const }]);
    const [scope, setScope] = useState<ScopeValue>({ mode: 'only', ids: ['c1', 'c2', 'c3'] });
    const [cats, setCats] = useState<string[]>([]); const [who, setWho] = useState<string[]>([]);
    const [sel, setSel] = useState('a'); const [on, setOn] = useState(true);
    const channels = [{ id: 'c1', name: '#general' }, { id: 'c2', name: '#memes' }, { id: 'c3', name: '#announcements' }, { id: 'c4', name: '#off-topic' }];
    return (
        <div style={{ position: 'fixed', inset: 0, background: 'var(--cl-deep)', color: 'var(--cl-text)', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '20px 28px 0' }}><PageHeader title="Safety" subtitle="Controls from the moderation kit" onHelp={() => {}} actions={<ClFilterMenu label="Export" options={[{ value: 'csv', label: 'CSV file' }, { value: 'json', label: 'JSON file' }]} value={[]} onChange={() => {}} align="end" />} /></div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 28px 28px' }} data-testid="kit-scroll">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: 14, marginBottom: 18 }}>
                    <ModuleCard icon={<LinkIcon size={16} />} title="Join checks" tone="on" summary="New accounts under 1 day old wait for approval." enabled onToggle={() => {}} onSetUp={() => {}} />
                    <ModuleCard icon={<Radar size={16} />} title="Spam and raids" tone="attention" statusLabel="Needs attention" summary="20 people joining in a minute locks the server for 30 minutes." enabled={on} onToggle={setOn} onSetUp={() => {}} />
                    <ModuleCard icon={<ShieldCheck size={16} />} title="Rogue-moderator protection" tone="test" summary="Watching only. Nothing is blocked yet." enabled onToggle={() => {}} onSetUp={() => {}} />
                    <ModuleCard icon={<Zap size={16} />} title="Reaction spam" tone="off" summary="Off." enabled={false} onToggle={() => {}} />
                </div>
                <SentenceRule title="Message flood" enabled={on} onToggle={setOn}
                    when={<>A member sends <SentenceNumber value={a} min={1} max={100} onChange={setA} label="Messages" /> messages in <SentenceNumber value={b} min={1} max={3600} onChange={setB} label="Window" /> <SentenceUnit value={u} onChange={setU} label="Unit" /></>}
                    then={<ActionChips chips={chips} available={[{ id: 'slow', label: 'Slow them down', tone: 'warn' }, { id: 'warn', label: 'Warn' }, { id: 'timeout', label: 'Time out', tone: 'warn' }, { id: 'ban', label: 'Ban', tone: 'danger' }]} onAdd={id => setChips(c => [...c, { id, label: id, tone: 'neutral' as const } as any])} onRemove={id => setChips(c => c.filter(x => x.id !== id))} onConfigure={() => {}} />}
                    where={<ScopePicker value={scope} onChange={setScope} options={channels} noun={{ one: 'channel', many: 'channels' }} note="Owners and admins are never punished automatically." />} />
                <div style={{ marginTop: 16 }}>
                    <SettingRow label="Account age" hint="Accounts younger than this wait for approval." changed><ClSelect options={[{ value: 'a', label: '1 day' }, { value: 'b', label: '1 week' }]} value={sel} onChange={setSel} /></SettingRow>
                    <SettingRow label="When a raid is detected" hint="What happens when joins spike."><ClSelect options={[{ value: 'a', label: 'Lock the server down' }, { value: 'b', label: 'Only tell moderators' }]} value={sel} onChange={setSel} /></SettingRow>
                    <SettingRow label="Slow mode in a lockdown"><ClSelect options={[{ value: 'a', label: '30 seconds' }, { value: 'b', label: 'Off' }]} value={sel} onChange={setSel} /></SettingRow>
                    <SettingRow label="Moderators must give a reason" hint="Every kick, ban and timeout asks for one."><ClToggle checked={on} onChange={setOn} aria-label="Reason required" /></SettingRow>
                    <SettingRow label="Filters" wide hint="Right-aligned menus open inward and never run off the window."><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <ClFilterMenu label="Category" noun="categories" multi options={['Members', 'Messages', 'Channels', 'Roles', 'Safety & reports'].map(x => ({ value: x, label: x, description: `${x} actions` }))} value={cats} onChange={setCats} />
                        <ClFilterMenu label="Done by" options={['Elena', 'Kenji', 'Priya', 'Dex'].map(x => ({ value: x, label: x }))} value={who} onChange={setWho} clearLabel="Anyone" align="end" />
                    </div></SettingRow>
                </div>
                <div style={{ marginTop: 14 }}><KitNote tone="caution">Filters run on each member's own device, so a determined person can still read what they hide.</KitNote></div>
                <div style={{ height: 400 }} />
            </div>
            {confirm && <TypeToConfirmDialog open onClose={() => {}} onConfirm={() => {}} title="Delete 120 messages?" message="They are removed for everyone in #memes." expected="120" confirmLabel="Delete 120 messages" hint="Deleted messages can't be brought back." />}
        </div>
    );
};
