// browser_bridge.js — drive an installed Chrome/Edge via playwright-core.
// Input (stdin, one JSON line): { action: 'open'|'eval'|'snapshot'|'screenshot'|'close', url?, js?, wait_ms?, screenshot?, screenshot_path?, viewport?, user_agent? }
// Output (stdout, one JSON line): result object.
//
// Dependency resolution:
//   - playwright-core: required. Install it next to this file (npm i playwright-core)
//     or point the PLAYWRIGHT_CORE_PATH env var at its directory.
//   - Chrome/Edge: auto-detected on common paths, or set CHROME_PATH explicitly.
'use strict';

let input;
try {
  input = JSON.parse(require('fs').readFileSync(0, 'utf8').replace(/^\uFEFF/, '').trim());
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, error: 'cannot parse stdin JSON: ' + e.message }));
  process.exit(0);
}

const fs = require('fs');
const path = require('path');

function loadChromium() {
  // 1. explicit env override
  const explicit = process.env.PLAYWRIGHT_CORE_PATH;
  if (explicit) {
    try {
      return require(path.resolve(explicit)).chromium;
    } catch (e) {
      process.stdout.write(JSON.stringify({ ok: false, error: 'PLAYWRIGHT_CORE_PATH invalid: ' + e.message }));
      process.exit(0);
    }
  }
  // 2. node_modules next to this script (repo-local install)
  try {
    return require(path.join(__dirname, 'node_modules', 'playwright-core')).chromium;
  } catch (_) {}
  // 3. ancestor node_modules (monorepo-style layouts)
  try {
    return require('playwright-core').chromium;
  } catch (_) {}
  // 4. full playwright package
  try {
    return require('playwright').chromium;
  } catch (_) {}
  process.stdout.write(JSON.stringify({ ok: false, error: 'playwright-core not found. Run: npm i playwright-core (in this repo) or set PLAYWRIGHT_CORE_PATH' }));
  process.exit(0);
}

const chromium = loadChromium();

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
].filter(Boolean);

function pickExecutable() {
  for (const p of CHROME_CANDIDATES) {
    if (p && fs.existsSync(p)) return p;
  }
  return undefined;
}

(async () => {
  const action = input.action || 'open';
  const exec = pickExecutable();
  if (!exec) throw new Error('no Chrome/Edge executable found. Install Chrome or set CHROME_PATH');
  const browser = await chromium.launch({
    executablePath: exec,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions'],
  });
  try {
    const ctx = await browser.newContext({
      viewport: input.viewport || { width: 1280, height: 900 },
      userAgent: input.user_agent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      locale: 'zh-CN',
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30000);

    if (input.url) {
      await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    }
    if (input.wait_ms) {
      await page.waitForTimeout(input.wait_ms);
    }

    const out = { ok: true, action };

    if (action === 'open' || action === 'snapshot') {
      out.title = await page.title();
      out.url = page.url();
      if (action === 'open') {
        const text = await page.evaluate(() => (document.body ? document.body.innerText : ''));
        out.text = String(text || '').slice(0, 100000);
        if (input.screenshot) {
          const p = input.screenshot_path || path.join(__dirname, 'screenshot.png');
          await page.screenshot({ path: p, fullPage: false });
          out.screenshot = p;
        }
      } else {
        const elements = await page.evaluate(() => {
          const result = [];
          const push = (el) => {
            const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120);
            const item = { tag: el.tagName.toLowerCase(), text };
            if (el.href) item.href = el.href;
            if (el.name) item.name = el.name;
            if (el.type) item.type = el.type;
            if (el.placeholder) item.placeholder = el.placeholder;
            result.push(item);
          };
          document.querySelectorAll('a[href], button, input, textarea, select').forEach((el) => push(el));
          return result;
        });
        out.elements = (elements || []).slice(0, input.max_elements || 200);
      }
    } else if (action === 'eval') {
      if (!input.js) throw new Error('eval requires js');
      const src = String(input.js).trim();
      // Playwright treats strings as expressions; a function-valued string
      // (arrow or function declaration) must be invoked explicitly.
      const looksLikeFn = /^function\b/.test(src) || (/=>/.test(src) && /^\(/.test(src)) || /^async\s*\(/.test(src);
      const code = looksLikeFn ? '(' + src + ')()' : src;
      let value = await page.evaluate(code);
      let clean;
      try {
        clean = value === undefined ? null : JSON.parse(JSON.stringify(value));
      } catch (_) {
        clean = String(value);
      }
      out.result = clean;
      out.url = page.url();
    } else if (action === 'screenshot') {
      out.title = await page.title();
      out.url = page.url();
      const p = input.screenshot_path || path.join(__dirname, 'screenshot.png');
      await page.screenshot({ path: p, fullPage: false });
      out.screenshot = p;
    } else if (action === 'close') {
      out.url = page.url();
    } else {
      throw new Error('unknown action: ' + action);
    }

    process.stdout.write(JSON.stringify(out));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
});
