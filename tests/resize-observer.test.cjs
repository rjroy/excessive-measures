const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

// Manual browser check (Playwright and Chromium must already be installed):
// NODE_PATH=/path/to/node_modules node tests/resize-observer.test.cjs --head
// Use --worktree to test the current index.html instead of git HEAD.
const source = process.argv[2];
const root = resolve(__dirname, '..');
const normal = { width: 1280, height: 800 };
const compact = { width: 560, height: 360 };

test('title, bench, catalog, and research resize without window errors', {
  skip: !['--head', '--worktree'].includes(source) && 'Run manually with --head or --worktree',
}, async () => {
  const run = mkdtempSync('/tmp/opencode/em-resize-');
  let context;
  try {
    // Set TMPDIR before importing Playwright so its auxiliary files are isolated too.
    delete process.env.DISPLAY;
    delete process.env.WAYLAND_DISPLAY;
    for (const key of [
      'HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME',
      'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
    ]) {
      const dir = join(run, key);
      mkdirSync(dir, { mode: 0o700 });
      process.env[key] = dir;
    }
    const { chromium } = require('playwright');
    const site = join(run, 'game');
    mkdirSync(site);
    const html = join(site, 'index.html');
    if (source === '--head') {
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
      console.log(`Testing git HEAD ${head}`);
      writeFileSync(html, execFileSync('git', ['show', `${head}:index.html`], { cwd: root }));
    } else {
      console.log('Testing working-tree index.html');
      copyFileSync(join(root, 'index.html'), html);
    }
    copyFileSync(join(root, '..', 'three.min.js'), join(run, 'three.min.js'));
    context = await chromium.launchPersistentContext(join(run, 'profile'), {
      executablePath: process.env.CHROMIUM_PATH || '/usr/sbin/chromium',
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      viewport: normal,
    });
    await context.addInitScript(() => {
      window.resizeTestErrors = [];
      // ResizeObserver delivery failures are reported on window, not reliably as pageerror.
      window.addEventListener('error', event => window.resizeTestErrors.push(event.message));
    });
    const page = context.pages()[0];
    page.setDefaultTimeout(10_000);
    const errors = [];
    async function step(label, action) {
      await action();
      const messages = await page.evaluate(async () => {
        // Cross rendering updates so ResizeObserver can deliver after the action.
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        return window.resizeTestErrors.splice(0);
      });
      console.log(`${label}: ${messages.length ? messages.join('; ') : 'no window errors'}`);
      errors.push(...messages.map(message => `${label}: ${message}`));
    }
    function resize(surface, size) {
      return step(`${surface}: resize to ${size.width}x${size.height}`, () => page.setViewportSize(size));
    }
    const bench = page.locator('#engineering-bench[open]');
    const research = page.locator('#research-dept[open]');
    for (const [start, other] of [[normal, compact], [compact, normal]]) {
      const range = `${start.width}x${start.height}`;
      await page.setViewportSize(start);
      await step(`title: load at ${range}`, () => page.goto(pathToFileURL(html).href));
      await resize('title', other);
      await resize('title', start);
      await step(`bench: press E at ${range}`, async () => {
        await page.keyboard.press('e');
        await bench.locator('#bench-build').waitFor();
      });
      await resize('bench', other);
      await resize('bench', start);
      if (start === compact) {
        const cue = bench.locator('#bench-build-cue');
        await step(`bench: cue visible at ${range}`, () => cue.waitFor({ state: 'visible' }));
        await step(`bench: cue hides after scrolling at ${range}`, async () => {
          const scrollTop = await bench.locator('#bench-work').evaluate(panel => {
            panel.scrollTop = panel.scrollHeight;
            return panel.scrollTop;
          });
          assert.ok(scrollTop > 0, 'Compact bench should scroll');
          await cue.waitFor({ state: 'hidden' });
        });
      }
      await step(`catalog: open at ${range}`, async () => {
        await bench.locator('#bench-catalog-toggle').click();
        await bench.locator('#bench-catalog').waitFor();
      });
      await resize('catalog', other);
      await resize('catalog', start);
      await step(`bench: close at ${range}`, async () => {
        await page.keyboard.press('Escape');
        await bench.waitFor({ state: 'hidden' });
      });
      await step(`research: press B at ${range}`, async () => {
        await page.keyboard.press('b');
        await research.waitFor();
      });
      await resize('research', other);
      await resize('research', start);
    }
    assert.equal(errors.length, 0, errors.join('\n'));
  } finally {
    try {
      await context?.close();
    } finally {
      rmSync(run, { recursive: true });
    }
  }
});
