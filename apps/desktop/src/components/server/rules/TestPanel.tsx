import { useEffect, useMemo, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { ClInput, ClSelect } from '../../cl';
import type { ClSelectOption } from '../../cl';
import type { DryRun, EditorChannel } from '../../../hooks/useRulesEditor';
import { KitNote } from '../kit/ModKit';
import { t, tx } from '../../../i18n';

/** What each outcome means in plain words, and its tone: aqua = goes through, amber = stopped, neutral = hidden / flagged / held. */
const VERDICT: Record<string, { says: string; tone: 'ok' | 'stop' | 'quiet' }> = {
    allow: { says: 'Would go through.', tone: 'ok' },
    block: { says: 'Would be stopped before sending.', tone: 'stop' },
    hide: { says: 'Others’ apps would hide it.', tone: 'quiet' },
    flag: { says: 'Would be flagged for moderators.', tone: 'quiet' },
    fail_closed: { says: 'Would be held: a rule here needs a newer app or its list isn’t ready.', tone: 'quiet' },
};

/** Pure: split `text` into plain and matched pieces from UTF-16 [start, end) spans (overlaps merged, out-of-range clipped). */
export function highlightPieces(text: string, spans: readonly [number, number][]): Array<{ text: string; hit: boolean }> {
    const clipped = spans.map(([a, b]) => [Math.max(0, Math.min(text.length, a)), Math.max(0, Math.min(text.length, b))] as [number, number])
        .filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const s of clipped) {
        const last = merged[merged.length - 1];
        if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]); else merged.push([...s]);
    }
    const out: Array<{ text: string; hit: boolean }> = [];
    let at = 0;
    for (const [a, b] of merged) {
        if (a > at) out.push({ text: text.slice(at, a), hit: false });
        out.push({ text: text.slice(a, b), hit: true });
        at = b;
    }
    if (at < text.length) out.push({ text: text.slice(at), hit: false });
    return out;
}

const DEBOUNCE_MS = 250;

/**
 * "Test a message": runs the DRAFT filters (not yet published) against sample text as you type. Nothing is sent or saved, and nothing
 * leaves this device. Shows the verdict, the text that matched (dotted underline), which filters fired and the exact note a member
 * would see. A pretend file name lets you try "Block risky files". PRESENTATION ONLY.
 */
export function TestPanel({ channels, run, anyOn }: {
    channels: EditorChannel[];
    run: (text: string, channelId: string, fileNames: string[]) => Promise<DryRun[]>;
    anyOn: boolean;
}) {
    const [text, setText] = useState('');
    const [file, setFile] = useState('');
    const [channel, setChannel] = useState('');
    const [out, setOut] = useState<DryRun[] | null>(null);
    const [phase, setPhase] = useState<'idle' | 'running' | 'error'>('idle');
    const [again, setAgain] = useState(0);
    const seq = useRef(0);
    const options: ClSelectOption<string>[] = useMemo(() => channels.map(c => ({ value: c.channel_id, label: `# ${c.name}` })), [channels]);
    const channelId = channel || channels[0]?.channel_id || 'test';
    const files = useMemo(() => file.split(',').map(f => f.trim()).filter(Boolean), [file]);

    useEffect(() => {
        if (!text.trim() && files.length === 0) { setOut(null); setPhase('idle'); return; }
        const mine = ++seq.current;
        setPhase('running');
        const id = setTimeout(() => {
            run(text, channelId, files).then(r => { if (mine === seq.current) { setOut(r); setPhase('idle'); } })
                .catch(() => { if (mine === seq.current) { setOut(null); setPhase('error'); } });
        }, DEBOUNCE_MS);
        return () => clearTimeout(id);
    }, [text, channelId, files, run, again]);

    const send = out?.find(o => o.mode === 'pre_send');
    const recv = out?.find(o => o.mode === 'on_receipt');
    const spans = [...(send?.spans ?? []), ...(recv?.spans ?? [])];
    const worst = send && send.outcome !== 'allow' ? send : recv && recv.outcome !== 'allow' ? recv : send;
    const tone = worst ? VERDICT[worst.outcome]?.tone ?? 'quiet' : 'ok';
    const fired = [...new Set([...(send?.fired ?? []), ...(recv?.fired ?? [])])];
    const testFired = [...new Set([...(send?.testFired ?? []), ...(recv?.testFired ?? [])])];
    const note = send?.reason ?? recv?.reason ?? null;

    return (
        <div className="mr-stack" data-testid="rules-test">
            <p className="mr-muted">{tx('Try a message against the filters you have set up on this page, even before you save. <strong>Runs on this device only.</strong> Nothing is sent or saved.', undefined, { strong: (chunks) => <strong>{chunks}</strong> })}</p>
            {!anyOn && <KitNote>{t('No filter is on yet, so everything would go through. Switch one on in Filters first.')}</KitNote>}
            <div className="mr-testform">
                <textarea className="mr-textarea" aria-label={t('Sample message')} rows={3} placeholder={t('Type a message to try')} value={text} onChange={e => setText(e.target.value)} />
                <div className="mr-testrow">
                    <span className="mr-field-label">{t('As a member with no special roles, in')}</span>
                    {channels.length > 0 && <ClSelect ariaLabel={t('Channel to test in')} className="mr-chan" options={options} value={channelId} onChange={setChannel} />}
                </div>
                <div className="mr-testrow">
                    <label className="mr-field-label" htmlFor="rules-test-file">{t('Pretend a file is attached')}</label>
                    <ClInput id="rules-test-file" aria-label={t('File name to test')} placeholder="setup.exe" value={file} onChange={e => setFile(e.target.value)} />
                </div>
            </div>

            <div role="status" aria-live="polite" className="mr-result-wrap">
                {phase === 'error' && (
                    <div className="mr-result is-stop" role="alert">
                        {t('Couldn’t run the test.')}{' '}<button type="button" className="mk-link" onClick={() => setAgain(n => n + 1)}>{t('Try again')}</button>
                    </div>
                )}
                {phase === 'running' && !out && <div className="mr-skel" aria-hidden="true" />}
                {out && send && recv && (
                    <div className={`mr-result is-${tone}`} data-testid="rules-verdict">
                        <div className="mr-verdict"><strong>{t('Sending:')}</strong> {VERDICT[send.outcome]?.says ?? send.outcome}</div>
                        <div className="mr-verdict"><strong>{t('Receiving:')}</strong> {VERDICT[recv.outcome]?.says ?? recv.outcome}</div>
                        {spans.length > 0 && (
                            <p className="mr-matched" aria-label={t('The text that matched')}>
                                {highlightPieces(text, spans).map((p, i) => p.hit ? <mark key={i} className="mr-mark">{p.text}</mark> : <span key={i}>{p.text}</span>)}
                            </p>
                        )}
                        {fired.length > 0 && <div className="mr-fired"><span className="mr-field-label">{t('Filters that fired')}</span>{fired.map(f => <span key={f} className="mk-tag is-on">{f}</span>)}</div>}
                        {testFired.length > 0 && (
                            <div className="mr-fired">
                                <span className="mr-field-label">{t('“Test only” would have caught it')}</span>{testFired.map(f => <span key={f} className="mk-tag is-test">{f}</span>)}
                                <span className="mr-muted">{t('{wouldHaveBlocked, plural, one {It would have caught this once.} other {It would have caught this # times.}}', { wouldHaveBlocked: send.wouldHaveBlocked })}</span>
                            </div>
                        )}
                        {note && (
                            <div className="mr-membernote">
                                <span className="mr-field-label">{t('What the member would see')}</span>
                                <div className="mr-notecard"><Lock size={14} aria-hidden="true" /><span>{note}</span></div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
