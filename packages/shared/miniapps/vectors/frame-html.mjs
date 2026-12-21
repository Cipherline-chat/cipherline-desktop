// Writes frame-html-v1.json: what every host must turn an app's own HTML into before the browser reads it (contract 4.2).
// Expected results are written by hand here, not taken from any implementation. Readers: Electron (frame-html.test.ts), Next and phones (frame.rs).
import fs from 'node:fs';
const same = [
    '<head><meta charset="utf-8"><link rel="stylesheet" crossorigin href="./assets/i-1.css">\n<link rel=\'modulepreload\' href=\'./a.js\' /><linked-list></linked-list></head>',
    '<a href="#top">', "<a href='a/b.html?x=1'>", '<a href=/a/b >', '<use xlink:href="#i"/>', '<a data-href="https://x">', 'hrefs are fine', '', '<', '<link', '<iframe', '</iframe>', 'a < b > c', '<p>é漢字😀</p>', '<style>a:link{color:red}</style>',
];
const tag = [ // [the tag, the same tag after the rewrite]
    ['<link rel="dns-prefetch" href="#x">', '<x-link rel="dns-prefetch" href="#x">'], ['<LINK REL="PreConnect" href="#x">', '<x-LINK REL="PreConnect" href="#x">'],
    ['<link/rel="dns-prefetch"/href="#x">', '<x-link/rel="dns-prefetch"/href="#x">'], ['<link rel=dns-prefetch href="//x">', '<x-link rel=dns-prefetch data-href="//x">'],
    ['<link rel="dns&#45;prefetch" href="#x">', '<x-link rel="dns&#45;prefetch" href="#x">'], ['<link title=">" rel="dns-prefetch" href="#x">', '<x-link title=">" rel="dns-prefetch" href="#x">'],
    ["<link title='\"' rel='&#100;ns-prefetch' href='//x'>", "<x-link title='\"' rel='&#100;ns-prefetch' data-href='//x'>"], ['<link\frel="dns-prefetch">', '<x-link\frel="dns-prefetch">'],
    ['<link rel = "icon">', '<x-link rel = "icon">'], ['<link rel="stylesheet"rel="x">', '<x-link rel="stylesheet"rel="x">'], ['<link rel="dns-pre\0fetch">', '<x-link rel="dns-pre\0fetch">'], ['<link rel="icon" id="x"', '<x-link rel="icon" id="x"'],
    ['<iframe srcdoc="&lt;link">', '<x-iframe srcdoc="&lt;link">'], ['<Frame src=x>', '<x-Frame src=x>'], ['<fencedframe>', '<x-fencedframe>'], ['<iframe/src=x>', '<x-iframe/src=x>'], ['<link rel="stylesheet" href="https://x/a.css">', '<link rel="stylesheet" data-href="https://x/a.css">'],
];
const href = ['href="https://x"', "HREF='//x'", 'href=https://x', 'href="&#47;/x"', 'href="/\\x"', 'href="/\t/x"', 'href = "//x"', 'href="tel:1"', 'href'];
const cases = [
    ...same.map((s) => ({ in: s, out: s })),
    ...tag.map(([a, b]) => ({ in: `<p>é${a}</p>`, out: `<p>é${b}</p>` })),
    ...href.map((h) => ({ in: `<a x="1"${h}>é`, out: `<a x="1"data-${h}>é` })),
    { in: '<!-- <iframe --><p>', out: '<!-- <x-iframe --><p>' },
];
fs.writeFileSync(new URL('./frame-html-v1.json', import.meta.url), `${JSON.stringify({ v: 1, cases }, null, 1)}\n`);
