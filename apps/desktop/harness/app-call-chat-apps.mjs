// Pictures of the REAL apps (packages/miniapps-builtin) mid-use, at the sizes they have in the window, for app-call-chat-frame.html.
//   node harness/app-call-chat-apps.mjs <out dir> <board|cal>-<W>x<H>[-light] ...
import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { drive } from '../../../packages/miniapps-sdk/harness/drive.mjs';
const [out, ...jobs] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const people = ['Dawson', 'Elena', 'Kenji', 'Mira'];
const press = (f, name) => f.getByRole('button', { name }).first().click({ timeout: 20000 });
for (const job of jobs) {
  const [, app, w, h, theme] = job.match(/^(\w+)-(\d+)x(\d+)(?:-(\w+))?$/);
  const file = join(out, `${job}.png`);
  if (existsSync(file)) continue;
  const dir = new URL(`../../../packages/miniapps-builtin/${{ cal: 'calendar', board: 'boardnight' }[app]}`, import.meta.url).pathname;
  const d = await drive({ dir, people, size: [Number(w), Number(h)], q: theme ? `theme=${theme}` : '' });
  const f = Object.fromEntries(people.map((p) => [p, d.frame(p)]));
  try {
    await d.sleep(1000);
    if (app === 'board') {
      await f.Dawson.locator('.bn-tile', { hasText: 'Ludo' }).click();
      await press(f.Dawson, 'Open the table'); await d.sleep(1500);
      for (const p of people.slice(1)) { await press(f[p], /^Join /); await d.sleep(1200); }
      if (await f.Dawson.getByRole('button', { name: 'Start the game' }).count()) await press(f.Dawson, 'Start the game');
      await d.sleep(2500);
      for (let k = 0; k < Number(process.env.TURNS ?? 60); k++) for (const p of people) { // a game some way in
        const roll = f[p].getByRole('button', { name: /^Roll/ }); if (await roll.count() && await roll.first().isEnabled()) { await roll.first().click({ timeout: 1500 }).catch(() => {}); await d.sleep(350); }
        const piece = f[p].locator('.ludo button:not([disabled]), .ludo [role=button]').first(); if (await piece.count()) { await piece.click({ timeout: 800 }).catch(() => {}); await d.sleep(250); }
      }
      await d.sleep(1500);
    } else if (app === 'cal') {
      for (const [name, days, time, who] of [['Movie night: loser picks', 1, '20:00', 3], ['Hike, easy trail', 3, '10:00', 2], ['Table Flip tournament', 6, '19:30', 3], ['Book club: chapters 9 to 14', 9, '18:00', 1]]) {
        await f.Dawson.getByRole('button', { name: 'New event', exact: true }).first().click();
        await f.Dawson.getByLabel('Name', { exact: true }).fill(name);
        await f.Dawson.getByLabel('Date').fill(new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10));
        await f.Dawson.getByLabel(/^(Time|Starts?)/).first().fill(time).catch(() => {});
        await f.Dawson.getByRole('button', { name: 'Add event', exact: true }).click();
        await f.Dawson.getByRole('heading', { name }).waitFor(); await f.Dawson.getByRole('button', { name: 'Back', exact: true }).click();
        for (const p of people.slice(1, 1 + who)) { await f[p].locator('.card', { hasText: name }).first().click(); await f[p].locator('.ans.going').click(); await d.sleep(300); await f[p].getByRole('button', { name: 'Back', exact: true }).click(); }
      }
      await d.sleep(9000);
    }
  } catch (e) { console.log(job, 'STOPPED', e.message.split('\n').slice(0, 4).join(' | ')); }
  await d.shot('Dawson', file);
  console.log(job, 'errors', d.errors.slice(0, 2));
  await d.close();
}
