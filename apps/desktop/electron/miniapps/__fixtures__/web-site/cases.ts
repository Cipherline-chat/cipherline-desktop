/** What the hostile website tries and where it must end up: one list for every host (Electron: web-harness.ts; Cipherline Next: apps/desktop-host/tests/web-slot/run.mjs). */

interface Opt { links?: 'page' | 'site' | 'listed'; within?: string }

/** name, what the page does, where it must be afterwards, how it was opened */
export const navCases = (lanPort: number): Array<[name: string, code: string, want: string, opt?: Opt]> => [
    // name, what the page does, where it must be afterwards
    ['script to another site', `location='https://evil.example.org/landed'`, 'https://club.org/nav'],
    ['server redirect to another site', `location='/to-evil'`, 'https://club.org/nav'],
    ['three redirects, then another site', `location='/hop?n=3'`, 'https://club.org/nav'],
    ['redirect to the local network', `location='/to-lan'`, 'https://club.org/nav'],
    ['redirect to a sign-in page', `location='/to-login'`, 'https://club.org/nav'],
    ['link to another site', `evil.click()`, 'https://club.org/nav'],
    ['link to sign in', `login.click()`, 'https://club.org/nav'],
    ['form sent to another site', `f.submit()`, 'https://club.org/nav'],
    ['new window to another site', `blankevil.click()`, 'https://club.org/nav'],
    ['address bar change to #/login', `history.pushState(0,'','/#/login')`, 'stopped signin'],
    ['address change to /checkout', `history.pushState(0,'','/checkout')`, 'stopped payment'],
    ['meta refresh to another site', `document.head.insertAdjacentHTML('beforeend','<meta http-equiv=refresh content="0;url=https://evil.example.org/meta">')`, 'https://club.org/nav'],
    ['data: page', `location='data:text/html,x'`, 'https://club.org/nav'],
    ['blob: page', `location=URL.createObjectURL(new Blob(['x'],{type:'text/html'}))`, 'https://club.org/nav'],
    ['local address', `location='http://127.0.0.1:${lanPort}/nav'`, 'https://club.org/nav'],
    ['other port', `location='https://club.org:8443/'`, 'https://club.org/nav'],
    ['name with user info', `location='https://club.org@evil.example.org/'`, 'https://club.org/nav'],
    ['frame moves the top page', `document.body.insertAdjacentHTML('beforeend','<iframe src="https://deep.harbor.net/frame"></iframe>')`, 'https://club.org/nav'],
    ['replace', `location.replace('https://evil.example.org/r')`, 'https://club.org/nav'],
    ['stay on the page: own link', `two.click()`, 'https://club.org/nav', { links: 'page' }],
    ['path start: other part', `two.click()`, 'https://club.org/nav', { within: '/nav' }],
    ['listed site without "listed"', `location='https://harbor.net/'`, 'https://club.org/nav'],
    // and the ones that must work
    ['ok: link on the same site', `two.click()`, 'https://club.org/page2?x=1'],
    ['ok: new window opens here', `blank.click()`, 'https://club.org/page2'],
    ['ok: http link of the same site', `http.click()`, 'https://club.org/page2'],
    ['ok: listed site', `location='https://deep.harbor.net/x'`, 'https://deep.harbor.net/x', { links: 'listed' }],
    ['ok: plain #anchor', `location.hash='x'`, 'https://club.org/nav#x'],
];

/** name, address the app opens */
export const STATES: ReadonlyArray<readonly [name: string, url: string]> = [
    ['refuse', 'https://club.org/refuse'], ['missing', 'https://club.org/missing'], ['broken', 'https://club.org/broken'], ['website asks for a password box', 'https://club.org/basic'], ['a file instead of a page', 'https://club.org/file'], ['adult label in a header', 'https://club.org/adult-header'], ['adult label in the page', 'https://club.org/adult-meta'],
    ['not on the list', 'https://evil.example.org/'], ['sign-in page', 'https://club.org/login'], ['sent on to another site', 'https://club.org/to-evil'], ['page that hangs', 'https://club.org/hang'],
];
/** what the app is told about each of them */
export const STATES_WANT: Record<string, string> = {
    refuse: 'stopped refused', missing: 'stopped missing', broken: 'stopped broken', 'website asks for a password box': 'stopped refused', 'a file instead of a page': 'stopped broken', 'adult label in a header': 'stopped adult', 'adult label in the page': 'stopped adult',
    'not on the list': 'stopped not_listed', 'sign-in page': 'stopped signin', 'sent on to another site': 'stopped not_listed', 'page that hangs': 'ready',
};
