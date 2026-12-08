import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Globe, RefreshCw, Unplug } from 'lucide-react';
import { ClConfirm } from '../cl';
import { useAuth } from '../../contexts/AuthContext';
import { writeToClipboard } from '../../utils/clipboard';
import { formatClock } from '../../utils/a11y/timeFormat';
import { mcpConnectorUrl, realCloudApi, type CloudApi, type CloudConnection } from '../../utils/mcpAssistant/cloudApi';
import * as i18n from '../../i18n';

/**
 * Settings → Advanced → "Use from ChatGPT or Claude on the web" (docs/plans/cloud-mcp.md section 8). The address to paste into the assistant
 * (`<MCP_PUBLIC_URL>/mcp`), how to add it in Claude and in ChatGPT, and the assistants connected to this account (`GET /v1/ai/connections`) with
 * Disconnect. There is nothing to switch on here: connecting happens in the assistant, the consent page is on
 * cipherline.chat, and every change it drafts is reviewed and applied in this app (CloudReviewHost).
 *
 * When the API has the connector switched off (`GET /v1/ai/connections` answers 404), the card says it is not available yet instead of showing
 * an address that would not work.
 */

const CLAUDE_STEPS = [
    i18n.msg('In Claude, open Settings, then Connectors, and choose Add custom connector.'),
    i18n.msg('Name it Cipherline, paste the address above and add it.'),
    i18n.msg('Choose Connect, sign in to Cipherline and pick the servers it may help with.'),
];
const CHATGPT_STEPS = [
    i18n.msg('In ChatGPT, open Settings, then Apps & Connectors. Under Advanced settings, turn on Developer mode.'),
    i18n.msg('Back in Apps & Connectors, choose Create, name it Cipherline, paste the address above and choose OAuth.'),
    i18n.msg('Sign in to Cipherline when asked and pick the servers it may help with.'),
];

/** The signed-in session's token, or null where this card is rendered without an AuthProvider (a bare settings render): the card then shows its
 *  address and steps and simply has no list to load. `useAuth` reads the context unconditionally, so the hook order never changes. */
function useSessionToken(): string | null {
    try { return useAuth().token; } catch { return null; }
}

type ListState = { phase: 'loading' } | { phase: 'error' } | { phase: 'unavailable' } | { phase: 'ready'; rows: CloudConnection[] };

export const CloudAiSettings: React.FC<{ api?: CloudApi; url?: string }> = ({ api: apiOverride, url: urlOverride }) => {
    const token = useSessionToken();
    const api = useMemo(() => apiOverride ?? realCloudApi(() => token), [apiOverride, token]);
    const url = urlOverride ?? mcpConnectorUrl();
    const [list, setList] = useState<ListState>({ phase: 'loading' });
    const [copied, setCopied] = useState(false);
    const [confirm, setConfirm] = useState<CloudConnection | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);

    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        if (!token && !apiOverride) return undefined;
        let live = true;
        api.connections().then(
            (rows) => { if (live) setList({ phase: 'ready', rows }); },
            (e) => { if (live) setList((e as { status?: number })?.status === 404 ? { phase: 'unavailable' } : { phase: 'error' }); },
        );
        return () => { live = false; };
    }, [api, token, apiOverride, nonce]);
    const load = useCallback(() => { setList({ phase: 'loading' }); setNonce((n) => n + 1); }, []);

    const disconnect = async () => {
        const c = confirm;
        if (!c) return;
        setBusy(true); setNote(null);
        try {
            await api.disconnect(c.id);
            setList((l) => (l.phase === 'ready' ? { phase: 'ready', rows: l.rows.filter((r) => r.id !== c.id) } : l));
            setNote(i18n.t('{client_name} was disconnected. It can no longer read your servers or draft changes, and anything it left waiting was discarded.', { client_name: c.client_name }));
        } catch {
            setNote(i18n.t('Cipherline could not disconnect {client_name}. Try again.', { client_name: c.client_name }));
        } finally { setBusy(false); setConfirm(null); }
    };
    const fmt = (t: number) => formatClock(new Date(t), undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    const wrap: React.CSSProperties = { overflowWrap: 'anywhere', wordBreak: 'break-word' };

    return (
        <div className="sd-card" data-labels="Use from ChatGPT or Claude on the web, AI assistant, connector" data-testid="cloud-ai-settings">
            <div className="flex items-center gap-3">
                <span className="sd-tile"><Globe size={16} /></span>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <h3 style={{ margin: 0 }}>{i18n.t('Use from ChatGPT or Claude on the web')}</h3>
                    <p className="sd-sub" style={{ margin: 0 }}>
                        {i18n.t('Ask ChatGPT or Claude in your browser to help set up servers you manage. It can read their setup and draft changes. Every change waits for you here in Cipherline, in Review changes, and happens only when you press Apply. It cannot read or send messages.')}</p>
                </div>
            </div>

            {list.phase === 'unavailable' ? (
                <p className="sd-sub" role="status" style={{ margin: '12px 0 0' }} data-testid="cloud-ai-unavailable">
                    {i18n.t('Not available yet. When it is switched on, the address to paste into your assistant will appear here.')}</p>
            ) : (
                <div style={{ marginTop: 16, display: 'grid', gap: 16 }}>
                    <div style={{ display: 'grid', gap: 6 }}>
                        <b style={{ fontSize: 13 }} id="cloud-ai-url-label">{i18n.t('Address to paste into the assistant')}</b>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <code className="sd-mono" aria-labelledby="cloud-ai-url-label" data-testid="cloud-ai-url" style={{ flex: '1 1 220px', minWidth: 0, padding: '6px 8px', fontSize: 12, background: 'rgb(var(--cl-bright-rgb) / .06)', borderRadius: 6, userSelect: 'text', ...wrap }}>{url}</code>
                            <button
                                type="button" className="sd-opt" style={{ flex: 'none', padding: '4px 12px' }} aria-label={i18n.t('Copy the address')}
                                onClick={() => { void writeToClipboard(url).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }); }}
                            >
                                <span className="sd-opt-head" style={{ margin: 0 }}><Copy size={12} /><b>{(copied ? i18n.t('Copied') : i18n.t('Copy'))}</b></span>
                            </button>
                        </div>
                        <span className="sd-sub" role="status" aria-live="polite" style={{ margin: 0, fontSize: 12 }}>{(copied ? i18n.t('Address copied.') : '')}</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))' }}>
                        <div style={{ display: 'grid', gap: 4, alignContent: 'start' }} data-testid="cloud-ai-howto-claude">
                            <b style={{ fontSize: 13 }}>{i18n.t('In Claude')}</b>
                            <ol className="sd-sub" style={{ margin: 0, paddingLeft: 20, listStyle: 'decimal' }}>{CLAUDE_STEPS.map((s) => <li key={s}>{i18n.tDynamic(s)}</li>)}</ol>
                        </div>
                        <div style={{ display: 'grid', gap: 4, alignContent: 'start' }} data-testid="cloud-ai-howto-chatgpt">
                            <b style={{ fontSize: 13 }}>{i18n.t('In ChatGPT')}</b>
                            <ol className="sd-sub" style={{ margin: 0, paddingLeft: 20, listStyle: 'decimal' }}>{CHATGPT_STEPS.map((s) => <li key={s}>{i18n.tDynamic(s)}</li>)}</ol>
                        </div>
                    </div>

                    <div style={{ display: 'grid', gap: 6 }} data-testid="cloud-ai-connections">
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <b style={{ fontSize: 13 }}>{i18n.t('Connected assistants')}</b>
                            {list.phase !== 'loading' && (
                                <button type="button" className="sd-opt" style={{ flex: 'none', padding: '2px 10px' }} onClick={load} aria-label={i18n.t('Refresh connected assistants')}>
                                    <span className="sd-opt-head" style={{ margin: 0 }}><RefreshCw size={12} /><b>{i18n.t('Refresh')}</b></span>
                                </button>
                            )}
                        </div>
                        {list.phase === 'loading' && <p className="sd-sub" role="status" style={{ margin: 0 }}>{(token || apiOverride ? i18n.t('Loading connected assistants…') : i18n.t('Sign in to see the assistants connected to your account.'))}</p>}
                        {list.phase === 'error' && (
                            <p className="sd-sub" role="alert" style={{ margin: 0 }}>
                                {i18n.t('Cipherline could not load your connected assistants.')}{' '}<button type="button" className="sd-link" style={{ font: 'inherit', textDecoration: 'underline', background: 'none', border: 0, padding: 0, color: 'inherit', cursor: 'pointer' }} onClick={load}>{i18n.t('Try again')}</button>
                            </p>
                        )}
                        {list.phase === 'ready' && list.rows.length === 0 && (
                            <p className="sd-sub" style={{ margin: 0 }} data-testid="cloud-ai-empty">{i18n.t('No assistant on the web is connected yet. Add Cipherline in Claude or ChatGPT with the steps above.')}</p>
                        )}
                        {list.phase === 'ready' && list.rows.map((c) => (
                            <div key={c.id} className="sd-row" style={{ padding: '8px 0', flexWrap: 'wrap', gap: 12 }} data-testid="cloud-ai-connection">
                                <div className="sd-rl" style={{ flex: '1 1 260px' }}>
                                    <b style={wrap}>{c.client_name}</b>
                                    <span style={wrap}>
                                        {c.server_scope === 'all' ? i18n.t('All servers you manage') : c.servers.length > 0 ? i18n.t('Servers: {names}', { names: c.servers.map((s) => s.name || i18n.t('Unnamed server')).join(', ') }) : i18n.t('No servers chosen')}
                                    </span>
                                    <span>{(c.last_used_at ? (c.created_at ? i18n.t('Last used {last_used_at} · connected {created_at}', { last_used_at: fmt(c.last_used_at), created_at: fmt(c.created_at) }) : i18n.t('Last used {last_used_at}', { last_used_at: fmt(c.last_used_at) })) : (c.created_at ? i18n.t('Not used yet · connected {created_at}', { created_at: fmt(c.created_at) }) : i18n.t('Not used yet')))}</span>
                                </div>
                                <div className="sd-rc">
                                    <button type="button" className="sd-opt" style={{ padding: '6px 12px' }} disabled={busy} onClick={() => setConfirm(c)} aria-label={i18n.t('Disconnect {client_name}', { client_name: c.client_name })}>
                                        <span className="sd-opt-head" style={{ margin: 0 }}><Unplug size={13} /><b>{i18n.t('Disconnect')}</b></span>
                                    </button>
                                </div>
                            </div>
                        ))}
                        {note && <p className="sd-sub" role="status" style={{ margin: 0, ...wrap }}>{note}</p>}
                        <p className="sd-sub" style={{ margin: 0, opacity: 0.85 }}>
                            {i18n.t('The name is the one the assistant gave itself. Disconnect any you do not recognise. You can also manage these on cipherline.chat under your account.')}</p>
                    </div>
                </div>
            )}

            <ClConfirm
                open={!!confirm}
                onClose={() => { if (!busy) setConfirm(null); }}
                onConfirm={() => { void disconnect(); }}
                title={confirm ? i18n.t('Disconnect {client_name}?', { client_name: confirm.client_name }) : ''}
                confirmLabel={i18n.t('Disconnect')}
                cancelLabel={i18n.t('Keep it')}
                danger
                loading={busy}
                message={confirm && (
                    <span style={wrap}>
                        {i18n.t('It loses access right away: it can no longer read your servers’ setup or draft changes, and any changes it left waiting for your review are discarded. Nothing already applied is undone. You can connect it again from the assistant later.')}</span>
                )}
            />
        </div>
    );
};

export default CloudAiSettings;
