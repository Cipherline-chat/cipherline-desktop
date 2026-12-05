import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Bot, Copy, Power, Unplug } from 'lucide-react';
import { ClConfirm, ClToggle } from '../cl';
import { useAuth } from '../../contexts/AuthContext';
import { useAiAssistant } from '../../hooks/useAiAssistant';
import { API_BASE } from '../../constants';
import { writeToClipboard } from '../../utils/clipboard';
import { formatClock } from '../../utils/a11y/timeFormat';

/**
 * Settings → Advanced → Connect an AI assistant (docs/plans/mod-phase5b-mcp.md, mod-phase5c-mcp.md). OFF by default; desktop only.
 *
 * Turning it on first shows, in plain words, what the assistant can and cannot do. While on it shows: the connection status, a
 * kill switch, the 14-day auto-off date, the config to paste into Claude Desktop / Claude Code (no secret in it: the bundled
 * relay reads its own key file) or ONE click to add it to Claude Desktop's config (shows the file first, backs it up), the assistants
 * remembered for 30 days (with Forget), a per-server "No AI changes" switch (enforced in the app's main process) and the last things an
 * assistant did ("via AI assistant": tool names only, never content).
 */

const CAN = [
    'Read a server\'s structure: channels, categories and roles, and its protection and rule settings.',
    'Read the audit log, moderation cases and automation run logs. People appear as made-up names (member-7f3a), never real ones, unless you allow a one-time reveal.',
    'Test sample text you or it writes against a server\'s rules, using the rules engine on this computer.',
    'Propose changes: a new server from a template, channels, roles, protection, filters, automations, a welcome, a lockdown. A proposal does nothing until you review it in Cipherline and press Apply.',
];
const CANNOT = [
    'Apply or approve anything itself. Only your click on Apply in Cipherline changes a server.',
    'Kick, ban, warn, time out or delete anyone or anything, send messages or create invites.',
    'Read your messages, direct messages or member lists.',
    'Read the contents of custom word lists. It can send words to add, and never read the list back.',
    'See your password, login or keys. The assistant never gets them; Cipherline does everything itself.',
];

function Copyable({ label, text }: { label: string; text: string }) {
    const [done, setDone] = useState(false);
    return (
        <div style={{ display: 'grid', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <b style={{ fontSize: 13 }}>{label}</b>
                <button
                    type="button" className="sd-opt" style={{ flex: 'none', padding: '2px 10px' }}
                    onClick={() => { void writeToClipboard(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}
                >
                    <span className="sd-opt-head"><Copy size={12} /><b>{done ? 'Copied' : 'Copy'}</b></span>
                </button>
            </div>
            <pre className="sd-mono" style={{ margin: 0, padding: 8, fontSize: 12, overflowX: 'auto', background: 'rgb(var(--cl-bright-rgb) / .06)', borderRadius: 6, userSelect: 'text' }}>{text}</pre>
        </div>
    );
}

interface ServerRow { server_id: string; name: string }

/** Outer shell: without the desktop bridge (web build, older preload) nothing else runs, in particular no auth context is read. */
export const AiAssistantSettings: React.FC = () => {
    if (typeof window === 'undefined' || !window.aiAssistant) {
        return (
            <div className="sd-card" data-labels="Connect an AI assistant">
                <h3>Connect an AI assistant</h3>
                <p className="sd-sub" style={{ margin: 0 }}>Only available in the Cipherline desktop app.</p>
            </div>
        );
    }
    return <AiAssistantCard />;
};

const AiAssistantCard: React.FC = () => {
    const { api, state, refresh } = useAiAssistant();
    const { userId, token } = useAuth();
    const [confirmOn, setConfirmOn] = useState(false);
    const [busy, setBusy] = useState(false);
    const [servers, setServers] = useState<ServerRow[]>([]);
    const [confirmClaude, setConfirmClaude] = useState(false);
    const [claudeNote, setClaudeNote] = useState<string | null>(null);

    useEffect(() => {
        if (!state?.enabled || !token) return;
        let live = true;
        axios.get(`${API_BASE}/servers`, { headers: { Authorization: `Bearer ${token}` }, timeout: 15_000 })
            .then((r) => { if (live && Array.isArray(r.data)) setServers((r.data as ServerRow[]).filter((s) => typeof s.server_id === 'string')); })
            .catch(() => undefined);
        return () => { live = false; };
    }, [state?.enabled, token]);

    if (!api) return null;

    const enabled = state?.enabled === true;
    const turnOn = async () => {
        if (!userId) return;
        setBusy(true);
        try { await api.setEnabled(true, userId); } finally { setBusy(false); setConfirmOn(false); refresh(); }
    };
    const turnOff = async () => {
        setBusy(true);
        try { await api.setEnabled(false, userId ?? ''); } finally { setBusy(false); refresh(); }
    };
    const addToClaude = async () => {
        setBusy(true);
        try {
            const r = await api.writeClaudeConfig();
            const WHY: Record<string, string> = {
                not_installed: 'Claude Desktop was not found on this computer. Use the copy buttons instead.', no_relay: 'This build does not include the connector.',
                invalid_json: 'Claude Desktop’s config file is not valid JSON, so Cipherline left it alone. Fix or remove the file and try again.',
                not_an_object: 'Claude Desktop’s config file is not in the expected format, so Cipherline left it alone.', bad_mcp_servers: 'Claude Desktop’s config has an unexpected "mcpServers" entry, so Cipherline left it alone.',
                write_failed: 'Cipherline could not write the file. Use the copy buttons instead.',
            };
            setClaudeNote(r.ok ? `Added to ${r.path}${r.backup ? ` (a backup of the old file is next to it)` : ''}. Restart Claude Desktop.` : (WHY[r.reason] ?? 'Could not add it.'));
        } catch { setClaudeNote('Could not add it. Use the copy buttons instead.'); } finally { setBusy(false); setConfirmClaude(false); }
    };
    const blocked = new Set(state?.no_ai_servers ?? []);
    const fmt = (t: number) => formatClock(new Date(t), undefined, { year: 'numeric', month: 'short', day: 'numeric' });

    return (
        <div className="sd-card" data-labels="Connect an AI assistant">
            <div className="flex items-center gap-3">
                <span className="sd-tile"><Bot size={16} /></span>
                <div style={{ flex: 1 }}>
                    <h3 style={{ margin: 0 }}>Connect an AI assistant</h3>
                    <p className="sd-sub" style={{ margin: 0 }}>
                        Let an AI assistant on this computer, like Claude, look at servers you manage and help you plan their setup. It stays on this
                        computer, it is off until you turn it on, and it can only propose changes: nothing happens until you review and press Apply.
                    </p>
                </div>
                <ClToggle
                    checked={enabled}
                    disabled={busy || !userId}
                    aria-label="Connect an AI assistant"
                    onChange={(v) => { if (v) setConfirmOn(true); else void turnOff(); }}
                />
            </div>

            {state?.notice && !enabled && <p className="sd-sub" role="status" style={{ marginTop: 12 }}>{state.notice}</p>}
            {state?.error && <p className="sd-sub" role="alert" style={{ marginTop: 12, color: 'var(--cl-danger-text)' }}>{state.error}</p>}

            {!enabled && (
                <div style={{ marginTop: 12, display: 'grid', gap: 6 }}>
                    <p className="sd-sub" style={{ margin: 0 }}>Turning it on shows exactly what an assistant can and cannot do before anything is connected.</p>
                </div>
            )}

            {enabled && state && (
                <div style={{ marginTop: 16, display: 'grid', gap: 16 }}>
                    <div className="sd-row" style={{ borderTop: 'none', padding: 0 }}>
                        <div className="sd-rl">
                            <b>
                                {state.connected.length > 0
                                    ? `Connected: ${state.connected.map((c) => c.name).join(', ')}`
                                    : state.pending.length > 0 ? 'An assistant is waiting for your approval' : state.listening ? 'Ready: no assistant connected' : 'Not listening'}
                            </b>
                            <span>
                                {state.auto_off_at ? `Turns itself off on ${fmt(state.auto_off_at)} if no assistant uses it before then.` : 'Turns itself off after 14 days unused.'}
                            </span>
                        </div>
                        <div className="sd-rc" style={{ display: 'flex', gap: 8 }}>
                            {state.connected.length > 0 && (
                                <button type="button" className="sd-opt" onClick={() => { void api.disconnect('all'); }}>
                                    <span className="sd-opt-head"><Unplug size={13} /><b>Disconnect</b></span>
                                </button>
                            )}
                            <button type="button" className="sd-opt" disabled={busy} onClick={() => { void turnOff(); }}>
                                <span className="sd-opt-head"><Power size={13} /><b>Turn off and disconnect everything</b></span>
                            </button>
                        </div>
                    </div>

                    {!state.relay.available ? (
                        <p className="sd-sub" role="alert" style={{ margin: 0 }}>
                            This build of Cipherline does not include the assistant connector, so there is nothing to add to an assistant yet. Update the app and try again.
                        </p>
                    ) : (
                        <div style={{ display: 'grid', gap: 12 }}>
                            <p className="sd-sub" style={{ margin: 0 }}>
                                Add Cipherline to your assistant with one of these. They contain no password or key. After adding it, start the assistant:
                                Cipherline will ask you to approve the connection and show a short code.
                            </p>
                            {state.claude_config_path && (
                                <div className="sd-row" style={{ borderTop: 'none', padding: 0 }}>
                                    <div className="sd-rl"><b>Add to Claude Desktop in one click</b><span>Cipherline adds one entry to Claude Desktop’s config file, after backing it up.</span></div>
                                    <div className="sd-rc"><button type="button" className="sd-opt" disabled={busy} onClick={() => setConfirmClaude(true)}><span className="sd-opt-head"><b>Add to Claude Desktop</b></span></button></div>
                                </div>
                            )}
                            {claudeNote && <p className="sd-sub" role="status" style={{ margin: 0 }}>{claudeNote}</p>}
                            {state.snippets.claude_desktop && <Copyable label="Claude Desktop (add to claude_desktop_config.json, then restart it)" text={state.snippets.claude_desktop} />}
                            {state.snippets.claude_code && <Copyable label="Claude Code (run in a terminal)" text={state.snippets.claude_code} />}
                            {state.snippets.generic && <Copyable label="Other assistants" text={state.snippets.generic} />}
                        </div>
                    )}

                    <div style={{ display: 'grid', gap: 6 }}>
                        <b style={{ fontSize: 13 }}>What it can and cannot do</b>
                        <ul className="sd-sub" style={{ margin: 0, paddingLeft: 18 }}>{CAN.map((t) => <li key={t}>{t}</li>)}</ul>
                        <ul className="sd-sub" style={{ margin: 0, paddingLeft: 18 }}>{CANNOT.map((t) => <li key={t}><b>Cannot:</b> {t}</li>)}</ul>
                    </div>

                    {(state.remembered?.length ?? 0) > 0 && (
                        <div style={{ display: 'grid', gap: 6 }} data-testid="ai-remembered">
                            <b style={{ fontSize: 13 }}>Remembered assistants</b>
                            <p className="sd-sub" style={{ margin: 0 }}>
                                These connect without asking again until the date shown. The name is whatever the assistant calls itself, so forget one you no longer
                                use. Every change they propose is still reviewed by you.
                            </p>
                            {state.remembered.map((r) => (
                                <div key={r.name} className="sd-row" style={{ borderTop: 'none', padding: '2px 0' }}>
                                    <div className="sd-rl"><b>{r.name}</b><span>Until {fmt(r.until)}</span></div>
                                    <div className="sd-rc"><button type="button" className="sd-opt" onClick={() => { void api.forget(r.name); }}><span className="sd-opt-head"><b>Forget</b></span></button></div>
                                </div>
                            ))}
                        </div>
                    )}

                    {servers.length > 0 && (
                        <div style={{ display: 'grid', gap: 6 }}>
                            <b style={{ fontSize: 13 }}>No AI changes</b>
                            <p className="sd-sub" style={{ margin: 0 }}>
                                Turn this on for a server to stop assistants from changing it at all. They can still read it. It is enforced inside the app, on every
                                step, so a change set already waiting for your review is refused too.
                            </p>
                            {servers.map((s) => (
                                <div key={s.server_id} className="sd-row" style={{ borderTop: 'none', padding: '2px 0' }}>
                                    <div className="sd-rl"><b>{s.name}</b></div>
                                    <div className="sd-rc">
                                        <ClToggle
                                            checked={blocked.has(s.server_id.toLowerCase())}
                                            aria-label={`No AI changes in ${s.name}`}
                                            onChange={(v) => { void api.setNoAiChanges(s.server_id, v); }}
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {state.activity.length > 0 && (
                        <div style={{ display: 'grid', gap: 4 }}>
                            <b style={{ fontSize: 13 }}>Recent activity (via AI assistant)</b>
                            <p className="sd-sub" style={{ margin: 0 }}>What an assistant asked for, never what it saw. Not saved after you quit.</p>
                            <div style={{ maxHeight: 160, overflowY: 'auto', display: 'grid', gap: 2 }}>
                                {state.activity.slice(0, 20).map((a, i) => (
                                    <span key={`${a.at}-${i}`} className="sd-mono" style={{ fontSize: 12 }}>
                                        {formatClock(new Date(a.at), undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })} {a.client}: {a.tool} ({a.outcome}{a.code ? `, ${a.code}` : ''})
                                    </span>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            <ClConfirm
                open={confirmClaude}
                onClose={() => setConfirmClaude(false)}
                onConfirm={() => { void addToClaude(); }}
                title="Add Cipherline to Claude Desktop?"
                confirmLabel="Add it"
                cancelLabel="Not now"
                loading={busy}
                message={(
                    <div style={{ display: 'grid', gap: 8 }}>
                        <p style={{ margin: 0 }}>Cipherline will add one "cipherline" entry to this file, keeping everything else in it. The old file is copied next to it first.</p>
                        <pre className="sd-mono" style={{ margin: 0, fontSize: 12, userSelect: 'text', wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>{state?.claude_config_path}</pre>
                        <p style={{ margin: 0, opacity: 0.8 }}>The entry holds the connector’s location only. It never contains a password, token or key.</p>
                    </div>
                )}
            />
            <ClConfirm
                open={confirmOn}
                onClose={() => setConfirmOn(false)}
                onConfirm={() => { void turnOn(); }}
                title="Turn on AI assistant access?"
                confirmLabel="Turn on"
                cancelLabel="Not now"
                loading={busy}
                message={(
                    <div style={{ display: 'grid', gap: 10 }}>
                        <p style={{ margin: 0 }}>An assistant you run on this computer will be able to connect, but only after you approve each connection here in Cipherline.</p>
                        <div>
                            <b>It can</b>
                            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{CAN.map((t) => <li key={t}>{t}</li>)}</ul>
                        </div>
                        <div>
                            <b>It cannot</b>
                            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{CANNOT.map((t) => <li key={t}>{t}</li>)}</ul>
                        </div>
                        <p style={{ margin: 0, opacity: 0.8 }}>
                            What it reads is sent to the company that runs the assistant, like anything else you tell it. It turns itself off after 14 days unused,
                            or when you sign out. You can turn it off here at any time.
                        </p>
                    </div>
                )}
            />
        </div>
    );
};

export default AiAssistantSettings;
