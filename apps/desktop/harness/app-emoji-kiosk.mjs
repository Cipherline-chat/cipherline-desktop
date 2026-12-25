// kiosk: the page icon, on the app's page inside the App Settings dialog
import { open, appFrame, placed, check, finish, OUT, sleep, picker, tap } from './app-emoji-shots.mjs';
const gone = async (page, name) => { await picker(page).waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined); await sleep(300);
    check(!(await picker(page).isVisible().catch(() => false)) && await page.locator('[data-mapp-emoji-anchor]').count() === 0, `${name}: picker closed, nothing left behind`);
    check(await page.getByRole('dialog').count() >= 1, `${name}: App Settings still open`); };
const choose = async (page, q) => { await page.locator('em-emoji-picker input').fill(q); await sleep(900); await page.keyboard.press('Enter'); };
const RUNS = [
    { size: [1366, 768, 1], theme: 'dark', more: [[1000, 720], [1920, 1080]] },
    { size: [1366, 768, 1], theme: 'light', more: [[1000, 720]] },
    { size: [1706, 960, 1.5], theme: 'dark', more: [] },
];
for (const run of RUNS) {
    const tag = `${run.theme} ${run.size[0]}x${run.size[1]}@${run.size[2]}`;
    const page = await open({ app: 'kiosk', scene: 'apptab', theme: run.theme, size: run.size });
    const f = await appFrame(page);
    await f.getByPlaceholder('example.com/menu').fill('status.example.org');
    await tap(page, f.getByRole('button', { name: 'Add', exact: true }).first());
    const btn = f.locator('button.icon-pick');
    await btn.waitFor(); await sleep(1500);
    await tap(page, btn);
    await placed(page, f, btn, `kiosk ${tag}`);
    await page.screenshot({ path: `${OUT}/kiosk-picker-${run.theme}-${run.size[0]}@${run.size[2]}.png` });
    await choose(page, 'party_blob');
    await gone(page, `${tag} chosen`);
    await f.locator('button.icon-pick img.emj').waitFor({ timeout: 10_000 }).then(() => check(true, `${tag}: the server emoji is on the button, with its picture`), () => check(false, `${tag}: server emoji picture`));
    await sleep(800);
    await page.screenshot({ path: `${OUT}/kiosk-chosen-${run.theme}-${run.size[0]}@${run.size[2]}.png` });
    await tap(page, btn); await picker(page).waitFor(); await sleep(600);
    await page.keyboard.press('Escape'); await gone(page, `${tag} Escape`);
    check(await f.locator('button.icon-pick img.emj').count() === 1, `${tag}: Escape changed nothing`);
    await sleep(700);
    await tap(page, btn); await picker(page).waitFor(); await sleep(600);
    await page.mouse.click(30, 30); await sleep(500);
    check(!(await picker(page).isVisible().catch(() => false)), `${tag}: a press outside closes the picker`);
    for (const [w, h] of run.more) {
        if (!(await page.getByRole('dialog').count())) break;
        await page.setViewportSize({ width: w, height: h }); await sleep(1500);
        await btn.scrollIntoViewIfNeeded(); await sleep(700);
        await tap(page, btn);
        await placed(page, f, btn, `kiosk ${run.theme} ${w}x${h}`);
        await page.screenshot({ path: `${OUT}/kiosk-picker-${run.theme}-${w}@1.png` });
        await choose(page, 'thumbsup');
        await gone(page, `${run.theme} ${w}x${h}`); await sleep(700);
    }
    await page.close();
}
await finish();
