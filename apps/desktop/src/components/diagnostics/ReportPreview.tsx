import React from 'react';
import type {
    CallEvent, DiagnosticReportBody, InboundTrackStats, OutboundTrackStats, WebrtcSample,
} from '../../utils/diagnostics/reportTypes';
import { callEventDetailText, callEventLabel, callEventTone } from '../../utils/diagnostics/callEventsView';
import { formatFullDateTime } from '../../utils/a11y/timeFormat';
import * as i18n from '../../i18n';

/**
 * The readable half of the Preview step. Renders ONLY what is in `body` — the
 * exact object that is saved or sent — so what the user reads here and what
 * leaves the device cannot drift apart. The raw-JSON half (RawJson below) is
 * JSON.stringify of the same object.
 */

const fmt = (v: unknown): string => {
    if (v === null || v === undefined) return '—';
    if (typeof v === 'boolean') return v ? 'on' : 'off';
    return String(v);
};
const fps = (v?: number) => (v === undefined ? '—' : `${Math.round(v * 10) / 10}`);
const ago = (t: number) => (t === 0 ? 'now' : i18n.t('{abs} s ago', { abs: Math.abs(Math.round(t)) }));

const KV: React.FC<{ rows: Array<[string, React.ReactNode]> }> = ({ rows }) => (
    <dl className="rp-kv">
        {rows.map(([k, v]) => (
            <React.Fragment key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
            </React.Fragment>
        ))}
    </dl>
);

const Section: React.FC<{ title: string; count?: string; children: React.ReactNode }> = ({ title, count, children }) => (
    <section className="rp-sec" aria-label={title}>
        <h3>{title}{count && <span className="rp-count">{count}</span>}</h3>
        {children}
    </section>
);

const Hw: React.FC<{ hw?: boolean | null }> = ({ hw }) =>
    hw === undefined || hw === null ? null : <span className={`rp-hw ${hw ? 'rp-hw--hw' : 'rp-hw--sw'}`}>{(hw ? i18n.t('HW') : i18n.t('SW'))}</span>;

/** Colour a delivered frame rate against the target, like the stats overlay. */
function toneOf(v: number | undefined, target: number | undefined): string {
    if (v === undefined || !target) return '';
    if (v >= target * 0.95) return 'rp-ok';
    if (v >= target * 0.75) return 'rp-warn';
    return 'rp-bad';
}

const LIMIT_LABEL: Record<string, string> = { none: 'none', get cpu() { return i18n.t('CPU'); }, bandwidth: 'bandwidth', other: 'other' };

const OutboundTable: React.FC<{ rows: OutboundTrackStats[] }> = ({ rows }) => (
    <div className="rp-tablewrap">
        <table className="rp-table">
            <thead>
                <tr>
                    <th>{i18n.t('Track')}</th><th>{i18n.t('Codec')}</th>
                    <th className="rp-num">{i18n.t('Target')}</th><th className="rp-num">{i18n.t('Capture')}</th><th className="rp-num">{i18n.t('Encoded')}</th><th className="rp-num">{i18n.t('Sent')}</th>
                    <th>{i18n.t('Size')}</th><th>{i18n.t('Limited by')}</th><th className="rp-num">{i18n.t('kbps')}</th>
                </tr>
            </thead>
            <tbody>
                {rows.map(o => (
                    <tr key={o.track}>
                        <td>{o.track}</td>
                        <td className="rp-codec">{o.codec ?? '—'}<Hw hw={o.hardware} />{o.encoder ? <span className="rp-impl" title={o.encoder}>{o.encoder}</span> : null}</td>
                        <td className="rp-num">{fps(o.target_fps)}</td>
                        <td className={`rp-num ${toneOf(o.capture_fps, o.target_fps)}`}>{fps(o.capture_fps)}</td>
                        <td className={`rp-num ${toneOf(o.encoded_fps, o.target_fps)}`}>{fps(o.encoded_fps)}</td>
                        <td className={`rp-num ${toneOf(o.sent_fps, o.target_fps)}`}>{fps(o.sent_fps)}</td>
                        <td>{o.width && o.height ? `${o.width}×${o.height}` : '—'}</td>
                        <td className={o.quality_limitation_reason && o.quality_limitation_reason !== 'none' ? 'rp-warn' : ''}>
                            {o.quality_limitation_reason ? LIMIT_LABEL[o.quality_limitation_reason] : '—'}
                        </td>
                        <td className="rp-num">
                            {o.bitrate_kbps ?? '—'}
                            {o.target_bitrate_kbps ? <span className="rp-impl">{i18n.t('of {target_bitrate_kbps}', { target_bitrate_kbps: o.target_bitrate_kbps })}</span> : null}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

const InboundTable: React.FC<{ rows: InboundTrackStats[] }> = ({ rows }) => (
    <div className="rp-tablewrap">
        <table className="rp-table">
            <thead>
                <tr>
                    <th>{i18n.t('Track')}</th><th>{i18n.t('Codec')}</th><th className="rp-num">{i18n.t('FPS')}</th><th>{i18n.t('Size')}</th>
                    <th className="rp-num">{i18n.t('kbps')}</th><th className="rp-num">{i18n.t('Loss')}</th><th className="rp-num">{i18n.t('Jitter')}</th>
                </tr>
            </thead>
            <tbody>
                {rows.map(i => (
                    <tr key={i.track}>
                        <td>{i.track}</td>
                        <td className="rp-codec">{i.codec ?? '—'}<Hw hw={i.hardware} />{i.decoder ? <span className="rp-impl" title={i.decoder}>{i.decoder}</span> : null}</td>
                        <td className="rp-num">{fps(i.fps)}</td>
                        <td>{i.width && i.height ? `${i.width}×${i.height}` : '—'}</td>
                        <td className="rp-num">{i.bitrate_kbps ?? '—'}</td>
                        <td className={`rp-num ${(i.packets_lost_pct ?? 0) >= 2 ? 'rp-warn' : ''}`}>{i.packets_lost_pct !== undefined ? `${i.packets_lost_pct}%` : '—'}</td>
                        <td className="rp-num">{(i.jitter_ms !== undefined ? i18n.t('{jitter_ms} ms', { jitter_ms: i.jitter_ms }) : i18n.t('—'))}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

/** The primary outbound video over time — the "is it really 90 fps?" view. */
const Timeline: React.FC<{ samples: WebrtcSample[] }> = ({ samples }) => {
    const pick = (s: WebrtcSample) =>
        s.outbound.find(o => o.source === 'screen_share' && o.kind === 'video') ?? s.outbound.find(o => o.kind === 'video');
    const rows = samples.map(s => ({ t: s.t_s, o: pick(s), rtt: s.transport?.rtt_ms, loss: s.transport?.packet_loss_pct })).filter(r => r.o);
    if (rows.length < 2) return null;
    const name = rows[rows.length - 1].o!.track;
    return (
        <>
            <div className="rp-help" style={{ margin: '12px 0 6px' }}>{i18n.t('{name} over the last {round} s', { name, round: Math.round(Math.abs(rows[0].t)) })}</div>
            <div className="rp-tablewrap">
                <table className="rp-table">
                    <thead>
                        <tr>
                            <th>{i18n.t('When')}</th><th className="rp-num">{i18n.t('Target')}</th><th className="rp-num">{i18n.t('Capture')}</th><th className="rp-num">{i18n.t('Encoded')}</th>
                            <th className="rp-num">{i18n.t('Sent')}</th><th>{i18n.t('Limited by')}</th><th className="rp-num">{i18n.t('kbps')}</th><th className="rp-num">{i18n.t('RTT')}</th><th className="rp-num">{i18n.t('Loss')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.slice().reverse().map(({ t, o, rtt, loss }) => (
                            <tr key={t}>
                                <td>{ago(t)}</td>
                                <td className="rp-num">{fps(o!.target_fps)}</td>
                                <td className={`rp-num ${toneOf(o!.capture_fps, o!.target_fps)}`}>{fps(o!.capture_fps)}</td>
                                <td className={`rp-num ${toneOf(o!.encoded_fps, o!.target_fps)}`}>{fps(o!.encoded_fps)}</td>
                                <td className={`rp-num ${toneOf(o!.sent_fps, o!.target_fps)}`}>{fps(o!.sent_fps)}</td>
                                <td>{o!.quality_limitation_reason ? LIMIT_LABEL[o!.quality_limitation_reason] : '—'}</td>
                                <td className="rp-num">{o!.bitrate_kbps ?? '—'}</td>
                                <td className="rp-num">{(rtt !== undefined ? i18n.t('{rtt} ms', { rtt: Math.round(rtt) }) : i18n.t('—'))}</td>
                                <td className="rp-num">{loss !== undefined ? `${loss}%` : '—'}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </>
    );
};

const CALL_EVENT_ROWS_SHOWN = 15;

/** What the call engine decided — newest first, like the other logs; all of it is in Raw JSON. */
const CallEventsTable: React.FC<{ events: CallEvent[] }> = ({ events }) => (
    <div className="rp-tablewrap">
        <table className="rp-table">
            <thead>
                <tr><th>{i18n.t('When')}</th><th>{i18n.t('Event')}</th><th>{i18n.t('Details')}</th></tr>
            </thead>
            <tbody>
                {events.slice(-CALL_EVENT_ROWS_SHOWN).reverse().map((e, i) => (
                    <tr key={i}>
                        <td>{ago(e.t_s)}</td>
                        <td className={callEventTone(e)}>{callEventLabel(e.event)}</td>
                        <td className="rp-wrap">{callEventDetailText(e.detail)}</td>
                    </tr>
                ))}
            </tbody>
        </table>
        {events.length > CALL_EVENT_ROWS_SHOWN && (
            <div className="rp-help" style={{ marginTop: 6 }}>{i18n.t('Plus')}{' '}{events.length - CALL_EVENT_ROWS_SHOWN} {' '}{i18n.t('older events — all of them are in Raw JSON.')}</div>
        )}
    </div>
);

const SETTING_LABELS: Record<string, string> = {
    get hardware_acceleration() { return i18n.t('Hardware acceleration'); }, get reduced_motion() { return i18n.t('Reduced motion'); },
    get screen_share_fps() { return i18n.t('Share frame rate'); }, get screen_share_resolution() { return i18n.t('Share resolution'); }, get screen_share_codec() { return i18n.t('Codec preference'); },
    get screen_share_codec_used() { return i18n.t('Codec used'); }, get screen_share_h264_profile() { return i18n.t('H.264 profile'); }, get screen_share_capture_request_fps() { return i18n.t('Capture asked for'); },
    get screen_share_source_kind() { return i18n.t('Shared'); }, get captured_display_hz() { return i18n.t('Display refresh (Hz)'); }, get capture_backend() { return i18n.t('Capture method'); },
    get screen_capturer() { return i18n.t('Capturer setting'); }, get capture_timing_log() { return i18n.t('Capture timing log'); }, get gpu_video_encode() { return i18n.t('GPU video encode'); },
    get h264_cbp_hw_enabled() { return i18n.t('H.264 hardware path'); }, get hw_encoder_h264() { return i18n.t('HW encoder: H.264'); }, get hw_encoder_h264_high() { return i18n.t('HW encoder: H.264 High'); },
    get hw_encoder_vp9() { return i18n.t('HW encoder: VP9'); }, get hw_encoder_vp8() { return i18n.t('HW encoder: VP8'); }, get stream_stats_hud() { return i18n.t('Stream stats overlay'); },
    get noise_suppression() { return i18n.t('Noise suppression'); }, get echo_cancellation() { return i18n.t('Echo cancellation'); }, get volume_normalization() { return i18n.t('Volume normalization'); }, get voice_gate() { return i18n.t('Voice gate'); },
    get voice_gate_threshold_db() { return i18n.t('Gate threshold (dB)'); }, get push_to_talk() { return i18n.t('Push to talk'); }, get mic_volume() { return i18n.t('Mic volume'); }, get speaker_volume() { return i18n.t('Speaker volume'); },
    get eq_enabled() { return i18n.t('Equalizer'); }, get mic_device() { return i18n.t('Microphone'); }, get speaker_device() { return i18n.t('Speaker'); }, get audio_input_devices() { return i18n.t('Microphones found'); },
    get audio_output_devices() { return i18n.t('Speakers found'); }, get camera_device() { return i18n.t('Camera'); }, get video_input_devices() { return i18n.t('Cameras found'); },
    get camera_brightness() { return i18n.t('Brightness'); }, get camera_contrast() { return i18n.t('Contrast'); }, get camera_saturation() { return i18n.t('Saturation'); },
    get os_notification_permission() { return i18n.t('OS permission'); }, get desktop_notifications() { return i18n.t('Desktop notifications'); }, get sounds() { return i18n.t('Sounds'); }, get master_volume() { return i18n.t('Volume'); },
    get show_preview() { return i18n.t('Message preview'); }, get quick_reply() { return i18n.t('Quick reply'); }, get keyword_count() { return i18n.t('Keywords (count)'); }, get custom_sound_count() { return i18n.t('Custom sounds (count)'); },
    get dnd_manual() { return i18n.t('Do not disturb'); }, get dnd_schedule() { return i18n.t('DND schedule'); }, get dnd_auto_in_call() { return i18n.t('Auto-DND in calls'); }, get dnd_auto_screensharing() { return i18n.t('Auto-DND sharing'); },
    get dnd_auto_in_game() { return i18n.t('Auto-DND in games'); }, get dnd_auto_status_dnd() { return i18n.t('Auto-DND on DND status'); }, get dnd_auto_status_away() { return i18n.t('Auto-DND when away'); },
    get dnd_let_mentions_through() { return i18n.t('Mentions through DND'); }, get suppress_when_active_conv() { return i18n.t('Quiet in open chat'); }, get suppress_when_window_focused() { return i18n.t('Quiet when focused'); },
    get show_badge_count() { return i18n.t('Badge count'); }, get flash_taskbar() { return i18n.t('Flash taskbar'); }, get badge_only_mentions() { return i18n.t('Badge: mentions only'); }, get badge_includes_muted() { return i18n.t('Badge: include muted'); },
};

const CRASH_KIND: Record<string, string> = {
    renderer_gone: 'Window process stopped', child_process_gone: 'Helper process stopped', main_exception: 'App error (main process)',
    renderer_exception: 'App error (window)', unclean_exit: 'App didn’t shut down cleanly',
};

export const ReportPreview: React.FC<{ body: DiagnosticReportBody; trimmed: string[] }> = ({ body, trimmed }) => {
    const p = body.payload;
    const sys = p.system;
    const gpu = sys.gpu.devices.map(d => `${d.vendor_id}:${d.device_id}${d.driver_version ? ` · ${d.driver_version}` : ''}${d.active ? ' (active)' : ''}`).join(', ') || '—';
    const displays = sys.displays.map(d => `${d.width}×${d.height} @ ${d.refresh_hz} Hz${d.scale_factor !== 1 ? ` ×${d.scale_factor}` : ''}${d.primary ? ' (primary)' : ''}`).join(', ') || '—';
    const settings = Object.entries(p.settings);
    const latest = p.webrtc?.samples[p.webrtc.samples.length - 1];
    const perfRows = p.perf_log?.rows ?? [];

    return (
        <div>
            <Section title={i18n.t('Your description')}>
                {body.description
                    ? <div className="rp-desc">{body.description}</div>
                    : <div className="rp-empty">{i18n.t('No description.')}</div>}
                {body.reply_email && (
                    <div className="rp-help" style={{ marginTop: 8 }}>{i18n.tx('Reply to: <span>{reply_email}</span> (sent alongside, not in the diagnostic data)', { reply_email: body.reply_email }, { span: (chunks) => <span style={{ color: 'var(--cl-text)' }}>{chunks}</span> })}</div>
                )}
            </Section>

            {p.crash && (
                <Section title={i18n.t('Crash')}>
                    <KV rows={[
                        ['What', p.crash.reason === 'hung-exit' ? 'App stopped responding' : (CRASH_KIND[p.crash.kind] ?? p.crash.kind)],
                        ...(p.crash.process_type ? [['Process', p.crash.process_type] as [string, string]] : []),
                        ...(p.crash.reason ? [['Reason', p.crash.reason] as [string, string]] : []),
                        ...(p.crash.exit_code !== undefined ? [['Exit code', String(p.crash.exit_code)] as [string, string]] : []),
                        ...(p.crash.error_name ? [['Error', p.crash.error_name] as [string, string]] : []),
                        ...(p.crash.message ? [['Message', p.crash.message] as [string, string]] : []),
                        ['When', formatFullDateTime(new Date(p.crash.occurred_at))],
                        ...(p.crash.app_version_at_crash ? [['Version then', p.crash.app_version_at_crash] as [string, string]] : []),
                    ]} />
                    {p.crash.stack && <pre className="rp-pre" style={{ marginTop: 10 }}>{p.crash.stack}</pre>}
                </Section>
            )}

            {p.webrtc && (
                <Section
                    title={i18n.t('Call quality')}
                    count={p.webrtc.call_active ? 'call in progress' : p.webrtc.seconds_since_call_end !== undefined ? `call ended ${p.webrtc.seconds_since_call_end} s ago` : undefined}
                >
                    {p.webrtc.capture && (
                        <KV rows={[
                            ['Capturing', p.webrtc.capture.kind],
                            ['Asked for', `${p.webrtc.capture.requested_fps ?? '—'} fps${p.webrtc.capture.requested_resolution ? ` · ${p.webrtc.capture.requested_resolution}` : ''}${p.webrtc.capture.codec_pref ? ` · codec ${p.webrtc.capture.codec_pref}` : ''}`],
                            ['Capture delivered', p.webrtc.capture.capture_fps !== undefined ? `${p.webrtc.capture.capture_fps} fps` : '—'],
                        ]} />
                    )}
                    {!latest
                        ? <div className="rp-empty">{i18n.t('No call recorded in this session. Report while you’re in the call (or right after it) to include call-quality numbers.')}</div>
                        : (
                            <>
                                {latest.outbound.length > 0 && <div style={{ marginTop: p.webrtc.capture ? 12 : 0 }}><OutboundTable rows={latest.outbound} /></div>}
                                {latest.inbound.length > 0 && <div style={{ marginTop: 10 }}><InboundTable rows={latest.inbound} /></div>}
                                <Timeline samples={p.webrtc.samples} />
                            </>
                        )}
                </Section>
            )}

            {p.call_events && (
                <Section title={i18n.t('Call events')} count={`${p.call_events.length}`}>
                    {p.call_events.length === 0
                        ? <div className="rp-empty">{i18n.t('No call events recorded. They are logged while a call is running, so report during or right after the call.')}</div>
                        : <CallEventsTable events={p.call_events} />}
                </Section>
            )}

            {p.entitlement && (
                <Section title={i18n.t('Plan limits')}>
                    <KV rows={[
                        ['Plan', p.entitlement.is_paid ? 'Pro / trial' : 'Free'],
                        ['Video & screen share', p.entitlement.can_publish_video ? 'allowed' : 'not on this plan'],
                        ['Highest share frame rate', p.entitlement.max_screen_share_fps ? `${p.entitlement.max_screen_share_fps} fps` : '—'],
                        ['Upload limit', `${p.entitlement.max_upload_mb} MB`],
                    ]} />
                </Section>
            )}

            <Section title={i18n.t('This device')}>
                <KV rows={[
                    ['App', `${sys.app_version} (${sys.build_commit}) · ${sys.channel}`],
                    ['Runtime', `Electron ${sys.electron} · Chrome ${sys.chrome}`],
                    ['System', `${sys.platform} ${sys.os_version} · ${sys.arch}`],
                    ...(sys.linux_session ? [['Session', `${sys.linux_session.session_type}${sys.linux_session.desktop ? ` · ${sys.linux_session.desktop}` : ''} · screen share through ${sys.linux_session.capture_path === 'portal' ? "the desktop's chooser" : "Cipherline's own list"}`] as [string, string]] : []),
                    ['CPU', `${sys.cpu_model} · ${sys.cpu_cores} threads`],
                    ['Memory', `${sys.ram_gb} GB`],
                    ['GPU', gpu],
                    ['GPU features', Object.entries(sys.gpu.feature_status).map(([k, v]) => `${k}: ${v}`).join(', ') || '—'],
                    ['Displays', displays],
                    ['Hardware acceleration', fmt(sys.hardware_acceleration)],
                    ['Running for', `${Math.round(sys.uptime_s / 60)} min`],
                ]} />
            </Section>

            <Section title={i18n.t('Settings')} count={`${settings.length}`}>
                {settings.length
                    ? <KV rows={settings.map(([k, v]) => [SETTING_LABELS[k] ?? k, fmt(v)])} />
                    : <div className="rp-empty">{i18n.t('None for this category.')}</div>}
            </Section>

            {p.recent_errors && (
                <Section title={i18n.t('Recent app errors')} count={`${p.recent_errors.length}`}>
                    {p.recent_errors.length === 0
                        ? <div className="rp-empty">{i18n.t('None this session.')}</div>
                        : (
                            <div className="rp-tablewrap">
                                <table className="rp-table">
                                    <tbody>
                                        {p.recent_errors.slice().reverse().map((e, i) => (
                                            <tr key={i}>
                                                <td>{ago(e.t_s)}</td>
                                                <td>{e.name ?? e.kind}</td>
                                                <td className="rp-wrap">{e.message}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                </Section>
            )}

            {p.net_timing && (
                <Section title={i18n.t('Request timing')} count={`${p.net_timing.requests_total} requests`}>
                    <div className="rp-tablewrap">
                        <table className="rp-table">
                            <tbody>
                                {p.net_timing.endpoints.slice(0, 8).map((e, i) => (
                                    <tr key={i}>
                                        <td className="rp-wrap">{e.ep}</td>
                                        <td className="rp-num">{e.n}×</td>
                                        <td className="rp-num">{i18n.t('p50 {p50} ms', { p50: e.p50 })}</td>
                                        <td className="rp-num">{i18n.t('p95 {p95} ms', { p95: e.p95 })}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {p.net_timing.endpoints.length > 8 && <div className="rp-help" style={{ marginTop: 6 }}>{i18n.t('Plus')}{' '}{p.net_timing.endpoints.length - 8} {' '}{i18n.t('more kinds of request, the slowest ones and socket times — all in Raw JSON.')}</div>}
                    </div>
                </Section>
            )}

            {p.perf_log && (
                <Section title={i18n.t('Performance log')} count={`${perfRows.length} of ${p.perf_log.total_rows} rows`}>
                    {perfRows.length === 0
                        ? <div className="rp-empty">{i18n.t('No freezes or events recorded.')}</div>
                        : (
                            <div className="rp-tablewrap">
                                <table className="rp-table">
                                    <tbody>
                                        {perfRows.slice(-12).reverse().map((r, i) => (
                                            <tr key={i}>
                                                <td>{ago(r.t_s)}</td>
                                                <td>{r.source}</td>
                                                <td className="rp-num">{(r.ms > 0 ? i18n.t('{ms} ms', { ms: r.ms }) : '')}</td>
                                                <td className="rp-wrap">{r.activity}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                {perfRows.length > 12 && <div className="rp-help" style={{ marginTop: 6 }}>{i18n.t('Plus')}{' '}{perfRows.length - 12} {' '}{i18n.t('older rows — all of them are in Raw JSON.')}</div>}
                            </div>
                        )}
                </Section>
            )}

            {p.previous_session && (
                <Section title={i18n.t('Session that ended')} count={`${p.previous_session.rows.length} rows`}>
                    <KV rows={[
                        ['Started', formatFullDateTime(new Date(p.previous_session.started_at))],
                        ['Last seen running', formatFullDateTime(new Date(p.previous_session.last_written_at))],
                        ['In a call', p.previous_session.state.in_call === undefined ? '—' : p.previous_session.state.in_call ? 'Yes' : 'No'],
                        ['Sharing screen', p.previous_session.state.sharing === undefined ? '—' : p.previous_session.state.sharing ? 'Yes' : 'No'],
                    ]} />
                    {p.previous_session.rows.length > 0 && (
                        <div className="rp-tablewrap">
                            <table className="rp-table">
                                <tbody>
                                    {p.previous_session.rows.slice(-12).reverse().map((r, i) => (
                                        <tr key={i}>
                                            <td>{ago(r.t_s)}</td>
                                            <td>{r.source}</td>
                                            <td className="rp-num">{(r.ms > 0 ? i18n.t('{ms} ms', { ms: r.ms }) : '')}</td>
                                            <td className="rp-wrap">{r.activity}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            {p.previous_session.rows.length > 12 && <div className="rp-help" style={{ marginTop: 6 }}>{i18n.t('Plus')}{' '}{p.previous_session.rows.length - 12} {' '}{i18n.t('older rows — all of them are in Raw JSON.')}</div>}
                        </div>
                    )}
                </Section>
            )}

            {trimmed.length > 0 && (
                <div className="rp-help" style={{ marginTop: 10 }}>
                    {i18n.t('Trimmed to fit the size limit: the oldest {replace} entries were left out.', { replace: trimmed.join(', ').replace(/_/g, ' ') })}</div>
            )}
        </div>
    );
};

/** Raw JSON view — the same object, pretty-printed, with light highlighting. */
export const RawJson: React.FC<{ body: DiagnosticReportBody }> = ({ body }) => {
    const text = React.useMemo(() => JSON.stringify(body, null, 2), [body]);
    const parts = React.useMemo(() => {
        const out: React.ReactNode[] = [];
        const re = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
        let last = 0;
        let m: RegExpExecArray | null;
        let i = 0;
        while ((m = re.exec(text))) {
            if (m.index > last) out.push(text.slice(last, m.index));
            if (m[1]) {
                out.push(<span key={i++} className={m[2] ? 'k' : 's'}>{m[1]}</span>);
                if (m[2]) out.push(m[2]);
            } else if (m[3]) out.push(<span key={i++} className="b">{m[3]}</span>);
            else out.push(<span key={i++} className="n">{m[4]}</span>);
            last = re.lastIndex;
        }
        if (last < text.length) out.push(text.slice(last));
        return out;
    }, [text]);
    return <pre className="rp-raw" tabIndex={0} aria-label={i18n.t('Raw JSON of the report')}>{parts}</pre>;
};
