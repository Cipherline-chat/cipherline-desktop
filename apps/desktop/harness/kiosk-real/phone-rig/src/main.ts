// The web slot's test rig for phones (contract 9.7). Nobody can script a phone's web view from outside, so this small app drives the
// slot by itself and the hostile website (`tell`) writes down what happened. Only ever signed with a throw-away key. See ../run.mjs.
import { navCases, STATES } from '../../../../electron/miniapps/__fixtures__/web-site/cases';
import { startApp, type WebOpen, type WebStateEvent } from '../../../../../../packages/miniapps-sdk/src';

type Api = Awaited<ReturnType<typeof startApp>>['api'];
const LAN = 18444; const UDP = 18445;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const root = document.getElementById('root')!; const line = document.createElement('output');
let web: WebStateEvent | null = null; let changed = 0;
const said = () => (web ? `${web.state}${web.why ? ` ${web.why}` : ''}` : '-');

async function run(api: Api) {
    const open = async (o: Partial<WebOpen> & { url: string }, fresh = true) => {
        const was = ++changed;
        await api.web.open({ links: 'site', input: 'full', layout: 'mobile', fresh, ...o } as WebOpen);
        for (let i = 0; i < 1200; i++) { await sleep(100); if (changed !== was && web && web.state !== 'loading' && web.state !== 'asking') break; if (i > 150 && web?.state !== 'asking') break; }
        return said();
    };
    /** An app has no way out but the slot itself: what it saw goes to the website as an address. */
    const note = async (k: string, v: string) => { line.textContent = `${k}: ${v}`; await open({ url: `https://club.org/note?${encodeURIComponent(`${k}=${v}`)}` }, false); };

    const parts: Record<string, () => Promise<void>> = {
        attack: async () => {
            for (const n of [1, 2]) {
                await open({ url: `https://club.org/attack?lan=127.0.0.1:${LAN}&udp=${UDP}&run=${n}&proxy=1` });
                await sleep(100_000); await api.web.close(); await sleep(2500);
            }
            await note('attack', 'done');
        },
        nav: async () => {
            await open({ url: 'https://harbor.net/' });   // its question is answered before the cases begin
            for (const [i, [, , , o]] of navCases(LAN).entries()) {
                await open({ url: `https://club.org/nav?do=${i}`, ...o }); await sleep(3500);
                await note(`nav ${i}`, said());
            }
            await note('nav', 'done');
        },
        states: async () => {
            for (const [k, url] of STATES) { const s = await open({ url }); await sleep(900); await note(`state ${k}`, `${s === said() ? s : said()}`); }
            await note('states', 'done');
        },
        fields: async () => { await open({ url: 'https://club.org/fields' }); },
        view: async () => { await open({ url: 'https://club.org/input', input: 'view', links: 'page' }); },
        scroll: async () => { await open({ url: 'https://club.org/input', input: 'scroll', links: 'page' }); },
        full: async () => { await open({ url: 'https://club.org/input', input: 'full', links: 'page' }); },
        rewrite: async () => { await open({ url: 'https://club.org/rewrite', input: 'scroll', links: 'page' }); },
        toview: async () => { await api.web.set({ input: 'view' }); },
        present: async () => { await open({ url: 'https://club.org/nav', present: true }); },
        turns: async () => { for (let i = 0; i < 60; i++) { await open({ url: 'https://club.org/rich' }); await sleep(4000); } await note('turns', 'done'); },
        close: async () => { await api.web.close(); },
    };
    for (const [name, f] of Object.entries(parts)) {
        const b = document.createElement('button'); b.textContent = name; b.onclick = () => { line.textContent = name; void f().catch((e) => { line.textContent = String(e); }); };
        root.append(b);
    }
    root.append(line);
    await api.web.area('page', 'top', 160);
}

startApp().then(({ client, api }) => {
    client.on('web.state', (s) => { web = s as WebStateEvent; changed++; line.textContent = `${said()}${web.url ? ` ${web.url}` : ''}`; });
    return run(api);
}).catch((e) => { root.textContent = String(e); });
