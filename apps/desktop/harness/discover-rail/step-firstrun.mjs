// After sign-in on a fresh profile: "Start fresh", then dismiss first-run dialogs ("Use recommended", onboarding skips)
// until the server rail is up.
const S = process.env.S;
export default async (page) => {
  const rail = page.locator('[title="Create or Join Server"]:visible, [aria-label="Create or Join Server"]:visible').first();
  for (let i = 0; i < 90; i++) {
    for (const name of ['Start fresh', 'Use recommended', 'Skip', 'Skip tour', 'Not now', 'Maybe later', 'Got it', 'Close']) {
      const b = page.getByText(name, { exact: true }).first();
      if (await b.isVisible().catch(() => false)) { await b.click().catch(() => {}); await page.waitForTimeout(800); }
    }
    if (i > 10 && await rail.isVisible().catch(() => false)) break;
    await page.waitForTimeout(1000);
  }
  await page.screenshot({ path: `${S}/firstrun.png` });
  return await page.evaluate(() => document.body.innerText.slice(0, 400));
};
