import { t } from '../../../i18n';

/** "Coaches and 2 people": who a rule is for, in a few words. The owner and Administrators always meet every rule. */
export function ruleWords(a: { roles: Array<{ name: string }>; people: number }): string {
    const roles = a.roles.map((r) => r.name).join(', ');
    if (roles && a.people) return t('{roles} and {count, plural, one {# person} other {# people}}', { roles, count: a.people });
    if (roles) return roles;
    if (a.people) return t('{count, plural, one {# person} other {# people}}', { count: a.people });
    return t('Only Administrators');
}
