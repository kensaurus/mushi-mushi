#!/usr/bin/env node
/**
 * Browser proof for the keyboard element picker (report 5ec5f9e8).
 * Serves the built SDK on a local page, opens the real widget routes, and
 * drives Tab / Enter / Escape at 1280x720.
 *
 *   pnpm --filter @mushi-mushi/web build
 *   node packages/web/scripts/keyboard-picker.browser.mjs
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = join(ROOT, 'dist');
const VIEWPORT = { width: 1280, height: 720 };

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Keyboard picker fixture</title>
  </head>
  <body>
    <h1 id="title">Checkout</h1>
    <p id="blurb">A long paragraph a keyboard user should not have to tab through.</p>
    <button id="pay">Pay now</button>
    <a id="help" href="/help">Help</a>
    <div id="host"></div>
    <iframe id="frame" title="Hosted frame" srcdoc="<button id='in-frame'>Inside frame</button>"></iframe>
    <script>
      const host = document.getElementById('host');
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = '<button id="shadow-btn">Inside shadow</button>';
    </script>
    <script
      src="/mushi.loader.global.js"
      data-project="00000000-0000-4000-8000-000000000000"
      data-key="mushi_test_keyboard_picker_00000000"
      data-endpoint="http://127.0.0.1:9"
      data-locale="en"
    ></script>
  </body>
</html>`;

const TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

function startServer() {
  return new Promise((resolveServer) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'content-type': TYPES['.html'] });
        res.end(PAGE);
        return;
      }
      try {
        const file = join(DIST, url.pathname.replace(/^\//, ''));
        if (!file.startsWith(DIST)) {
          res.writeHead(403);
          res.end();
          return;
        }
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(0, '127.0.0.1', () => resolveServer(server));
  });
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const server = await startServer();
const { port } = server.address();
const origin = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
});

try {
  const page = await browser.newPage({ viewport: VIEWPORT });
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(msg.text());
  });
  await page.goto(origin + '/', { waitUntil: 'load' });
  try {
    await page.waitForSelector('#mushi-mushi-widget', { state: 'attached', timeout: 10_000 });
  } catch (err) {
    throw new Error(`widget host missing. page errors: ${pageErrors.join(' | ') || 'none'}. ${err}`);
  }

  await page.evaluate(() => {
    const host = document.querySelector('#mushi-mushi-widget');
    host?.shadowRoot?.querySelector('.mushi-trigger')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const host = document.querySelector('#mushi-mushi-widget');
    return Boolean(host?.shadowRoot?.querySelector('.mushi-panel.open, .mushi-panel'));
  });

  const opened = await page.evaluate(() => {
    const host = document.querySelector('#mushi-mushi-widget');
    const btn = host?.shadowRoot?.querySelector('[data-action="element"]');
    if (!btn) return false;
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return true;
  });
  assert(opened, 'Point at it button missing on the open report panel');

  await page.waitForSelector('[data-mushi-picker-live="true"]', { timeout: 10_000 });
  await page.keyboard.press('Tab');
  const afterFirstTab = await page.locator('[data-mushi-picker-live="true"]').textContent();
  assert(afterFirstTab && /Checkout|h1/i.test(afterFirstTab), `first Tab should land on the heading, got: ${afterFirstTab}`);
  assert(!/paragraph/i.test(afterFirstTab ?? ''), 'paragraph must not be a keyboard candidate');

  await page.keyboard.press('Tab');
  const afterSecondTab = await page.locator('[data-mushi-picker-live="true"]').textContent();
  assert(afterSecondTab && /Pay now/i.test(afterSecondTab), `second Tab should land on Pay now, got: ${afterSecondTab}`);
  assert(!/Inside shadow/i.test(afterSecondTab ?? ''), 'open shadow roots stay pointer-only');
  assert(!/Inside frame/i.test(afterSecondTab ?? ''), 'iframe contents stay pointer-only');

  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const host = document.querySelector('#mushi-mushi-widget');
    const panel = host?.shadowRoot?.querySelector('.mushi-panel');
    return panel && getComputedStyle(panel).display !== 'none';
  });
  const focusedAfterPick = await page.evaluate(() => {
    const host = document.querySelector('#mushi-mushi-widget');
    const active = host?.shadowRoot?.activeElement;
    return active?.getAttribute('data-action') ?? active?.textContent ?? '';
  });
  assert(/element|Point at it|selected/i.test(focusedAfterPick), `focus should return to Point at it, got: ${focusedAfterPick}`);

  const openedAgain = await page.evaluate(() => {
    const host = document.querySelector('#mushi-mushi-widget');
    const btn = host?.shadowRoot?.querySelector('[data-action="element"]');
    btn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return Boolean(btn);
  });
  assert(openedAgain, 'Point at it button missing for the cancel path');
  await page.waitForSelector('[data-mushi-picker-live="true"]', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[data-mushi-picker-live="true"]'));
  const focusedAfterCancel = await page.evaluate(() => {
    const host = document.querySelector('#mushi-mushi-widget');
    return host?.shadowRoot?.activeElement?.getAttribute('data-action') ?? '';
  });
  assert(focusedAfterCancel === 'element', `Escape should restore focus to Point at it, got: ${focusedAfterCancel}`);

  const size = page.viewportSize();
  assert(size?.width === VIEWPORT.width && size?.height === VIEWPORT.height, 'viewport drifted from 1280x720');
  console.log('keyboard picker browser test passed at 1280x720');
} finally {
  await browser.close();
  server.close();
}
