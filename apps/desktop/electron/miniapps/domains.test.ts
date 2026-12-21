import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { appDomainMatches, appUrlAllowed, isValidAppDomain, isValidDomainList, releaseDomains } from './domains';

// The SAME vectors the API (packages/shared) and Next (src/miniapps/domains.rs) run.
const v = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../packages/shared/miniapps/vectors/domains-v1.json'), 'utf8'));

describe('connected-app domains (shared vectors)', () => {
    it.each(v.valid as string[])('accepts %s', (d) => expect(isValidAppDomain(d)).toBe(true));
    it.each(v.invalid as string[])('refuses %j', (d) => expect(isValidAppDomain(d)).toBe(false));
    it.each(v.matches as Array<{ host: string; pattern: string; match: boolean }>)('match $host ~ $pattern', ({ host, pattern, match }) => expect(appDomainMatches(host, pattern)).toBe(match));
    it.each(v.urls as Array<{ url: string; domains: string[]; allowed: boolean }>)('url $url', ({ url, domains, allowed }) => expect(appUrlAllowed(url, domains)).toBe(allowed));
    it('lists: 1-8, unique', () => {
        expect(isValidDomainList([])).toBe(false);
        expect(isValidDomainList(['a.quiz.org', 'a.quiz.org'])).toBe(false);
        expect(isValidDomainList(Array.from({ length: 9 }, (_, i) => `a${i}.quiz.org`))).toBe(false);
    });
    it('on-device manifests reach nothing, even if they list domains', () => {
        expect(releaseDomains({ kind: 'on_device', domains: ['quiz.example.org'] })).toEqual([]);
        expect(releaseDomains({ kind: 'connected', domains: ['quiz.example.org'] })).toEqual(['quiz.example.org']);
        expect(releaseDomains({ kind: 'connected', domains: ['10.0.0.1'] })).toEqual([]);
    });
});
