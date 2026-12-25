// the app in a narrow side panel (280, 320, 400), in full screen, and Watch Party's reactions
import { open, appFrame, placed, check, finish, OUT, sleep, picker, tap } from './app-emoji-shots.mjs';
const choose = async (page, q) => { await page.locator('em-emoji-picker input').fill(q); await sleep(900); await page.keyboard.press('Enter'); await picker(page).waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined); await sleep(400); };
const go = async (page, scene, w) => { await page.goto(page.url().replace(/scene=\w+&w=\d+/, `scene=${scene}&w=${w}`).replace('&fresh=1', ''), { timeout: 240_000, waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.__ready, null, { timeout: 240_000 }); };
{
    const page = await open({ app: 'forum', scene: 'apptab', size: [1366, 768, 1] });
    let f = await appFrame(page);
    await f.getByRole('button', { name: /Open discussion/ }).click();
    await sleep(2000);
    for (const w of [280, 320, 400]) {
        await go(page, 'stage', w);
        f = await appFrame(page);
        const write = f.getByRole('button', { name: /Write the first post|New post/ }).first();
        await sleep(1500);
        await write.click();
        const btn = f.getByRole('button', { name: 'Emoji', exact: true });
        await btn.waitFor(); await sleep(800);
        await tap(page, btn);
        await placed(page, f, btn, `side panel ${w}`);
        await page.screenshot({ path: `${OUT}/side-${w}-picker.png` });
        await choose(page, 'party_blob');
        const v = await f.getByRole('textbox', { name: 'Text' }).inputValue();
        check(v.includes(':party_blob:'), `side panel ${w}: chosen (${v})`);
        await page.screenshot({ path: `${OUT}/side-${w}-chosen.png` });
    }
    await page.close();
}
for (const w of [0, 320]) {
    const page = await open({ app: 'watchparty', scene: 'stage', w });
    const f = await appFrame(page);
    await f.getByPlaceholder('Paste a YouTube link').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    await tap(page, f.getByRole('button', { name: 'Play' }).first());
    const more = f.locator('.react-more');
    const there = await more.waitFor({ timeout: 20_000 }).then(() => true, () => false);
    await page.screenshot({ path: `${OUT}/party-${w}.png` });
    if (check(there, `watch party ${w || 'center'}: the more button is there`)) {
        await sleep(1000);
        await tap(page, more);
        await placed(page, f, more, `watch party ${w || 'center'}`);
        await page.screenshot({ path: `${OUT}/party-${w}-picker.png` });
        await choose(page, 'ship_it');
        const img = await f.locator('img.emj').first().waitFor({ timeout: 8_000 }).then(() => true, () => false);
        check(img, `watch party ${w || 'center'}: the server emoji floats with its picture`);
        await page.screenshot({ path: `${OUT}/party-${w}-float.png` });
    } else console.log((await f.locator('body').innerText()).replace(/\n+/g, ' | ').slice(0, 300));
    await page.close();
}
{
    const page = await open({ app: 'forum', scene: 'apptab' });
    let f = await appFrame(page);
    await f.getByRole('button', { name: /Open discussion/ }).click();
    await sleep(2000);
    await go(page, 'stage', 0);
    f = await appFrame(page);
    await page.locator('#stage button[aria-label*="ull" i]').first().click();
    await sleep(1500);
    await f.getByRole('button', { name: /Write the first post|New post/ }).first().click();
    const btn = f.getByRole('button', { name: 'Emoji', exact: true });
    await btn.waitFor(); await sleep(800);
    await tap(page, btn);
    await placed(page, f, btn, 'full screen');
    await page.screenshot({ path: `${OUT}/fullscreen-picker.png` });
    await choose(page, 'tada');
    check((await f.getByRole('textbox', { name: 'Text' }).inputValue()).includes('🎉'), 'full screen: chosen');
    await page.close();
}
await finish();
