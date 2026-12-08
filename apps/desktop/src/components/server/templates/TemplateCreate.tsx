import React, { useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Loader2, AlertTriangle, Circle } from 'lucide-react';
import { SERVER_NAME_MAX_GRAPHEMES, serverNameError, type TemplateEntry } from '@cipherline/shared';
import { ClButton, ClInput } from '../../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from '../../dialog/DialogFrame';
import { DialogField } from '../../dialog/DialogExtras';
import { BusyLabel } from '../../dialog/BusyLabel';
import { nameCounter, SERVER_NAME_INPUT_MAX_UNITS } from '../../../utils/serverRoleNames';
import { describeFailure, newIdempotencyKey, type BlueprintApi, type CreateResult } from '../../../utils/blueprint/blueprintApi';
import { describeOutcome, type ClientStepsOutcome } from '../../../utils/blueprint/clientSteps';
import { TemplatePreview } from './TemplatePreview';
import { templateIcon } from './TemplateGallery';
import '../../../styles/templates.css';
import { t } from '../../../i18n';

type RowState = 'wait' | 'run' | 'done' | 'fail';
interface Progress { server: RowState; rules: RowState; cards: RowState }

/**
 * Create a server from a template: the preview (what you are about to get, with the server name), then ONE progress panel with real steps (plan 5.3).
 * The server half is one request and one transaction (nothing is ever half-built); the signed and encrypted half runs on this device afterwards, and what
 * could not run yet is remembered and offered again from Server Settings ("Finish setting up").
 */
export const TemplateCreate: React.FC<{
    entry: TemplateEntry;
    api: BlueprintApi;
    onBack: () => void;
    /** Runs the device half (keys, signed rules, cards) and opens the new server. Resolves with what happened, or null when there was nothing to do. */
    onCreated: (result: CreateResult) => Promise<ClientStepsOutcome | null>;
    onClose: () => void;
    /** Encrypted icon, when the caller uploaded one (all three or none). */
    icon?: { attachmentId: string; keyB64: string; nonceB64: string } | null;
}> = ({ entry, api, onBack, onCreated, onClose, icon }) => {
    const nameId = useId();
    const [name, setName] = useState('');
    const [phase, setPhase] = useState<'preview' | 'creating' | 'done'>('preview');
    const [error, setError] = useState<string | null>(null);
    const [progress, setProgress] = useState<Progress>({ server: 'wait', rules: 'wait', cards: 'wait' });
    const [outcome, setOutcome] = useState<ClientStepsOutcome | null>(null);
    const key = useRef(newIdempotencyKey());
    const bp = entry.blueprint;
    const hasRules = (bp.rules?.rules.length ?? 0) > 0;
    const hasCards = (bp.info_cards?.length ?? 0) > 0;
    const hasSafety = !!bp.safety || !!bp.moderation;
    const problem = useMemo(() => (name.trim() ? serverNameError(name.trim()) : null), [name]);

    const create = async () => {
        const trimmed = name.trim();
        if (!trimmed || problem || phase === 'creating') return;
        setError(null);
        setPhase('creating');
        setProgress({ server: 'run', rules: 'wait', cards: 'wait' });
        let result: CreateResult;
        try {
            result = await api.create({
                bundle: bp, name: trimmed, source: { kind: 'template', template_id: entry.id },
                ...(icon ? { icon_attachment: icon.attachmentId, icon_key_b64: icon.keyB64, icon_nonce_b64: icon.nonceB64 } : {}),
            }, key.current);
        } catch (e) {
            const f = describeFailure(e);
            setError(f.errors?.length ? `${f.message} ${f.errors.slice(0, 2).map((x) => x.message).join(' ')}` : f.message);
            setPhase('preview');
            setProgress({ server: 'wait', rules: 'wait', cards: 'wait' });
            return;
        }
        setProgress({ server: 'done', rules: hasRules ? 'run' : 'wait', cards: !hasRules && hasCards ? 'run' : 'wait' });
        let out: ClientStepsOutcome | null = null;
        try { out = await onCreated(result); } catch { out = null; }
        setOutcome(out);
        setProgress({
            server: 'done',
            rules: !hasRules ? 'wait' : out && out.rules === 'failed' ? 'fail' : 'done',
            cards: !hasCards ? 'wait' : out && out.cards.some((c) => c.state === 'failed') ? 'fail' : 'done',
        });
        setPhase('done');
    };

    const Row: React.FC<{ state: RowState; label: string }> = ({ state, label }) => (
        <li className="tpl-step" data-state={state}>
            <span className="tpl-step-dot" aria-hidden="true">
                {state === 'run' ? <Loader2 size={13} className="tpl-spin" /> : state === 'done' ? <Check size={13} /> : state === 'fail' ? <AlertTriangle size={12} /> : <Circle size={9} />}
            </span>
            <span>{label}</span>
        </li>
    );

    if (phase !== 'preview') {
        const done = phase === 'done';
        const summary = outcome ? describeOutcome(outcome) : null;
        return (
            <>
                <DialogHeader icon={templateIcon(entry.id)} title={done ? t('Your server is ready') : t('Setting up your server…')} subtitle={entry.title} />
                <DialogBody>
                    <ol className="tpl-steps" aria-live="polite" data-testid="tpl-progress">
                        <Row state={progress.server} label={t('Creating channels and roles')} />
                        {hasSafety && <Row state={progress.server} label={t('Setting up protection and moderation')} />}
                        {hasRules && <Row state={progress.rules} label={t('Publishing your filters (signed on this device)')} />}
                        {hasCards && <Row state={progress.cards} label={t('Posting your pinned cards')} />}
                    </ol>
                    {done && summary && summary.lines.length > 0 && <div className="tpl-note" style={{ marginTop: 10 }} role="status">{summary.lines.join(' ')}</div>}
                    {done && <div className="tpl-note" style={{ marginTop: 10 }}>{t('The Safety page lists what is left to set up. Everything can be changed later.')}</div>}
                </DialogBody>
                <DialogFooter hint={done ? undefined : t('Nothing is half-built: it either all lands or none of it does.')}>
                    <ClButton size="sm" disabled={!done} onClick={onClose}>{t('Open my server')}</ClButton>
                </DialogFooter>
            </>
        );
    }

    return (
        <>
            <DialogHeader icon={templateIcon(entry.id)} title={entry.title} subtitle={entry.description} />
            <DialogBody>
                <div style={{ marginBottom: 12 }}>
                    <DialogField label={t('Server name')} htmlFor={nameId} aside={nameCounter(name, SERVER_NAME_MAX_GRAPHEMES)} help={problem ?? t('You can change this and everything below at any time.')}>
                        <ClInput id={nameId} autoFocus autoComplete="off" value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder={entry.blueprint.server?.name ?? entry.title} maxLength={SERVER_NAME_INPUT_MAX_UNITS} aria-invalid={error || problem ? true : undefined} data-testid="tpl-name" />
                    </DialogField>
                </div>
                <TemplatePreview blueprint={bp} />
            </DialogBody>
            {error && <DialogError>{error}</DialogError>}
            <DialogFooter hint={t('Free for every account. Video and screen sharing follow each member’s own plan.')}>
                <ClButton type="button" variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" style={{ marginRight: 4 }} />{t('Back')}</ClButton>
                <span data-testid="tpl-create" style={{ display: 'contents' }}><ClButton type="button" size="sm" disabled={!name.trim() || !!problem} onClick={() => void create()}><BusyLabel busy={false}>{t('Create server')}</BusyLabel></ClButton></span>
            </DialogFooter>
        </>
    );
};

export default TemplateCreate;
