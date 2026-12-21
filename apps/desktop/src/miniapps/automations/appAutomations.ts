/**
 * What the host knows about an app's own automations (contract §17.2): which of the server's automations start from one of
 * the app's refs, how each reads in one line, and the draft a manager starts from. Pure.
 */
import {
    AUTOMATION_LIMITS, AUTOMATION_SCHEMA, appTriggerFor, appTriggerIs, automationTriggers,
    type AppTriggerRef, type AutomationDoc,
} from '@cipherline/shared';
import { categoryFor, sentence } from '../../components/server/community/automationBuilderModel';
import { statusOf, type AutomationRowView, type Names } from '../../components/server/community/automationsModel';
import { t } from '../../i18n';

/** The bridge's own limits on a summary (50 lines of 200 characters). */
export const SUMMARY_LINES = 50;
export const SUMMARY_CHARS = 200;

export const matching = (rows: readonly AutomationRowView[], installId: string, ref: AppTriggerRef): AutomationRowView[] =>
    rows.filter(r => automationTriggers(r.automation).some(x => appTriggerIs(x as { kind: string; install_id?: unknown; box?: unknown }, installId, ref)));

const clip = (s: string): string => {
    const chars = Array.from(s);
    return chars.length <= SUMMARY_CHARS ? s : `${chars.slice(0, SUMMARY_CHARS - 1).join('')}…`;
};

/** One row in words, saying when it is not really doing it. */
export function rowLine(row: AutomationRowView, names: Names): string {
    const words = sentence(row.automation, names);
    const status = statusOf(row);
    const tail = status === 'test' ? t('Test only: changes nothing yet') : status === 'paused' ? t('Paused') : status === 'off' ? t('Off') : '';
    return tail ? `${words} (${tail})` : words;
}

export const summaryLines = (rows: readonly AutomationRowView[], names: Names): string[] =>
    rows.slice(0, SUMMARY_LINES).map(r => clip(rowLine(r, names)));

/** What the sheet is about, in a title. The box is the name the app gave that form. */
export function sheetTitle(ref: AppTriggerRef): string {
    switch (ref.on) {
        case 'submission': return t('When someone sends “{box}”', { box: ref.box ?? '' });
        case 'approved': return t('When “{box}” is approved', { box: ref.box ?? '' });
        case 'rejected': return t('When “{box}” is rejected', { box: ref.box ?? '' });
        case 'passed': return t('When someone passes the check');
        default: return ref.why === 'timeout' ? t('When someone does not finish the check in time') : ref.why === 'lost' ? t('When someone\'s check runs out') : t('When someone fails the check');
    }
}

/**
 * A new draft for this ref: on (the manager came here to make something happen), with the likeliest first step already
 * picked. A role still has to be chosen, so nothing can be saved by accident.
 */
export function newAppDoc(installId: string, ref: AppTriggerRef): AutomationDoc {
    const trigger = appTriggerFor(installId, ref);
    const good = ref.on === 'approved' || ref.on === 'passed';
    return {
        schema: AUTOMATION_SCHEMA,
        name: Array.from(sheetTitle(ref)).slice(0, AUTOMATION_LIMITS.nameChars).join(''),
        category: categoryFor(trigger.kind),
        enabled: true,
        mode: 'on',
        trigger,
        conditions: [],
        actions: [good ? { type: 'add_role', role_id: '' } : { type: 'alert_mods' }],
    };
}
