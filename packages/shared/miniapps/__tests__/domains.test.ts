import { describe, expect, it } from 'vitest';
import { appDomainError, appDomainMatches, appDomainsErrors, appUrlAllowed, newDomains } from '../index';
import vectors from '../vectors/domains-v1.json';

describe('connected-app domains (shared vectors)', () => {
    it.each(vectors.valid)('accepts %s', (d) => expect(appDomainError(d)).toBeNull());
    it.each(vectors.invalid)('refuses %j', (d) => expect(appDomainError(d)).not.toBeNull());
    it.each(vectors.matches)('match $host ~ $pattern = $match', ({ host, pattern, match }) => expect(appDomainMatches(host, pattern)).toBe(match));
    it.each(vectors.urls)('url $url -> $allowed', ({ url, domains, allowed }) => expect(appUrlAllowed(url, domains)).toBe(allowed));
    it('list rules', () => {
        expect(appDomainsErrors([])).not.toEqual([]);
        expect(appDomainsErrors(['a.quiz.org', 'a.quiz.org']).join()).toMatch(/twice/);
        expect(appDomainsErrors(['a.quiz.org'])).toEqual([]);
    });
    it('newDomains lists only what was not approved', () => expect(newDomains(['a.quiz.org'], ['a.quiz.org', 'b.quiz.org'])).toEqual(['b.quiz.org']));
});
