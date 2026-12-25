// Draws the installer splash bitmaps (splash-<dpi%>.bmp) used by ../installer-hooks.nsh.
// Run from the repo root: node apps/desktop-host/windows/splash/make.cjs   (needs playwright-core, a Chrome via $CHROME, and python3 + Pillow)
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { chromium } = require('playwright-core');
const root = path.resolve(__dirname, '../../../..');
const font = fs.readFileSync(path.join(root, 'apps/desktop/src/assets/fonts/fredoka-latin.woff2')).toString('base64');
const logo = fs.readFileSync(path.join(root, 'apps/desktop/build-assets/icon.svg')).toString('base64');
const html = `<style>@font-face{font-family:F;src:url(data:font/woff2;base64,${font})}
body{margin:0;box-sizing:border-box;width:420px;height:280px;border:2px solid #1F8F86;border-radius:12px;background:#0B0F1E;display:flex;flex-direction:column;align-items:center;font-family:F}
img{width:112px;height:112px;margin-top:32px}p{margin:6px 0 0;color:#F4F7FF;font-size:32px;line-height:40px;font-weight:600}small{color:#A7B3D4;font-size:15px;line-height:22px}</style>
<img src="data:image/svg+xml;base64,${logo}"><p>Cipherline</p><small>Installing\u2026</small>`;
(async () => {
  const b = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const dpi of [100, 125, 150, 200]) {
    const p = await b.newPage({ viewport: { width: 420, height: 280 }, deviceScaleFactor: dpi / 100 });
    await p.setContent(html); await p.evaluate(() => document.fonts.ready);
    const png = path.join(__dirname, `splash-${dpi}.png`), bmp = png.replace('.png', '.bmp');
    await p.screenshot({ path: png });
    cp.execFileSync('python3', ['-c', 'import sys;from PIL import Image;Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2])', png, bmp]);
    fs.unlinkSync(png); await p.close();
  }
  await b.close();
})();
