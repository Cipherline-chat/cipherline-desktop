/**
 * Bot platform T8: what a click on a bot's button / menu / form does, and the sentence each failure code becomes.
 * The interaction data is Discord's shape (`custom_id`, `component_type`, `values`), sealed to the bot in main.
 */
import { Bots } from '@cipherline/shared';
import { invoke, recordFailure, type InvokeArgs } from '../../utils/apps/appsClient';
import type { RenderButton, RenderSelect } from '../../utils/apps/appMessageModel';
import type { PickerDirectory } from '../../utils/apps/pickerDirectory';
import { selectData } from '../../utils/apps/selectModel';
import { t } from '../../i18n';

export function failureText(code: string | null, appName: string): string {
    switch (code) {
        case 'NO_CHANNEL_KEY': return t('Cipherline is still getting this channel\'s keys. Try again in a moment.');
        case 'ROOT_CHANGED': return t('{app} changed its security key. Check the warning before using it again.', { app: appName });
        case 'NO_DEVICES': return t('{app} is offline right now.', { app: appName });
        case 'RATE_LIMITED': return t('Slow down a little, then try again.');
        case 'OFFLINE': return t('You are offline. Try again when you are back online.');
        case 'FORBIDDEN': case '50013': return t('You do not have permission to use this.');
        // Item 11: the server's command permissions refused this member or this channel.
        case 'COMMAND_NOT_PERMITTED': return t('You cannot use this command here.');
        case 'NOT_FOUND': case '10008': return t('That message or command is gone.');
        case 'EPHEMERAL_EXPIRED': return t('This private reply is too old to use. Run the command again.');
        case 'BAD_REPLY': return t('{app} sent a reply Cipherline could not open.', { app: appName });
        case 'AGE_ADULT_REQUIRED': return t('Only adults can do this.');
        case 'UNAVAILABLE': return t('Bots are not available right now.');
        case 'no_response': return t('{app} did not respond.', { app: appName });
        default: return t('Something went wrong talking to {app}.', { app: appName });
    }
}

export interface RowCtx {
    serverId: string | null; channelId: string; appId: string; appName: string; messageId: string;
    /** The message is a private (ephemeral) reply only this member sees (contract 9.5.d). */
    messageEphemeral?: boolean;
}

async function send(a: InvokeArgs): Promise<void> {
    const r = await invoke(a);
    if (!r.ok) recordFailure(a, r.code);
}

export function pressButton(ctx: RowCtx, b: RenderButton): Promise<void> {
    if (!b.customId) return Promise.resolve();
    return send({
        serverId: ctx.serverId, channelId: ctx.channelId, appId: ctx.appId, appName: ctx.appName, messageId: ctx.messageId, messageEphemeral: ctx.messageEphemeral,
        type: Bots.InteractionType.MessageComponent, componentType: Bots.ComponentType.Button,
        data: { custom_id: b.customId, component_type: Bots.ComponentType.Button },
        label: b.label || null,
    });
}

/** A menu pick. User / role / channel menus add Discord's `resolved` object, sealed to the bot with the ids (9.5.d). */
export function chooseOptions(ctx: RowCtx, s: RenderSelect, values: string[], dir: PickerDirectory | null = null): Promise<void> {
    return send({
        serverId: ctx.serverId, channelId: ctx.channelId, appId: ctx.appId, appName: ctx.appName, messageId: ctx.messageId, messageEphemeral: ctx.messageEphemeral,
        type: Bots.InteractionType.MessageComponent, componentType: s.selectType,
        data: selectData(s, values, dir),
        label: null,
    });
}
