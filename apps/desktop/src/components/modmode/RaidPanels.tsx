import React, { useMemo, useRef, useState } from 'react';
import { Check, HeadphoneOff, MicOff, PhoneOff } from 'lucide-react';
import {
    AGE_BUCKETS, AGE_LABEL, AGE_SHORT, JOIN_CHART_SPAN_MS, isNewAccount,
    type AgeBucket, type JoinBin, type MemberFacts, type RaidJoin, type RaidSignals, type Threat, type ThreatLevel,
} from './raidSignals';
import { ago } from './raidFormat';
import { t } from '../../i18n';

/** How a click on a person should act, shared by every list in the view. */
export interface PersonActions {
    nameOf: (id: string) => string;
    isSelected: (id: string) => boolean;
    isSelectable: (id: string) => boolean;
    isModerator: (id: string) => boolean;
    /** Plain click: open the user card. Shift: range. Ctrl/Cmd: toggle. */
    onPersonClick: (id: string, e: React.MouseEvent | React.KeyboardEvent, order: readonly string[]) => void;
    onToggle: (id: string) => void;
}

export function ThreatBadge({ level }: { level: ThreatLevel }) {
    return <span className={`rv-threat is-${level}`} data-testid="rv-threat" role="status" aria-live="polite"><span className="rv-dot" aria-hidden="true" />{level}</span>;
}

// ── Threat panel ─────────────────────────────────────────────────────────────

export function ThreatPanel({ threat, signals, ageCounts }: { threat: Threat; signals: RaidSignals; ageCounts: Record<AgeBucket, number> | null }) {
    const share = signals.joinAgeShare;
    return (
        <section className="rv-panel" aria-labelledby="rv-threat-h">
            <div className="rv-ph"><h3 id="rv-threat-h">{t('Threat')}</h3><ThreatBadge level={threat.level} /></div>
            {threat.reasons.length === 0
                ? <p className="rv-empty">{t('Nothing unusual right now.')}</p>
                : (
                    <ul className="rv-reasons" aria-label={t('Why')}>
                        {threat.reasons.map(r => <li key={r.key}><span className="rv-pts">+{r.points}</span><span>{r.label}</span></li>)}
                    </ul>
                )}
            <div className="rv-stats">
                <div className="rv-stat"><span>{t('Messages / sec')}</span><b>{signals.msgsPerSec.toFixed(1)}</b></div>
                <div className="rv-stat"><span>{t('Joins / min')}</span><b>{signals.joinsPerMin}</b></div>
                <div className="rv-stat"><span>{t('Joins, 10 min')}</span><b>{signals.joins10m}</b></div>
                <div className="rv-stat"><span>{t('New accounts')}</span><b>{signals.joins10m ? `${Math.round(signals.newShare * 100)}%` : '–'}</b></div>
                <div className="rv-stat"><span>{t('Same text')}</span><b>{signals.copyPasteAccounts}</b></div>
                <div className="rv-stat"><span>{t('Ghost pings')}</span><b>{signals.ghostPings10m}</b></div>
            </div>
            <div className="rv-agebar" role="img" aria-label={t('Account age of recent joins: {map}', { map: AGE_BUCKETS.map(b => `${AGE_LABEL[b]} ${Math.round(share[b] * 100)}%`).join(', ') })}>
                {AGE_BUCKETS.map(b => <i key={b} className={`rv-a-${b}`} style={{ width: `${share[b] * 100}%` }} />)}
            </div>
            <div className="rv-legend" aria-hidden="true">
                {AGE_BUCKETS.map(b => <span key={b}><i className={`rv-sw rv-a-${b}`} />{AGE_SHORT[b]} {signals.joins10m ? `${Math.round(share[b] * 100)}%` : ''}</span>)}
            </div>
            {ageCounts && (
                <p className="rv-help" style={{ marginTop: 8 }}>
                    {t('Whole server: {lt1h} \'<\'1h · {lt1d} \'<\'1d · {lt30d} \'<\'30d accounts', { lt1h: ageCounts.lt1h, lt1d: ageCounts.lt1d, lt30d: ageCounts.lt30d })}</p>
            )}
        </section>
    );
}

// ── Joins chart (drag across it to pick a wave) ──────────────────────────────

const VB_W = 200, VB_H = 100;

export function JoinsChart({ bins, now, onWave }: { bins: JoinBin[]; now: number; onWave: (t0: number, t1: number) => void }) {
    const ref = useRef<SVGSVGElement>(null);
    const [brush, setBrush] = useState<{ a: number; b: number } | null>(null);
    const drag = useRef<{ a: number; id: number } | null>(null);
    const max = Math.max(4, ...bins.map(b => b.total));
    const bw = VB_W / bins.length;
    const xToFrac = (clientX: number) => {
        const r = ref.current?.getBoundingClientRect();
        if (!r || r.width === 0) return 0;
        return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    };
    const fracToT = (f: number) => now - JOIN_CHART_SPAN_MS + f * JOIN_CHART_SPAN_MS;
    const finish = (a: number, b: number) => {
        let lo = Math.min(a, b), hi = Math.max(a, b);
        if (hi - lo < 0.01) { // a click: the whole bin under the pointer
            const i = Math.min(bins.length - 1, Math.floor(lo * bins.length));
            lo = i / bins.length; hi = (i + 1) / bins.length;
        }
        setBrush({ a: lo, b: hi });
        onWave(fracToT(lo), fracToT(hi));
    };
    const total = bins.reduce((a, b) => a + b.total, 0);
    return (
        <div
            className="rv-chart"
            tabIndex={0}
            role="group"
            aria-label={t('Joins in the last 10 minutes: {total}. Drag across the chart to pick a join wave. Enter picks the last 2 minutes.', { total })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); finish(0.8, 1); } }}
            data-testid="rv-joins-chart"
        >
            <svg
                ref={ref}
                viewBox={`0 0 ${VB_W} ${VB_H}`}
                preserveAspectRatio="none"
                onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); const a = xToFrac(e.clientX); drag.current = { a, id: e.pointerId }; setBrush({ a, b: a }); }}
                onPointerMove={(e) => { if (drag.current) setBrush({ a: drag.current.a, b: xToFrac(e.clientX) }); }}
                onPointerUp={(e) => { const d = drag.current; drag.current = null; if (d) finish(d.a, xToFrac(e.clientX)); }}
                onPointerCancel={() => { drag.current = null; }}
            >
                {[0.25, 0.5, 0.75].map(f => <line key={f} className="b-grid" x1={0} x2={VB_W} y1={VB_H * f} y2={VB_H * f} />)}
                {bins.map((b, i) => {
                    let y = VB_H;
                    return (
                        <g key={i}>
                            <title>{t('{total, plural, one {{ago}–{ago2} ago: # join ({map})} other {{ago}–{ago2} ago: # joins ({map})}}', { ago: ago(now - b.t1), ago2: ago(now - b.t0), map: AGE_BUCKETS.map(k => `${AGE_SHORT[k]} ${b.counts[k]}`).join(', '), total: b.total })}</title>
                            {AGE_BUCKETS.map(k => {
                                const h = (b.counts[k] / max) * (VB_H - 4);
                                if (h <= 0) return null;
                                y -= h;
                                return <rect key={k} className={`b-${k}`} x={i * bw + 0.6} width={bw - 1.2} y={y} height={h} rx={0.8} />;
                            })}
                        </g>
                    );
                })}
                {brush && <rect className="rv-brush" x={Math.min(brush.a, brush.b) * VB_W} width={Math.max(0.5, Math.abs(brush.b - brush.a) * VB_W)} y={0} height={VB_H} />}
            </svg>
            <div className="rv-chart-axis" aria-hidden="true"><span>{t('10 min ago')}</span><span>{t('5 min')}</span><span>{t('now')}</span></div>
            <div className="rv-legend" aria-hidden="true" style={{ marginTop: 4 }}>
                {AGE_BUCKETS.map(b => <span key={b}><i className={`rv-sw rv-a-${b}`} />{AGE_SHORT[b]}</span>)}
            </div>
        </div>
    );
}

// ── A person row (shared by every list) ──────────────────────────────────────

export function PersonRow({ id, order, act, badges, sub, testId }: {
    id: string; order: readonly string[]; act: PersonActions; badges?: React.ReactNode; sub?: React.ReactNode; testId?: string;
}) {
    const sel = act.isSelected(id);
    const can = act.isSelectable(id);
    return (
        <li>
            <div className={`rv-row${sel ? ' is-sel' : ''}${can ? '' : ' is-locked'}`} data-testid={testId} data-uid={id}>
                <button
                    type="button"
                    className="rv-check"
                    role="checkbox"
                    aria-checked={sel}
                    aria-label={can ? t('Select {id}', { id: act.nameOf(id) }) : t('{id} cannot be selected', { id: act.nameOf(id) })}
                    disabled={!can}
                    onClick={(e) => { e.stopPropagation(); if (e.shiftKey) act.onPersonClick(id, e, order); else act.onToggle(id); }}
                    style={{ border: 0, cursor: can ? 'pointer' : 'default', background: sel ? undefined : 'none', opacity: can ? 1 : 0.35 }}
                >
                    {sel && <Check size={11} strokeWidth={3.2} />}
                </button>
                <button type="button" className="rv-name" style={{ border: 0, background: 'none', color: 'inherit', font: 'inherit', fontWeight: 800, textAlign: 'left', cursor: 'pointer', padding: 0 }}
                    onClick={(e) => act.onPersonClick(id, e, order)} title={act.nameOf(id)}>
                    {act.nameOf(id)}
                </button>
                {act.isModerator(id) && <span className="rv-badge is-mod">{t('MOD')}</span>}
                {badges}
                {sub != null && <span className="rv-sub">{sub}</span>}
            </div>
        </li>
    );
}

export function PersonBadges({ f, now }: { f: MemberFacts | undefined; now: number }) {
    if (!f) return null;
    const fresh = f.joinedAt != null && now - f.joinedAt <= 10 * 60_000;
    return (
        <>
            {f.banned && <span className="rv-badge is-ban">{t('BANNED')}</span>}
            {isNewAccount(f.age) && <span className="rv-badge is-new" title={AGE_LABEL[f.age!]}>{t('NEW {AGE_SHORT}', { AGE_SHORT: AGE_SHORT[f.age!] })}</span>}
            {!isNewAccount(f.age) && fresh && <span className="rv-badge is-left" title={t('Joined in the last 10 minutes')}>{t('JUST JOINED')}</span>}
            {(f.kicks24h ?? 0) > 0 && <span className="rv-badge is-kick">{t('KICKED {kicks24h}× TODAY', { kicks24h: f.kicks24h })}</span>}
            {f.left && <span className="rv-badge is-left">{t('LEFT')}</span>}
        </>
    );
}

// ── Recent joins ─────────────────────────────────────────────────────────────

export function RecentJoins({ joins, facts, now, act, waveIds }: { joins: readonly RaidJoin[]; facts: ReadonlyMap<string, MemberFacts>; now: number; act: PersonActions; waveIds: ReadonlySet<string> }) {
    const rows = useMemo(() => {
        const seen = new Set<string>();
        const out: Array<{ id: string; ts: number }> = [];
        for (let i = joins.length - 1; i >= 0 && out.length < 200; i--) {
            const j = joins[i];
            if (seen.has(j.userId)) continue;
            seen.add(j.userId);
            out.push({ id: j.userId, ts: j.ts });
        }
        // Accounts that left during the window but whose join is older than this session still show, marked LEFT.
        for (const [id, f] of facts) if (f.left && !seen.has(id) && out.length < 200) { seen.add(id); out.push({ id, ts: f.joinedAt ?? 0 }); }
        return out;
    }, [joins, facts]);
    const order = useMemo(() => rows.map(r => r.id), [rows]);
    return (
        <section className="rv-panel" aria-labelledby="rv-joins-h" data-testid="rv-recent-joins">
            <div className="rv-ph"><h3 id="rv-joins-h">{t('Recent joins')}</h3><span className="rv-n">{rows.length}</span></div>
            {rows.length === 0 ? <p className="rv-empty">{t('No joins in the last hour.')}</p> : (
                <ul className="rv-list">
                    {rows.map(r => (
                        <PersonRow key={r.id} id={r.id} order={order} act={act} testId="rv-join-row"
                            badges={<><PersonBadges f={facts.get(r.id)} now={now} />{waveIds.has(r.id) && <span className="rv-badge is-kick" title={t('In a wave you are watching')}>{t('WATCHED')}</span>}</>}
                            sub={r.ts ? ago(now - r.ts) : ''} />
                    ))}
                </ul>
            )}
        </section>
    );
}

// ── Channels ─────────────────────────────────────────────────────────────────

export function ChannelsPanel({ channels, rates }: { channels: ReadonlyArray<{ channel_id: string; name: string; kind?: string }>; rates: ReadonlyMap<string, number> }) {
    const rows = useMemo(() => channels.filter(c => !c.kind || c.kind === 'text')
        .map(c => ({ id: c.channel_id, name: c.name, n: rates.get(c.channel_id) ?? 0 }))
        .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)), [channels, rates]);
    const max = Math.max(10, ...rows.map(r => r.n));
    const active = rows.filter(r => r.n > 0);
    const quiet = rows.length - active.length;
    return (
        <section className="rv-panel" aria-labelledby="rv-ch-h" data-testid="rv-channels">
            <div className="rv-ph"><h3 id="rv-ch-h">{t('Channels · messages / min')}</h3></div>
            {active.length === 0 ? <p className="rv-empty">{t('No messages in the last minute.')}</p> : active.slice(0, 14).map(r => (
                <div key={r.id} className="rv-ch">
                    <span className="rv-ch-name" title={`#${r.name}`}>#{r.name}</span>
                    <span className="rv-ch-bar" aria-hidden="true"><i className={r.n >= 30 ? 'is-hot' : ''} style={{ width: `${Math.min(100, (r.n / max) * 100)}%` }} /></span>
                    <span className="rv-ch-n">{r.n}</span>
                </div>
            ))}
            {quiet > 0 && <p className="rv-help" style={{ marginTop: 6, marginBottom: 0 }}>{t('{quiet, plural, one {# quiet channel. Only channels you can read are counted.} other {# quiet channels. Only channels you can read are counted.}}', { quiet })}</p>}
        </section>
    );
}

// ── Voice ────────────────────────────────────────────────────────────────────

export interface VoiceRoom {
    key: string;
    label: string;
    /** LiveKit room id (voice channel's active session / huddle call id) for mute / deafen; null = not addressable. */
    roomName: string | null;
    target: { kind: 'voice'; channelId: string } | { kind: 'huddle'; callId: string };
    participants: string[];
}

export function VoicePanel({ rooms, since, now, act, canMute, canDisconnect, muteState, onMute, onDeafen, onDisconnect }: {
    rooms: VoiceRoom[];
    since: ReadonlyMap<string, { ts: number; atOpen: boolean }>;
    now: number;
    act: PersonActions;
    canMute: boolean;
    canDisconnect: boolean;
    muteState: (uid: string) => { muted: boolean; deafened: boolean };
    onMute: (room: VoiceRoom, uid: string, on: boolean) => void;
    onDeafen: (room: VoiceRoom, uid: string, on: boolean) => void;
    onDisconnect: (room: VoiceRoom, uid: string) => void;
}) {
    const live = rooms.filter(r => r.participants.length > 0);
    return (
        <section className="rv-panel" aria-labelledby="rv-voice-h" data-testid="rv-voice">
            <div className="rv-ph"><h3 id="rv-voice-h">{t('Voice')}</h3><span className="rv-n">{live.reduce((a, r) => a + r.participants.length, 0)}</span></div>
            {live.length === 0 ? <p className="rv-empty">{t('Nobody is in voice.')}</p> : live.map(room => (
                <div key={room.key} className="rv-vc">
                    <p className="rv-vc-name">{room.label}</p>
                    <ul className="rv-list">
                        {room.participants.map(uid => {
                            const s = since.get(`${room.key}:${uid}`);
                            const dur = s ? `${s.atOpen ? '≥ ' : ''}${ago(now - s.ts)}` : '';
                            const ms = muteState(uid);
                            const name = act.nameOf(uid);
                            return (
                                <PersonRow key={uid} id={uid} order={room.participants} act={act} sub={dur}
                                    badges={(canMute || canDisconnect) && !act.isModerator(uid) ? (
                                        <span className="rv-vact">
                                            {canMute && room.roomName && <button type="button" className={`rv-ico${ms.muted ? ' is-on' : ''}`} aria-pressed={ms.muted} aria-label={(ms.muted ? t('Remove server mute from {name}', { name }) : t('Server mute {name}', { name }))} title={ms.muted ? t('Remove server mute') : t('Server mute')} onClick={() => onMute(room, uid, !ms.muted)}><MicOff size={13} /></button>}
                                            {canMute && room.roomName && <button type="button" className={`rv-ico${ms.deafened ? ' is-on' : ''}`} aria-pressed={ms.deafened} aria-label={(ms.deafened ? t('Remove server deafen from {name}', { name }) : t('Server deafen {name}', { name }))} title={ms.deafened ? t('Remove server deafen') : t('Server deafen')} onClick={() => onDeafen(room, uid, !ms.deafened)}><HeadphoneOff size={13} /></button>}
                                            {canDisconnect && <button type="button" className="rv-ico" aria-label={t('Disconnect {name}', { name })} title={t('Disconnect')} onClick={() => onDisconnect(room, uid)}><PhoneOff size={13} /></button>}
                                        </span>
                                    ) : undefined} />
                            );
                        })}
                    </ul>
                </div>
            ))}
        </section>
    );
}
