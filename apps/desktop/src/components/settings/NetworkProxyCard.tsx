import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { t } from '../../i18n';
import { ClButton, ClToggle, ClInput, ClField } from '../cl';
import { ClBanner } from '../ClBanner';
import { parseProxyState, isValidProxyHostText, parseProxyPort, type ProxyState } from '../../utils/networkProxy';

/**
 * Settings -> Advanced -> Network proxy. Optional SOCKS5 proxy for the whole app, OFF by default. Saved at once, applied
 * after a restart (both Electron and Cipherline Next). Renders nothing where the host has no proxy support.
 */
export const NetworkProxyCard: React.FC = () => {
    const [state, setState] = useState<ProxyState | null>(null);
    const [enabled, setEnabled] = useState(false);
    const [host, setHost] = useState('');
    const [port, setPort] = useState('1080');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [restarting, setRestarting] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

    const adopt = (s: ProxyState) => { setState(s); setEnabled(s.saved.enabled); setHost(s.saved.host); setPort(String(s.saved.port)); setUsername(s.saved.username); setPassword(''); };

    useEffect(() => {
        const api = window.electronAPI;
        if (!api?.getProxySettings) return;
        let live = true;
        api.getProxySettings().then(v => { const s = parseProxyState(v); if (live && s) adopt(s); }).catch(() => { /* hidden */ });
        return () => { live = false; };
    }, []);

    if (!state) return null;

    const portNum = parseProxyPort(port);
    const hostOk = !enabled && host.trim() === '' ? true : isValidProxyHostText(host);
    const canSave = !busy && hostOk && portNum !== null && (!enabled || host.trim() !== '');

    const save = async () => {
        const api = window.electronAPI;
        if (!api?.setProxySettings || portNum === null) return;
        setBusy(true); setMsg(null);
        try {
            const cfg: { enabled: boolean; host: string; port: number; username: string; password?: string } = { enabled, host: host.trim().replace(/^\[|\]$/g, ''), port: portNum, username: username.trim() };
            if (password !== '') cfg.password = password;
            const next = parseProxyState(await api.setProxySettings(cfg));
            if (next) adopt(next);
            setMsg({ ok: true, text: t('Saved.') });
        } catch (e) {
            console.warn('[NetworkProxyCard] save failed:', e);
            setMsg({ ok: false, text: t('Could not save the proxy settings. Check the address and port.') });
        } finally { setBusy(false); }
    };
    const test = async () => {
        const api = window.electronAPI;
        if (!api?.testProxy) return;
        setBusy(true); setMsg(null);
        try {
            const r = (await api.testProxy()) as { ok?: boolean; error?: string } | null;
            setMsg(r?.ok ? { ok: true, text: t('The proxy answered.') } : { ok: false, text: t('The proxy did not connect: {error}', { error: String(r?.error ?? 'failed') }) });
        } catch { setMsg({ ok: false, text: t('The test could not run.') }); }
        finally { setBusy(false); }
    };
    const restart = async () => {
        const api = window.electronAPI;
        if (!api?.relaunchApp) { setMsg({ ok: false, text: t('Restart isn’t available in this build — quit and reopen Cipherline.') }); return; }
        setRestarting(true);
        try { await api.relaunchApp(); } catch { setRestarting(false); setMsg({ ok: false, text: t('Could not restart automatically — quit and reopen Cipherline.') }); }
    };

    return (
        <>
            <div className="sd-row">
                <div className="sd-rl">
                    <b>{t('Network proxy (SOCKS5)')}</b>
                    <span>{t('Sends Cipherline’s own traffic (messages, uploads, link previews and calls) through a SOCKS5 proxy, for example your VPN’s. Off by default. Takes effect after a restart. When it is on and the proxy is unreachable, Cipherline stays offline instead of connecting directly.')}</span>
                </div>
                <div className="sd-rc"><ClToggle checked={enabled} disabled={busy} onChange={setEnabled} aria-label={t('Network proxy')} /></div>
            </div>
            <div className="sd-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <ClField label={t('Proxy address')} error={enabled && !hostOk ? t('Enter a host name or IP address, without http:// or a path.') : undefined}>
                    <ClInput value={host} onChange={e => setHost(e.target.value)} placeholder="127.0.0.1" autoComplete="off" spellCheck={false} aria-label={t('Proxy address')} error={enabled && !hostOk} />
                </ClField>
                <ClField label={t('Port')} error={portNum === null ? t('Port must be 1 to 65535.') : undefined}>
                    <ClInput value={port} onChange={e => setPort(e.target.value)} inputMode="numeric" autoComplete="off" aria-label={t('Port')} error={portNum === null} />
                </ClField>
                <ClField label={t('Username (optional)')}>
                    <ClInput value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" spellCheck={false} aria-label={t('Proxy username')} />
                </ClField>
                <ClField label={t('Password (optional)')} note={state.hasPassword && password === '' ? t('A password is saved. Type a new one to replace it.') : undefined}>
                    <ClInput type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" aria-label={t('Proxy password')} />
                </ClField>
                <div style={{ display: 'flex', gap: 8 }}>
                    <ClButton variant="primary" size="sm" disabled={!canSave} onClick={() => void save()}>{t('Save')}</ClButton>
                    <ClButton variant="ghost" size="sm" disabled={busy || !state.saved.enabled} onClick={() => void test()}>{t('Test')}</ClButton>
                </div>
            </div>
            <p className="text-xs" style={{ margin: '8px 0 0' }}>{t('Calls and screen share go over TCP through the proxy only. They are never sent over UDP outside it, so your real IP is not exposed. If the call server cannot be reached over TCP through your proxy, calls will not connect; they never fall back to a direct connection.')}</p>
            {msg && <p className="text-xs mt-2" role={msg.ok ? 'status' : 'alert'} style={{ color: msg.ok ? 'var(--cl-ok)' : 'var(--cl-danger-text)', margin: 0 }}>{msg.text}</p>}
            {state.restartNeeded && (
                <div className="mt-3">
                    <ClBanner inline tone="warning" icon={<RefreshCw size={15} />} title={t('Restart Cipherline to apply.')}
                        actions={[{ key: 'restart', label: t('Restart'), variant: 'primary', loading: restarting, disabled: restarting, onClick: restart }]} />
                </div>
            )}
        </>
    );
};
