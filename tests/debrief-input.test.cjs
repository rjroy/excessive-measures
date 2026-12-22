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
      let scrapyardWarningSample;
      const scrapyardLayoutSample = () => sim.scrapyard.piles.map(({ kind, hp, bounds }) => [kind, hp, ...bounds]);
      function scrapyardWarningPixels(x, z) {
        // Keep the camera and sampling area fixed, even if the selected pile is offscreen.
        const size = 128;
        const view = new THREE.OrthographicCamera(-14, 14, 14, -14, .1, 100);
        view.position.set(x, 28, z);
        view.up.set(0, 0, -1);
        view.lookAt(x, 0, z);
        const target = new THREE.WebGLRenderTarget(size, size);
        const previous = renderer.getRenderTarget();
        try {
          drawWorld(0);
          renderer.setRenderTarget(target);
          renderer.render(scene, view);
          const pixels = new Uint8Array(size * size * 4);
          renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
          return pixels;
        } finally {
          renderer.setRenderTarget(previous);
          target.dispose();
        }
      }
      const pixelChange = (a, b, i) =>
        Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      window.debriefTest = {
        frame,
        lose() { sim.p.hp = 0; frame(); },
        award(id) { trialAward(id); return trialFlush(); },
        siteName() { return sim.site.name; },
        sceneStatus() {
          return {
            scrolling: rangeArt.scrolling,
            rangeVisible: rangeArt.range.visible,
            drawCalls: renderer.info.render.calls,
            scrapyardWalls: sim.scrapyard?.walls.length ?? 0,
          };
        },
        damageScrapyardPile() {
          const { piles, hazards, walls } = sim.scrapyard;
          const center = ({ bounds: [left, top, right, bottom] }) => ({ x: (left + right) / 2, z: (top + bottom) / 2 });
          const distance = ({ x, z }) => Math.hypot(x - sim.p.x, z - sim.p.z);
          const [pile] = piles.filter(({ kind, hp }) => kind === 'munitions' && hp > 0)
            .sort((a, b) => distance(center(a)) - distance(center(b)));
          if (!pile) throw new Error('Expected a live munitions pile to damage');
          const { x, z } = center(pile);
          const fresh = { layout: scrapyardLayoutSample(), walls: walls.length, hazards: hazards.length };
          const cleanPixels = scrapyardWarningPixels(x, z);
          scrapyardDamage(pile.bounds, pile.hp);
          const warned = scrapyardWarningPixels(x, z);
          // Omit only the live hazard records in the comparison render. The collapsed
          // pile, sparks, camera, and simulation time are the same in both samples.
          const records = hazards.splice(0);
          let unmarked;
          try {
            unmarked = scrapyardWarningPixels(x, z);
          } finally {
            hazards.push(...records);
          }
          const warningPixels = [];
          for (let i = 0; i < warned.length; i += 4) {
            if (pixelChange(warned, unmarked, i) > 24) warningPixels.push(i);
          }
          scrapyardWarningSample = { x, z, cleanPixels, warningPixels };
          return {
            fresh,
            collapsed: pile.hp === 0 && !walls.includes(pile.bounds),
            pending: records.some(({ delay, r }) => delay > 0 && r > 0),
            warningPixels: warningPixels.length,
          };
        },
        scrapyardAfterRetry() {
          const { x, z, cleanPixels, warningPixels } = scrapyardWarningSample;
          const restored = scrapyardWarningPixels(x, z);
          return {
            layout: scrapyardLayoutSample(),
            walls: sim.scrapyard.walls.length,
            hazards: sim.scrapyard.hazards.length,
            residualPixels: warningPixels.filter(i => pixelChange(cleanPixels, restored, i) > 24).length,
          };
        },
        freightDirectWarnings() {
          const { freight, site } = sim;
          const line = freight.lines[0];
          const bank = line.z + line.halfWidth;
          const near = bank + 1.45, far = line.z - line.halfWidth - .85;
          sim.enemies.length = sim.strikes.length = 0;
          const charger = combatAddEnemy(combat.tuning, 'charger', 0, near);
          Object.assign(charger, { angle: Math.PI, warning: true, phase: 'tell', timer: .3 });
          const damaged = combatAddEnemy(combat.tuning, 'normal', 0, far);
          damaged.hp = damaged.maxHP / 2;
          if (!combatBossAux(damaged, 'repair', { x: 0, z: near })) {
            throw new Error('Expected a repair unit on the near bank');
          }
          const heading = -Math.PI / 2;
          combatHostileTell('survey-sweep', -2, near, .64, 1, null, {
            shape: 'sweep', angle: heading, length: 11, arms: 1, turn: .5, travel: 1,
          });
          combatHostileTell('nave-beam', 2, near - 6, .6, 1, null, {
            shape: 'strip', angle: heading, length: 6, losX: 2, losZ: near,
          });
          // Legacy attacks use the strip center as their damage origin and have no shape.
          // Keep the opposite-bank target within the shorter Collector lane.
          const legacyNear = bank + .2, legacyFar = line.z - line.halfWidth - .2;
          const legacy = [
            { mode: 14, strike: combatHostileTell('shear', -1, legacyNear, 1.6, 1, null, {
              angle: heading, length: 6.1,
            }) },
            { mode: 16, strike: combatHostileTell('collector', 1, legacyNear, 3.35, 1, null, {
              angle: heading, length: 4, pullAt: sim.time + .64,
            }) },
          ];
          const damageAtImpact = strike => {
            const { x, z, hp, inv } = sim.p;
            const time = sim.time;
            try {
              Object.assign(sim.p, { x: strike.x, z: legacyFar, inv: 0 });
              sim.time = strike.at;
              combatStepHostile({ ...strike }, STEP);
              return hp - sim.p.hp;
            } finally {
              Object.assign(sim.p, { x, z, hp, inv });
              sim.time = time;
            }
          };

          // Sample the same committed warnings at three points in the live train's pass.
          // While drawing, only the rail clock changes. Resolve copies separately for damage.
          const front = line.first + site.halfX / line.speed;
          const tail = front + line.length / line.speed;
          const margin = 3 / line.speed;
          const tipZ = (mesh, edge) => mesh.position.z -
            Math.abs(Math.sin(mesh.rotation.z)) * mesh.scale.x * edge / 2;
          const modeOf = mesh => mesh.material.uniforms.mode.value;
          const sample = time => {
            freight.time = time;
            drawWorld(0);
            renderer.render(scene, camera);
            const tells = rangeArt.hostileTells.filter(mesh => mesh.visible);
            const end = (x, legacyMode) => {
              const matching = tells.filter(mesh =>
                (modeOf(mesh) === 22 || modeOf(mesh) === legacyMode) && Math.abs(mesh.position.x - x) < .01);
              return matching.length
                ? Math.min(...matching.map(mesh => tipZ(mesh, modeOf(mesh) === 22 ? RANGE_TELL_EDGE : 1)))
                : null;
            };
            const repair = rangeArt.hostileGuides.filter(mesh => mesh.visible && mesh.material.uniforms.mode.value === 24);
            const arrow = rangeArt.warnings[0];
            if (!arrow?.visible) throw new Error('Expected a Charger warning');
            const { x: clip, y: clipped } = arrow.material.uniforms.geometry.value;
            return {
              clear: [-2, 0, 2].map(x => combatHasShot(x, near, x, far)),
              sweep: end(-2), strip: end(2),
              repair: repair.length ? Math.min(...repair.map(mesh => tipZ(mesh, RANGE_TELL_EDGE))) : null,
              arrow: arrow.scale.y * (clipped > .5 ? clip : 1) / 2,
              legacy: Object.fromEntries(legacy.map(({ mode, strike }) => [
                strike.kind, { tip: end(strike.x, mode), damage: damageAtImpact(strike) },
              ])),
            };
          };
          const legacyTips = Object.fromEntries(legacy.map(({ strike }) => [strike.kind, strike.z - strike.length]));
          return {
            bank, near, far, legacyNear, legacyTips,
            before: sample(front - margin), blocked: sample((front + tail) / 2), after: sample(tail + margin),
          };
        },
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

    await check('a passing Freight train clips direct attack warnings until the tail clears', async ({ page, tick, playing }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('freight');
      await page.locator('#deploy').click();
      await tick();
      await playing('The warning probe needs an active Freight deployment');

      const { bank, near, far, legacyNear, legacyTips, before, blocked, after } =
        await page.evaluate(() => window.debriefTest.freightDirectWarnings());
      assert.deepEqual(before.clear, [true, true, true], 'The three sightlines start open');
      assert.deepEqual(blocked.clear, [false, false, false], 'The live train blocks all three sightlines');
      assert.deepEqual(after.clear, before.clear, 'The tail clears all three sightlines');
      const tolerance = .05;
      for (const [kind, fullTip] of [['sweep', near - 11], ['strip', near - 12]]) {
        assert.ok(before[kind] !== null && Math.abs(before[kind] - fullTip) <= tolerance, `${kind} starts at full reach`);
        assert.ok(blocked[kind] !== null && blocked[kind] >= bank - tolerance && blocked[kind] < near,
          `${kind} must stop at the train while preserving its near-bank warning`);
        assert.equal(after[kind], before[kind], `${kind} recovers its full reach after the tail`);
      }
      assert.ok(before.repair !== null && Math.abs(before.repair - far) <= tolerance, 'The repair guide reaches its target');
      assert.ok(blocked.repair === null || blocked.repair >= bank - tolerance, 'The repair guide must not cross the train');
      assert.equal(after.repair, before.repair, 'The repair guide reconnects after the tail');
      assert.ok(before.arrow > near - bank + tolerance, 'The full Charger arrow reaches into the rail lane');
      assert.ok(blocked.arrow <= near - bank + tolerance, 'The Charger arrow must not extend into the train');
      assert.equal(after.arrow, before.arrow, 'The Charger arrow recovers after the tail');

      for (const [kind, fullTip] of Object.entries(legacyTips)) {
        const open = before.legacy[kind], occupied = blocked.legacy[kind], reopened = after.legacy[kind];
        assert.deepEqual([open.damage, occupied.damage, reopened.damage], [1, 0, 1],
          `${kind} only damages the opposite bank when the sightline is open`);
        assert.ok(open.tip !== null && Math.abs(open.tip - fullTip) <= tolerance, `${kind} starts at full reach`);
        assert.ok(occupied.tip !== null && occupied.tip >= bank - tolerance && occupied.tip <= legacyNear,
          `${kind} must stop at the train while preserving its near-bank warning (tip ${occupied.tip}, bank ${bank})`);
        assert.equal(reopened.tip, open.tip, `${kind} recovers its full reach after the tail`);
      }
    });

    await check('The Ice Shelf renders, pauses, retries, and persists as the fourth Field', async ({
      page, press, tick, playing, lose, retry,
    }) => {
      const sceneErrors = [];
      page.on('console', message => {
        if (message.type() === 'error') sceneErrors.push(message.text());
      });
      const picker = page.getByLabel('Field', { exact: true });
      const assertIceScene = async () => {
        await playing('The Ice Shelf must be in play');
        assert.equal(await page.evaluate(() => window.debriefTest.siteName()), 'The Ice Shelf');
        const { scrolling, drawCalls } = await page.evaluate(() => window.debriefTest.sceneStatus());
        assert.equal(scrolling, true, 'The Ice Shelf uses the scrolling view');
        assert.ok(drawCalls > 0, 'The renderer submits draw calls on The Ice Shelf');
      };
      const deployIce = async () => {
        await page.locator('#deploy').click();
        await tick();
        await assertIceScene();
      };

      await picker.selectOption('narrows');
      await picker.focus();
      await press('ArrowDown');
      assert.equal(await picker.inputValue(), 'ice', 'ArrowDown selects The Ice Shelf from The Narrows');
      assert.ok(await page.locator('#title.show').isVisible(), 'Selecting a Field does not deploy');
      await deployIce();
      assert.equal(await page.evaluate(() => localStorage.getItem('omarchy-game:excessive-measures:field')),
        JSON.stringify('ice'), 'Normal deployment stores the Ice Shelf ID');

      await press('p');
      assert.ok(await page.locator('#paused.show').isVisible(), 'P pauses the field');
      assert.equal(await page.locator('#paused-site').textContent(), 'The Ice Shelf');
      assert.doesNotMatch(await page.locator('#paused-trial-status').textContent(), /no field trials/i);
      await press('p');
      assert.equal(await page.locator('#paused.show').isVisible(), false, 'P resumes the field');
      // The first fixed step after resuming drains the queued pause input without running combat.
      await tick();
      assert.notEqual(await page.evaluate(() => window.debriefTest.award('skipping')), false);
      await lose();
      assert.equal(await page.locator('#over-site').textContent(), 'The Ice Shelf');
      const status = page.locator('#over-trial-status');
      const rows = page.locator('#over-trial-list li');
      assert.match(await status.textContent(), /0 \/ 5 Golds at this field/);
      assert.equal(await rows.count(), 1, 'Only the trial credited in this deployment gets a row');
      const row = await rows.first().textContent();
      assert.match(row, /Skipping Stones.*Bronze unlocked/);
      assert.match(row, /\+1 this deployment/);
      await retry.click();
      await tick();
      await assertIceScene();
      await lose();
      assert.match(await status.textContent(), /No new trial progress.*0 \/ 5 Golds at this field/);
      assert.equal(await rows.count(), 0, 'Retry does not inherit the previous deployment’s debrief row');

      await page.reload();
      assert.equal(await picker.inputValue(), 'ice', 'Reload restores The Ice Shelf');
      await deployIce();
      assert.deepEqual(sceneErrors, [], 'The Ice Shelf should not log browser errors');
    }, '');

    await check('The Freight Terminal renders, pauses, retries, and persists as the fifth Field', async ({
      page, press, tick, playing, lose, retry,
    }) => {
      const sceneErrors = [];
      page.on('console', message => {
        if (message.type() === 'error') sceneErrors.push(message.text());
      });
      const picker = page.getByLabel('Field', { exact: true });
      const savedField = () => page.evaluate(() => localStorage.getItem('omarchy-game:excessive-measures:field'));
      const assertScene = async (name, expectedScrolling) => {
        await playing(`${name} must be in play`);
        assert.equal(await page.evaluate(() => window.debriefTest.siteName()), name);
        const { scrolling, rangeVisible, drawCalls } = await page.evaluate(() => window.debriefTest.sceneStatus());
        assert.equal(scrolling, expectedScrolling, `${name} must use the correct camera mode`);
        assert.equal(rangeVisible, !expectedScrolling, `${name} must not show the wrong arena floor`);
        assert.ok(drawCalls > 0, `${name} must submit draw calls`);
      };
      const deployField = async (name, scrolling) => {
        await page.locator('#deploy').click();
        await tick();
        await assertScene(name, scrolling);
      };

      const freight = 'The Freight Terminal';
      const beforeSelection = await savedField();
      await picker.selectOption('ice');
      await picker.focus();
      await press('ArrowDown');
      assert.equal(await picker.inputValue(), 'freight', 'ArrowDown selects Freight from The Ice Shelf');
      assert.ok(await page.locator('#title.show').isVisible(), 'Selecting Freight must not deploy');
      assert.match(await page.locator('#site-detail').textContent(), /\b(?:trains?|tracks?|rail(?:way)?)\b/i);
      assert.equal(await savedField(), beforeSelection, 'Selection alone must not save the Field');

      await deployField(freight, true);
      assert.equal(await savedField(), JSON.stringify('freight'), 'Deploying Freight saves its ID');
      await press('p');
      assert.ok(await page.locator('#paused.show').isVisible(), 'P must pause Freight');
      assert.equal(await page.locator('#paused-site').textContent(), freight);
      assert.match(await page.locator('#paused-trial-status').textContent(), /0 \/ 5 Golds/);
      assert.equal(await page.locator('#paused-trial-map').isVisible(), false);
      assert.equal(await page.locator('#paused-trial-zones li').count(), 0);
      await press('p');
      assert.equal(await page.locator('#paused.show').isVisible(), false, 'P must resume Freight');
      await tick(); // Drain the queued pause input before recording trial credit.
      assert.notEqual(await page.evaluate(() => window.debriefTest.award('bulk')), false);

      await lose();
      assert.equal(await page.locator('#over-site').textContent(), freight);
      const status = page.locator('#over-trial-status');
      const rows = page.locator('#over-trial-list li');
      assert.match(await status.textContent(), /0 \/ 5 Golds at this field/);
      assert.equal(await rows.count(), 1, 'Only Bulk Freight earned credit');
      assert.match(await rows.first().textContent(), /Bulk Freight.*Bronze unlocked.*\+1 this deployment/);
      await retry.click();
      await tick();
      await assertScene(freight, true);
      await lose();
      assert.match(await status.textContent(), /No new trial progress.*0 \/ 5 Golds at this field/);
      assert.equal(await rows.count(), 0, 'Retry cannot inherit the previous deployment’s Freight row');

      await page.reload();
      assert.equal(await picker.inputValue(), 'freight', 'Reload restores Freight');
      await deployField(freight, true);
      await lose();
      await page.locator('#return-lab').click();
      await tick();
      await picker.selectOption('range');
      await deployField('Test Range 07', false);
      assert.deepEqual(sceneErrors, [], 'Switching to and from Freight must not log browser errors');
    }, '');

    await check('The Scrapyard renders, pauses, retries, and persists as the sixth Field', async ({
      page, press, tick, playing, lose, retry,
    }) => {
      const sceneErrors = [];
      page.on('console', message => {
        if (message.type() === 'error') sceneErrors.push(message.text());
      });
      const picker = page.getByLabel('Field', { exact: true });
      const savedField = () => page.evaluate(() => localStorage.getItem('omarchy-game:excessive-measures:field'));
      const name = 'The Scrapyard';
      const assertScrapyard = async () => {
        await playing(`${name} must be in play`);
        assert.equal(await page.evaluate(() => window.debriefTest.siteName()), name);
        const { scrolling, rangeVisible, drawCalls, scrapyardWalls } =
          await page.evaluate(() => window.debriefTest.sceneStatus());
        assert.equal(scrolling, true, 'The Scrapyard must use the scrolling camera');
        assert.equal(rangeVisible, false, 'The fixed Test Range floor must be hidden');
        assert.ok(drawCalls > 0, 'The Scrapyard must submit draw calls');
        assert.ok(scrapyardWalls > 0, 'The deployment must start with live cover');
      };
      const deployScrapyard = async () => {
        await page.locator('#deploy').click();
        await tick();
        await assertScrapyard();
      };

      assert.deepEqual(await picker.locator('option').evaluateAll(options =>
        options.map(option => [option.value, option.textContent.trim()])), [
        ['range', 'Test Range 07'],
        ['flats', 'Relay Flats'],
        ['narrows', 'The Narrows'],
        ['ice', 'The Ice Shelf'],
        ['freight', 'The Freight Terminal'],
        ['scrapyard', name],
      ], 'The Scrapyard follows the five existing Fields');

      const beforeSelection = await savedField();
      await picker.selectOption('freight');
      await picker.focus();
      await press('ArrowDown');
      assert.equal(await picker.inputValue(), 'scrapyard', 'ArrowDown selects The Scrapyard from Freight');
      assert.ok(await page.locator('#title.show').isVisible(), 'Selecting The Scrapyard must not deploy');
      assert.equal(await savedField(), beforeSelection, 'Selection alone must not save the Field');
      await deployScrapyard();
      assert.equal(await savedField(), JSON.stringify('scrapyard'), 'Deploying The Scrapyard saves its ID');

      await press('p');
      assert.ok(await page.locator('#paused.show').isVisible(), 'P must pause The Scrapyard');
      assert.equal(await page.locator('#paused-site').textContent(), name);
      assert.match(await page.locator('#paused-trial-status').textContent(), /0 \/ 5 Golds/);
      await press('p');
      assert.equal(await page.locator('#paused.show').isVisible(), false, 'P must resume The Scrapyard');
      await tick(); // Drain the queued pause input before injecting the loss.
      await lose();
      assert.equal(await page.locator('#over-site').textContent(), name);
      assert.match(await page.locator('#over-trial-status').textContent(), /No new trial progress.*0 \/ 5 Golds at this field/);
      assert.equal(await page.locator('#over-trial-list li').count(), 0);
      await retry.click();
      await tick();
      await assertScrapyard();

      await page.reload();
      assert.equal(await picker.inputValue(), 'scrapyard', 'Reload must restore The Scrapyard');
      await deployScrapyard();
      assert.deepEqual(sceneErrors, [], 'The Scrapyard must not log browser errors');
    }, '');

    await check('Scrapyard warns about volatile scrap and clears blast marks on retry', async ({
      page, press, tick, playing, lose, retry,
    }) => {
      const blastCue = /\b(?:volatile|explos\w*|detonat\w*|chain reactions?|blast (?:risks?|zones?|rings?|warnings?))\b/i;
      await page.getByLabel('Field', { exact: true }).selectOption('scrapyard');
      assert.match(await page.locator('#site-detail').textContent(), blastCue, 'The picker warns about volatile scrap');

      await press('Shift+Slash');
      const help = page.locator('#help');
      assert.ok(await help.isVisible(), 'The field Help opens from the lab');
      const scrapyardHelp = await help.locator('p').filter({ hasText: /^\s*The Scrapyard:/i }).textContent();
      assert.match(scrapyardHelp, blastCue, 'Help explains the blast hazard');
      assert.match(scrapyardHelp, /\b(?:warn\w*|rings?|marked|move|clear|avoid|stay back)\b/i,
        'Help gives a warning cue or tells the player how to avoid the blast');
      await press('Escape');

      await page.locator('#deploy').click();
      await tick();
      await playing('The blast probe needs an active deployment');
      const { fresh, collapsed, pending, warningPixels } = await page.evaluate(() => window.debriefTest.damageScrapyardPile());
      assert.ok(fresh.layout.length > 36, 'The yard has the expanded pile layout');
      assert.deepEqual([...new Set(fresh.layout.map(([kind]) => kind))].sort(), ['battery', 'fuel', 'gas', 'metal', 'munitions']);
      assert.equal(fresh.hazards, 0, 'The first deployment starts without blast warnings');
      assert.ok(collapsed, 'Real pile damage removes the munitions cover');
      assert.ok(pending, 'Breaking the pile schedules a blast with warning time');
      assert.ok(warningPixels > 12, 'The live hazard must add a visible warning to the rendered field');

      await lose();
      const cleanupRow = page.locator('#over-trial-list li').filter({ hasText: 'Everything Must Go' });
      assert.equal(await cleanupRow.count(), 1, 'The debrief has one cleanup record for the deployment');
      assert.match(await cleanupRow.textContent(), new RegExp(`${Math.floor(100 / fresh.layout.length)}%`),
        'The real debrief reports the share of the yard destroyed before losing');
      await retry.click();
      await tick();
      await playing('Retry must start a fresh Scrapyard deployment');
      const { residualPixels, ...restored } = await page.evaluate(() => window.debriefTest.scrapyardAfterRetry());
      assert.deepEqual(restored, fresh, 'Retry restores intact cover and clears the hazard state');
      assert.ok(residualPixels < warningPixels / 4, 'Retry must clear the rendered blast mark');
    });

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
