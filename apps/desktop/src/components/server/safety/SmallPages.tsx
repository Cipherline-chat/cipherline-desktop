import { KitNote, SentenceRule } from '../kit/ModKit';
import { SafetyRecovery, type RecoveryPart } from '../SafetyRecovery';
import { DmRows, RogueRows } from './knobRows';
import { AiChangesRow } from './AiChangesRow';
import { RowCard, type SafetyCtx } from './parts';
import * as i18n from '../../../i18n';

/** Rogue-moderator, DM / friend-request safety and the recovery sub-pages. Thin: the rows live in knobRows.tsx. */

export function RoguePage({ ctx }: { ctx: SafetyCtx }) {
    const v = ctx.view;
    const canRestore = ctx.isOwner || v.trusted_admins.some(t => t.user_id === ctx.userId);
    return (
        <div className="ms-stack" data-testid="safety-rogue-page">
            <SentenceRule title={i18n.t('Rogue-moderator protection')} data-testid="rule-rogue"
                when={<span>{i18n.t('a moderator goes over any limit below, in 10 minutes')}</span>}
                then={<span>{v.settings.antinuke.mode === 'alert' ? i18n.t('Only the owner is told.') : v.settings.antinuke.mode === 'freeze' ? i18n.t('They are stopped for an hour and the owner is told.') : i18n.t('They are stopped, lose their powerful roles, and the owner is told.')}</span>} />
            <RowCard title={i18n.t('Limits')} hint={i18n.t('Set how far a moderator can go. The owner and trusted admins are never limited.')} testId="rogue-limits"><RogueRows ctx={ctx} /></RowCard>
            <RowCard title={i18n.t('Changes made by AI assistants')} hint={i18n.t('A connected AI assistant can change settings for you after you approve it. This decides whether the server accepts those changes at all.')} testId="rogue-ai"><AiChangesRow ctx={ctx} /></RowCard>
            <SafetyRecovery serverId={ctx.serverId} token={ctx.token} isOwner={ctx.isOwner} canRestore={canRestore} trustedAdmins={v.trusted_admins} onTrustedChanged={ctx.reload} show={['rogue']} trustedReadOnly />
        </div>
    );
}

export function DmPage({ ctx }: { ctx: SafetyCtx }) {
    return (
        <div className="ms-stack" data-testid="safety-dm-page">
            <RowCard title={i18n.t('Friend requests between members')} testId="dm-rows"><DmRows ctx={ctx} /></RowCard>
            <KitNote>{i18n.t('Direct messages already need a friendship, so unwanted DMs start as friend requests. These settings only apply between people who share this server. They never read a message.')}</KitNote>
        </div>
    );
}

export function RecoveryPage({ ctx }: { ctx: SafetyCtx }) {
    const v = ctx.view;
    const canRestore = ctx.isOwner || v.trusted_admins.some(t => t.user_id === ctx.userId);
    const show: RecoveryPart[] = ['channels', 'snapshots'];
    return (
        <div className="ms-stack" data-testid="safety-recovery-page">
            <SafetyRecovery serverId={ctx.serverId} token={ctx.token} isOwner={ctx.isOwner} canRestore={canRestore} trustedAdmins={v.trusted_admins} onTrustedChanged={() => undefined} show={show} />
        </div>
    );
}
