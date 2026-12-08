/** Pure helpers for the "channel new members land in" setting (mark 10). */
import { t } from '../../../i18n';
export const LANDING_NONE = '';

export interface LandingChannelOption { channel_id: string; name: string; kind: string }

/** ClSelect options: "Not set" first, then the server's text channels in the order given. */
export function landingOptions(channels: readonly LandingChannelOption[], current: string | null): Array<{ value: string; label: string }> {
    const text = channels.filter((c) => c.kind === 'text');
    const out = [{ value: LANDING_NONE, label: t('Not set (members open where they left off)') }, ...text.map((c) => ({ value: c.channel_id, label: `# ${c.name}` }))];
    // A saved channel that has since been deleted or hidden still shows, so the owner can see why it does nothing and clear it.
    if (current && !text.some((c) => c.channel_id === current)) out.push({ value: current, label: t('A channel that no longer exists') });
    return out;
}

/** Body for `PUT servers/:sid/safety`. */
export const landingBody = (value: string): { mod: { landing: { channel_id: string | null } } } => ({ mod: { landing: { channel_id: value === LANDING_NONE ? null : value } } });

/** The saved channel id out of a `GET servers/:sid/safety` view. */
export function landingFromSafety(raw: unknown): string | null {
    const id = (raw as { mod?: { config?: { landing?: { channel_id?: unknown } } } } | null | undefined)?.mod?.config?.landing?.channel_id;
    return typeof id === 'string' && id ? id : null;
}

export function landingErrorWords(e: unknown): string {
    const status = (e as { response?: { status?: number } })?.response?.status;
    if (status === 403) return t('Only people who manage this server can change this.');
    if (status === 400) return t('That channel can’t be used. Pick a text channel of this server.');
    if (status === 503) return t('This isn’t available on the server yet.');
    return t('Couldn’t save that. Nothing changed.');
}
