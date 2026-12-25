import { t } from '../../i18n';

/** "Moderators and 2 people": who a restricted form is for, in a few words. */
export function audienceWords(a: { roles: Array<{ name: string }>; people: number }): string {
    const roles = a.roles.map((r) => r.name).join(', ');
    if (roles && a.people) return t('{roles} and {count, plural, one {# person} other {# people}}', { roles, count: a.people });
    if (roles) return roles;
    if (a.people) return t('{count, plural, one {# person} other {# people}}', { count: a.people });
    return t('Only people who can edit forms');
}
