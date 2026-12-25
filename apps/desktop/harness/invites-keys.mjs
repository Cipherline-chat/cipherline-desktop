// Tabs through harness/invites.html?only=data and checks that every button is reached, has a name that tells it apart,
// and shows a focus mark. INV_PORT=5257 node harness/invites-keys.mjs
import { chromium, exe } from './reaction-center-measure.mjs';

const browser = await chromium.launch({ executablePath: exe });
let bad = 0;
for (const theme of ['dark', 'light']) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 720 } });
  await page.goto(`http://127.0.0.1:${process.env.INV_PORT ?? 5257}/harness/invites.html?theme=${theme}&w=440&only=data`, { timeout: 120000 });
  await page.waitForSelector('[data-scene]', { timeout: 90000 });
  await page.waitForTimeout(2000);
  const want = await page.locator('#chat button:not([disabled])').count();
  const seen = [];
  for (let i = 0; i < want + 3; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const s = getComputedStyle(e);
      return { scene: e.closest('[data-scene]')?.dataset.scene, name: e.getAttribute('aria-label') || e.textContent.trim(), mark: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? 'outline' : s.boxShadow };
    });
    if (at?.scene && !seen.some(x => x.scene === at.scene && x.name === at.name)) seen.push(at);
  }
  console.log(theme, `${seen.length}/${want} buttons reached`);
  if (seen.length < want) bad++;
  for (const x of seen) { console.log(`  ${x.scene} | ${x.name} | ${x.mark === 'outline' ? 'outline' : 'shadow'}`); if (!x.name || x.mark === 'none') bad++; }
  await page.close();
}
await browser.close();
console.log(bad ? `FAILED ${bad}` : 'ok');
process.exit(bad ? 1 : 0);
