const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

// Manual browser regression (requires Playwright and Chromium):
// NODE_PATH=/path/to/node_modules node tests/debrief-input.test.cjs --head
// Use --worktree for the current index.html; set CHROMIUM_PATH if needed.
const source = process.argv[2];
const root = resolve(__dirname, '..');

test('debrief input and Field preference in Chromium', {
  skip: !['--head', '--worktree'].includes(source) && 'Run manually with --head or --worktree',
}, async t => {
  const run = mkdtempSync('/tmp/opencode/em-debrief-');
  const dirs = ['HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR'];
  const originalEnv = Object.fromEntries([...dirs, 'DISPLAY', 'WAYLAND_DISPLAY'].map(key => [key, process.env[key]]));
  let context;
  try {
    delete process.env.DISPLAY;
    delete process.env.WAYLAND_DISPLAY;
    for (const key of dirs) {
      const dir = join(run, key);
      mkdirSync(dir, { mode: 0o700 });
      process.env[key] = dir;
    }
    // Control simulation timing and inject lethal damage, without replacing
    // input, game transitions, or the browser's native button activation.
    const html = source === '--head'
      ? execFileSync('git', ['show', 'HEAD:index.html'], { cwd: root, encoding: 'utf8' })
      : readFileSync(join(root, 'index.html'), 'utf8');
    const moduleEnd = /<\/script>(?=\s*<\/body>)/;
    assert.match(html, moduleEnd);
    const site = join(run, 'game');
    mkdirSync(site);
    const file = join(site, 'index.html');
    writeFileSync(file, html.replace(moduleEnd, `
      renderer.setAnimationLoop(null);
      _clock.getDelta = () => STEP;
      window.debriefTest = {
        frame,
        lose() { sim.p.hp = 0; frame(); },
        siteName() { return sim.site.name; },
      };
    </script>`));
    copyFileSync(join(root, '..', 'three.min.js'), join(run, 'three.min.js'));
    const { chromium } = require('playwright');
    context = await chromium.launchPersistentContext(join(run, 'profile'), {
      executablePath: process.env.CHROMIUM_PATH || '/usr/sbin/chromium',
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      viewport: { width: 1280, height: 800 },
    });

    const gameUrl = pathToFileURL(file).href;
    async function check(name, behavior, launch = '#seed=1') {
      await t.test(name, async () => {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.stack ?? error.message));
        page.setDefaultTimeout(10_000);
        try {
          await page.goto(`${gameUrl}${launch}`);
          const tick = () => page.evaluate(() => window.debriefTest.frame());
          const press = async key => { await page.keyboard.press(key); await tick(); };
          const debrief = async message => assert.ok(await page.locator('#over.show').isVisible(), message);
          const playing = async message => assert.ok(await page.locator('#hud').isVisible(), message);
          const lose = async () => {
            await page.evaluate(() => window.debriefTest.lose());
            await debrief('Lethal damage must show the debrief');
            assert.equal(await page.locator('#over-title').textContent(), 'Hull failure');
          };
          const retry = page.locator('#retry');
          const deploy = async (key = 'Space') => {
            await press(key);
            await playing(`${key} still deploys from the title`);
            assert.equal(await page.locator('#hud-dash').textContent(), 'Ready', 'Deploy must not consume a dash');
          };
          const focusRetry = async () => {
            await retry.focus();
            assert.ok(await retry.evaluate(button => button === document.activeElement));
          };
          await behavior({ page, tick, press, debrief, playing, lose, deploy, retry, focusRetry });
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }

    for (const key of ['Space', 'Enter']) {
      await check(`held ${key} across a loss cannot retry`, async ({ page, tick, press, debrief, playing, lose, deploy, focusRetry }) => {
        await deploy(key);
        await page.keyboard.down(key);
        await tick();
        assert.notEqual(await page.locator('#hud-dash').textContent(), 'Ready', `${key} still dashes in combat`);
        await lose();
        await focusRetry();
        await tick();
        await debrief(`Holding ${key} must not retry`);
        await page.keyboard.down(key); // Playwright emits a repeat for an already down key.
        await tick();
        await debrief(`Repeating ${key} must not retry`);
        await page.keyboard.up(key);
        await tick();
        await debrief(`Releasing ${key} on focused Retry must not retry`);
        await press('Enter');
        await playing('Fresh Enter on focused Retry must deploy');
      });
    }

    for (const focused of [false, true]) {
      await check(`fresh Space immediately after loss is ignored${focused ? ' on focused Retry' : ''}`, async ({
        page, tick, press, debrief, playing, lose, deploy, focusRetry,
      }) => {
        await deploy();
        await lose();
        if (focused) await focusRetry();
        else await page.locator('#debrief-work').focus();
        await press('Space');
        await debrief('Space must not retry by shortcut or native button activation');
        if (!focused) {
          await page.locator('body > canvas').click({ position: { x: 4, y: 4 } });
          await tick();
          await debrief('Clicking the backdrop instead of Retry must not deploy');
        }
        await press('Enter');
        await playing('Fresh Enter must retry');
      });
    }

    for (const activation of ['pointer', 'assistive click']) {
      await check(`explicit Retry via ${activation} still deploys`, async ({ deploy, lose, retry, tick, playing }) => {
        await deploy();
        await lose();
        if (activation === 'pointer') await retry.click();
        else await retry.evaluate(button => button.click()); // Activation without pointer metadata.
        await tick();
        await playing('Clicking Retry must deploy');
      });
    }

    await check('debrief preserves kit, Research, Return to lab, and focused button activation', async ({ page, press, debrief, lose, deploy }) => {
      await deploy();
      await lose();
      const kit = page.locator('#kit-name');
      const initialKit = await kit.textContent();
      await press('d');
      assert.notEqual(await kit.textContent(), initialKit);
      await press('ArrowLeft');
      assert.equal(await kit.textContent(), initialKit);
      await press('b');
      assert.equal(await page.locator('#research-dept').evaluate(dialog => dialog.open), true);
      await press('Escape');
      await debrief('Closing Research must return to debrief');
      await page.locator('#return-lab').focus();
      await press('Enter');
      assert.ok(await page.locator('#title.show').isVisible(), 'Enter must activate the focused Return to lab button');
      await deploy();
      await lose();
      await press('l');
      assert.ok(await page.locator('#title.show').isVisible(), 'L must return to the lab');
    });

    await check('normal deployments remember the last Field without saving seeded runs', async ({ page, tick, playing }) => {
      const picker = page.getByLabel('Field', { exact: true });
      assert.deepEqual(await picker.locator('option[value="narrows"]').allTextContents(), ['The Narrows'], 'Field offers The Narrows');
      const detail = page.locator('#site-detail');
      const range = 'Compact test bay · fixed view';
      const flats = 'Open salt yard · scrolling view · directional speed pads';
      const assertField = async (id, description) => {
        assert.equal(await picker.inputValue(), id, 'Field selection');
        assert.equal(await detail.textContent(), description, 'Field description');
      };
      const deployField = async name => {
        await page.locator('#deploy').click();
        await tick();
        await playing('Deploy must start the round');
        assert.equal(await page.evaluate(() => window.debriefTest.siteName()), name, 'Deployed field');
      };

      await assertField('range', range);
      await picker.selectOption('flats');
      await deployField('Relay Flats');
      await page.reload();
      await assertField('flats', flats);

      // The query forces a new document instead of just changing the hash.
      await page.goto(`${gameUrl}?test=seeded#seed=1`);
      await assertField('range', range);
      await deployField('Test Range 07');
      await page.goto(gameUrl);
      await assertField('flats', flats);

      await picker.selectOption('narrows');
      const narrows = await detail.textContent();
      assert.match(narrows, /\b(?:ridges?|walls?|choke\s*points?|corridors?)\b/i, 'The Narrows description identifies its terrain');
      await deployField('The Narrows');
      await page.reload();
      await assertField('narrows', narrows);

      await picker.selectOption('range');
      await assertField('range', range);
      await page.reload();
      await assertField('narrows', narrows);
      await picker.selectOption('range');
      await deployField('Test Range 07');
      await page.reload();
      await assertField('range', range);
    }, '');

    await check('compact Help remains open and scrolls with the keyboard', async ({ page, press }) => {
      await page.setViewportSize({ width: 600, height: 440 });
      const help = page.locator('#help');
      const panel = help.locator(':scope > div');
      const staysOpen = async key => {
        assert.ok(await help.isVisible(), `${key} must leave Help open`);
      };

      await press('Shift+Slash');
      await staysOpen('?');
      assert.ok(await panel.evaluate(el => el.scrollHeight > el.clientHeight), 'Help overflows at 600×440');
      await panel.evaluate(el => {
        // Wait for each native scroll to settle before testing the next key.
        el.addEventListener('scrollend', () => { window.helpScrollEnd = el.scrollTop; });
      });
      for (const key of ['PageDown', 'ArrowDown']) {
        const before = await panel.evaluate(el => el.scrollTop);
        await press(key);
        await staysOpen(key);
        await page.waitForFunction(top => window.helpScrollEnd > top, before);
      }

      await press('Tab');
      await staysOpen('Tab');
      await press('End');
      await staysOpen('End');
      await page.waitForFunction(() => {
        const el = document.querySelector('#help > div');
        return el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
      });

      const muteKey = 'omarchy-game:excessive-measures:muted';
      const readMute = () => page.evaluate(key => localStorage.getItem(key), muteKey);
      const previousMute = await readMute();
      try {
        await press('m');
        assert.equal(await readMute(), JSON.stringify(!JSON.parse(previousMute ?? 'false')), 'M persists the toggled mute preference');
        await staysOpen('M');
        await press('m');
        assert.equal(await readMute(), previousMute ?? 'false', 'Pressing M again restores the mute preference');
        await staysOpen('M');
      } finally {
        await page.evaluate(({ key, previous }) => {
          if (previous === null) localStorage.removeItem(key);
          else localStorage.setItem(key, previous);
        }, { key: muteKey, previous: previousMute });
      }

      await press('Escape');
      assert.equal(await help.isVisible(), false, 'Escape closes Help');
      assert.ok(await page.locator('#title.show').isVisible(), 'Escape restores the title');
      assert.equal(await page.locator('#hud').isVisible(), false, 'Closing Help must not deploy');
    });
  } finally {
    try {
      await context?.close();
    } finally {
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(run, { recursive: true, force: true });
    }
  }
});
