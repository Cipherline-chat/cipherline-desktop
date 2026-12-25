// What the harness scripts share: the built page plus the pretend native app, and the walks through it.
// playwright-core and chrome-headless-shell are not dependencies of the repo: point PW_CORE / PW_CHROMIUM_EXE at yours.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildInto } from '../build.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PW_CORE = process.env.PW_CORE || '/home/antigravity/cl-call-test/node_modules/playwright-core';
const CHROMIUM = process.env.PW_CHROMIUM_EXE
    || '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';

export async function makeHarness() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-automations-harness-'));
    await buildInto(dir);
    fs.copyFileSync(path.join(here, 'fake.js'), path.join(dir, 'fake.js'));
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    fs.writeFileSync(path.join(dir, 'harness.html'), html.replace('<script src="./app.js">', '<script src="./fake.js"></script>\n<script src="./app.js">'));
    // `-x2` is the enlarged-text copy openPage makes.
    return { dir, remove: () => { for (const d of [dir, `${dir}-x2`]) fs.rmSync(d, { recursive: true, force: true }); } };
}

export async function launch() {
    const { chromium } = createRequire(import.meta.url)(PW_CORE);
    return chromium.launch({ executablePath: CHROMIUM });
}

/**
 * The page opened from a file, as a web view opens it from the app's assets. `zoom: 2` doubles every font size in the stylesheet the way
 * Android's system text size does (layout sizes stay).
 */
export async function openPage(browser, harness, { width = 375, height = 667, s = 'list', theme = 'dark', zoom = 1, locale = 'en', top = 0, bottom = 0, query = {} } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, reducedMotion: 'reduce', timezoneId: 'America/Chicago', locale: 'en-US' });
    const page = await context.newPage();
    page.errors = [];
    page.on('pageerror', e => page.errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') page.errors.push(m.text()); });
    let dir = harness.dir;
    if (zoom !== 1) {
        dir = `${harness.dir}-x${zoom}`;
        if (!fs.existsSync(dir)) {
            fs.cpSync(harness.dir, dir, { recursive: true });
            const css = fs.readFileSync(path.join(dir, 'app.css'), 'utf8')
                .replace(/(font-size|line-height):\s*(\d*\.?\d+)(px|rem)/g, (_m, p, n, u) => `${p}:${Number(n) * zoom}${u}`)
                .replace(/font:\s*((?:(?:italic|normal|bold|\d{3})\s+)*)(\d*\.?\d+)px/g, (_m, w, n) => `font:${w}${Number(n) * zoom}px`);
            fs.writeFileSync(path.join(dir, 'app.css'), `body{font-size:${14 * zoom}px}\n${css}`);
        }
    }
    const params = new URLSearchParams({ s, theme, locale, top: String(top), bottom: String(bottom), ...query });
    await page.goto(`${pathToFileURL(path.join(dir, 'harness.html'))}?${params}`);
    await page.waitForSelector('.mcard', { timeout: 8000 }).catch(() => page.errors.push('the sheet never opened'));
    await page.waitForTimeout(350);
    return page;
}

const settle = page => page.waitForTimeout(350);
export const click = async (page, locator) => { await locator.scrollIntoViewIfNeeded(); await locator.click(); await settle(page); };
export const button = (page, name) => page.getByRole('button', { name, exact: true });
export const editFirst = page => click(page, button(page, 'Edit').first());

/** Every screen the task asks to see. `run` walks there from a fresh page. */
export const flows = {
    list: { opts: { s: 'list' }, run: async () => {} },
    empty: { opts: { s: 'none' }, run: async page => { await click(page, page.locator('.mab-top .mk-link')); } },
    'editor-new': { opts: { s: 'none' }, run: async () => {} },
    'editor-full': { opts: { s: 'full' }, run: editFirst },
    'step-picker': {
        opts: { s: 'full' },
        // The first step's kind picker (in the full automation it sits inside an If).
        run: async page => { await editFirst(page); await click(page, page.locator('.mab-branch .mab-step-top').first().getByRole('button').first()); },
    },
    'role-picker': {
        opts: { s: 'none' },
        run: async page => { await click(page, page.locator('.mab-field.is-role .selt').first()); },
    },
    'zone-picker': {
        opts: { s: 'full' },
        run: async page => { await editFirst(page); await click(page, page.getByRole('button', { name: /time zone/i }).first()); },
    },
    'try-member': {
        opts: { s: 'full' },
        run: async page => {
            await editFirst(page);
            await click(page, page.getByRole('button', { name: /Try it on a member/ }));
            await click(page, page.getByRole('button', { name: 'Member', exact: true }));
            await click(page, page.getByRole('option', { name: 'Pip Marlow' }));
            await click(page, page.getByRole('button', { name: 'Try it', exact: true }));
            await page.locator('.mab-plan').first().scrollIntoViewIfNeeded();
        },
    },
    simulate: {
        opts: { s: 'list' },
        run: async page => {
            await editFirst(page);
            await click(page, page.getByRole('button', { name: 'Simulate' }));
            await page.locator('.mab-sim').first().scrollIntoViewIfNeeded();
        },
    },
    'editor-triggers-2': { opts: { s: 'full' }, run: async page => { await click(page, button(page, 'Edit').nth(1)); } },
    'editor-triggers-3': { opts: { s: 'full' }, run: async page => { await click(page, button(page, 'Edit').nth(2)); } },
    'long-list': { opts: { s: 'long' }, run: async () => {} },
    'long-editor': { opts: { s: 'long' }, run: async page => { await editFirst(page); } },
    problems: {
        opts: { s: 'none' },
        run: async page => { await click(page, page.getByRole('button', { name: 'Save automation' })); await page.getByTestId('mab-problem').first().evaluate(e => e.scrollIntoView({ block: 'center' })); },
    },
    discard: {
        opts: { s: 'list' },
        run: async page => {
            await editFirst(page);
            await page.getByRole('textbox', { name: 'Name' }).fill('Welcome new crew, again');
            await settle(page);
            await click(page, page.locator('.mab-top .mk-link'));
        },
    },
    'create-role': {
        opts: { s: 'none' },
        run: async page => {
            await click(page, page.locator('.mab-field.is-role .selt').first());
            await click(page, page.getByRole('option', { name: '+ Create a role…' }));
            await page.getByRole('textbox', { name: 'Role name' }).fill('Deck Hand');
        },
    },
    'team-email': {
        opts: { s: 'full' },
        run: async page => { await editFirst(page); await page.locator('.mab-email-team').evaluate(e => e.scrollIntoView({ block: 'center' })); await settle(page); },
    },
    wording: {
        opts: { s: 'full' },
        run: async page => {
            await editFirst(page);
            const wording = page.locator('.mab-wording').first();
            await click(page, wording.getByRole('tab', { name: 'My own words' }));
            await wording.getByRole('textbox', { name: 'What the notice says' }).fill('Welcome aboard, {user}. Say hello in the harbor.');
            await click(page, wording.getByRole('button', { name: 'Save these words' }));
            await wording.evaluate(e => e.scrollIntoView({ block: 'center' }));
        },
    },
    'channel-menu': {
        opts: { s: 'voice' },
        run: async page => { await editFirst(page); await click(page, page.locator('.mab-field.is-channels .mk-pill').first()); },
    },
    'delete-question': { opts: { s: 'list' }, run: async page => { await click(page, button(page, 'Delete').first()); } },
};
