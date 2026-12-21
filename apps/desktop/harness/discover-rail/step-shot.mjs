// Screenshot the window as it is now: args[0] = file name (no extension).
const S = process.env.S;
export default async (page, { args }) => {
  await page.screenshot({ path: `${S}/${args[0] ?? 'now'}.png` });
  return await page.evaluate(() => document.body.innerText.slice(0, 300));
};
