import { createRequire } from 'node:module'; import fs from 'node:fs'; import http from 'node:http';
const require = createRequire('/home/antigravity/.local/share/playwright-mcp/node_modules/');
const { chromium } = require('playwright-core');
const srv = http.createServer((req,res)=>{const f='.'+req.url.split('?')[0];try{const b=fs.readFileSync(f);res.setHeader('content-type',f.endsWith('.html')?'text/html':f.endsWith('webm')?'video/webm':'image/gif');res.end(b)}catch{res.statusCode=404;res.end()}}).listen(5311);
import cp from 'node:child_process';
const proc = cp.spawn(process.env.PW_CHROMIUM_EXE, ['--remote-debugging-port=9533','--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required','--user-data-dir=/tmp/claude-1001/s/342668998962/scratchpad/gifb/prof','about:blank'],{stdio:'ignore'});
await new Promise(r=>setTimeout(r,2000));
const browser = await chromium.connectOverCDP('http://127.0.0.1:9533');
browser.process=()=>proc;
const pids = async()=>{ // all chromium procs of this browser
  const out=(await import('node:child_process')).execSync(`ps -eo pid,ppid,args | grep -F "${browser.process().pid}" | grep -v grep`).toString(); return out;};
const tree = (root)=>{const cp=require('node:child_process');const all=cp.execSync('ps -eo pid=,ppid=').toString().trim().split('\n').map(l=>l.trim().split(/\s+/).map(Number));const s=new Set([root]);let ch=true;while(ch){ch=false;for(const [p,pp] of all) if(s.has(pp)&&!s.has(p)){s.add(p);ch=true}}return [...s]};
const cpu=(pl)=>{let t=0;for(const p of pl){try{const f=fs.readFileSync(`/proc/${p}/stat`,'utf8').split(') ')[1].split(' ');t+=(+f[11])+(+f[12]);}catch{}}return t/100};
for (const mode of (process.env.MODES||'base,gate').split(',')) {
  const ctx=browser.contexts()[0]; const page = await ctx.newPage();await page.setViewportSize({width:800,height:600});
  await page.goto(`http://127.0.0.1:5311/bench.html?kind=${process.env.KIND||""}&mode=${mode}&n=${process.env.N||40}`);
  await page.waitForTimeout(4000);
  const pl=tree(browser.process().pid); const a=cpu(pl); await page.waitForTimeout(10000); const b=cpu(tree(browser.process().pid));
  console.log(mode,'cpu seconds per 10s wall (=%core*0.1):',(b-a).toFixed(2));
  await page.close();
}
proc.kill(); srv.close();
