const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

// Manual browser regression (requires Playwright and Chromium):
// NODE_PATH=/path/to/node_modules node tests/garage.test.cjs --head
// Use --worktree for the current index.html; set CHROMIUM_PATH if needed.
const source = process.argv[2];
const root = resolve(__dirname, '..');

test('Garage preview, input, and career finishes in Chromium', {
  skip: !['--head', '--worktree'].includes(source) && 'Run manually with --head or --worktree',
}, async t => {
  const run = mkdtempSync('/tmp/opencode/em-garage-');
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

    const html = source === '--head'
      ? execFileSync('git', ['show', 'HEAD:index.html'], { cwd: root, encoding: 'utf8' })
      : readFileSync(join(root, 'index.html'), 'utf8');
    const moduleEnd = /<\/script>(?=\s*<\/body>)/;
    assert.match(html, moduleEnd);
    const site = join(run, 'game');
    mkdirSync(site);
    const file = join(site, 'index.html');
    // Keep the production input, award, and storage paths intact. Call the
    // trial events directly rather than playing through unrelated encounters.
    writeFileSync(file, html.replace(moduleEnd, `
      renderer.setAnimationLoop(null);
      _clock.getDelta = () => STEP;
      window.garageTest = {
        frame,
        lose() { sim.p.hp = 0; frame(); },
        award(id) { trialAward(id, 1); return trialFlush(); },
        flushTrials() { return trialFlush(); },
        finish() { return trialLoadout.finish; },
        loadout() { return { ...trialLoadout }; },
        previewDifference() {
          const canvas = $('garage-preview');
          const pixels = loadout => {
            if (!rangeGarage?.screen) throw new Error('Garage preview did not initialize');
            // Use the same pose and enough preview time for a dash or burst to appear.
            rangeGarage.time = 0;
            for (let i = 0; i < 4; i++) drawGaragePreview(canvas, loadout, .075, garageSpin);
            return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          };
          const stock = pixels({ ...garagePreviewLoadout, [garageItem.slot]: null });
          const selected = pixels(garagePreviewLoadout);
          let changed = 0;
          for (let i = 0; i < stock.length; i += 4) {
            if (Math.abs(stock[i] - selected[i]) + Math.abs(stock[i + 1] - selected[i + 1])
              + Math.abs(stock[i + 2] - selected[i + 2]) > 12) changed++;
          }
          return changed;
        },
        chargerLockCue() {
          resetCombat('narrows');
          combat.spawn = combat.fire = combat.special = Infinity;
          Object.assign(sim.p, { x: 6.5, z: 11 });
          const charger = combatAddEnemy(combat.tuning, 'charger', 6.5, 8.4);
          const sample = () => {
            rangeDrawEnemies(false);
            const mesh = rangeArt.warnings[0];
            if (!mesh?.visible) throw new Error('Expected a drawn Charger warning');
            return mesh.material.uniforms.geometry.value.toArray();
          };
          stepCombat(STEP);
          if (charger.ridgeTell !== 'tracking') throw new Error('Expected a tracking windup');
          const tracking = sample();
          sim.p.x = 7.55;
          for (let i = 0; i < 60 && charger.ridgeTell === 'tracking'; i++) stepCombat(STEP);
          if (charger.ridgeTell !== 'locked') throw new Error('Expected a committed heading');
          return { tracking, locked: sample() };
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
      reducedMotion: 'reduce',
    });

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack ?? error.message));
    page.setDefaultTimeout(10_000);
    const gameUrl = pathToFileURL(file).href;
    const seededUrl = `${gameUrl}?test=seeded#seed=1`;
    const trigger = page.locator('#title #garage-open');
    const garage = page.locator('dialog#garage');
    const close = garage.locator('#garage-close');
    const preview = garage.locator('canvas#garage-preview');
    const finishFilter = garage.locator('[data-slot="finish"]');
    const bronze = garage.locator('[data-item="precision-1"]');
    const gold = garage.locator('[data-item="precision-3"]');
    const equip = garage.locator('#garage-equip');
    const tick = () => page.evaluate(() => window.garageTest.frame());
    const press = async key => { await page.keyboard.press(key); await tick(); };
    const finish = () => page.evaluate(() => window.garageTest.finish());
    const assertGarageOpen = async () => {
      assert.ok(await garage.evaluate(dialog => dialog.open), 'The Garage dialog must open');
      assert.ok(await preview.isVisible(), 'The Garage must show a preview canvas');
    };
    const openGarage = async () => {
      assert.ok(await page.locator('#title.show').isVisible(), 'The game must reach the title');
      assert.ok(await trigger.isVisible(), 'The title must offer a Garage button');
      await trigger.click();
      await tick();
      await assertGarageOpen();
    };
    const onTitle = async message => {
      assert.ok(await page.locator('#title.show').isVisible(), message);
      assert.ok(!(await page.locator('#hud').isVisible()), 'The Garage must not deploy a round');
    };
    const closeGarage = async () => {
      await close.click();
      await tick();
      assert.ok(!(await garage.isVisible()), 'The Close button must dismiss the Garage');
      await onTitle('Closing the Garage must return to the title');
    };
    const clickFinishFilter = async () => { await finishFilter.click(); await tick(); };
    const clickBronze = async () => { await bronze.click(); await tick(); };
    const assertPrecisionStatus = async (item, rank, label) => {
      await item.scrollIntoViewIfNeeded(); // The catalog can scroll; the status must fit once its row is in view.
      assert.equal(await item.getAttribute('aria-label'), `Polished titanium: ${rank}, ${label.toLowerCase()}, Test Range 07`);
      const status = item.locator('small');
      assert.equal((await status.innerText()).trim(), label);
      const icon = status.locator('svg[aria-hidden="true"]');
      assert.ok(await icon.isVisible(), `${rank} ${label} must show a decorative status icon`);
      const { geometry, fits } = await status.evaluate((small, label) => {
        const svg = small.querySelector('svg');
        const button = small.closest('button');
        const textNodes = document.createNodeIterator(small, NodeFilter.SHOW_TEXT);
        let text;
        while ((text = textNodes.nextNode()) && text.textContent.trim() !== label) {}
        const range = document.createRange();
        if (text) range.selectNodeContents(text);
        const withinButton = ({ left, right, top, bottom, width, height }) => width > 0 && height > 0
          && [left + 1, right - 1].every(x => [top + 1, bottom - 1].every(y =>
            button.contains(document.elementFromPoint(x, y))));
        const geometry = [...svg.querySelectorAll('path, rect, circle, ellipse, line, polyline, polygon')]
          .map(shape => [shape.localName, ...['d', 'points', 'x', 'y', 'width', 'height', 'rx', 'ry',
            'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2', 'transform'].map(attr => shape.getAttribute(attr))]);
        const bounds = svg.getBBox();
        const iconBox = svg.getBoundingClientRect(), textBox = range.getBoundingClientRect();
        const overlap = Math.min(iconBox.right, textBox.right) - Math.max(iconBox.left, textBox.left) > 1
          && Math.min(iconBox.bottom, textBox.bottom) - Math.max(iconBox.top, textBox.top) > 1;
        return {
          geometry: !svg.querySelector('text, foreignObject') && bounds.width > 0 && bounds.height > 0 && geometry,
          fits: !overlap && withinButton(iconBox) && withinButton(textBox),
        };
      }, label);
      assert.ok(geometry?.length, `${rank} ${label} must use a non-text shape`);
      assert.ok(fits, `${rank} ${label} icon and label must fit in the catalog button`);
      return geometry;
    };
    const selectGoldByKeyboard = async () => {
      await gold.focus();
      assert.ok(await gold.evaluate(item => item === document.activeElement), 'The locked Gold finish can be focused');
      await press('Enter');
      assert.equal(await gold.getAttribute('aria-pressed'), 'true', 'Enter must select the locked Gold preview');
      await assertGarageOpen();
    };
    const deploy = async () => {
      await page.locator('#deploy').click();
      await tick();
      assert.ok(await page.locator('#hud').isVisible(), 'Deploy must start a real round');
    };
    const award = async id => {
      const saved = await page.evaluate(trial => window.garageTest.award(trial), id);
      assert.notEqual(saved, false, `The ${id} trial flush must not fail`);
    };
    const awardPrecisionOnField = async () => {
      await deploy();
      await award('precision');
    };

    // Put a different document in history so an Escape leaked to the title
    // has somewhere to navigate, as when the game is opened from its launcher.
    await page.goto(`${gameUrl}?test=launcher`);
    await page.goto(gameUrl);
    await openGarage();
    await clickFinishFilter();
    const unequippedFinish = await finish();
    await clickBronze();
    assert.equal(await bronze.getAttribute('aria-pressed'), 'true', 'Clicking Bronze must select its locked preview');
    assert.ok(await equip.isDisabled(), 'An unearned Bronze finish is previewable but cannot be equipped');
    const lockedIcon = await assertPrecisionStatus(bronze, 'Bronze', 'Locked');
    await selectGoldByKeyboard();
    assert.notEqual(await bronze.getAttribute('aria-pressed'), 'true', 'Selecting Gold must deselect Bronze');
    assert.deepEqual(await assertPrecisionStatus(gold, 'Gold', 'Locked'), lockedIcon);
    assert.ok(!(await page.locator('#hud').isVisible()), 'Enter in the Garage must not deploy');
    assert.ok(await equip.isDisabled(), 'An unearned Gold finish cannot be equipped');
    assert.equal(await finish(), unequippedFinish, 'Previewing locked finishes must not change the loadout');
    await press('Escape');
    assert.ok(!(await garage.isVisible()), 'Escape must dismiss the Garage');
    assert.equal(page.url(), gameUrl, 'Escape must not navigate back from the title');
    await onTitle('Escape must return to the title');

    for (const viewport of [{ width: 390, height: 700 }, { width: 560, height: 360 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(viewport);
      await openGarage();
      await t.test(`fitting controls are unobstructed at ${viewport.width}×${viewport.height}`, async () => {
        const problems = await garage.evaluate(dialog => {
          const heading = dialog.querySelector('#garage-item-name').getBoundingClientRect();
          const filters = [...dialog.querySelectorAll('#garage-filters button')];
          const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
            && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
          const problems = [];
          for (const filter of filters) {
            if (overlaps(filter.getBoundingClientRect(), heading)) {
              problems.push(`${filter.textContent.trim()} filter overlaps the selected item heading`);
            }
          }
          // Unlike isVisible(), hit testing also detects overflow clipping.
          // Do not click or focus these buttons first: that can scroll them into view.
          for (const selector of ['#garage-equip', '#garage-stock']) {
            const button = dialog.querySelector(selector);
            if (!button) {
              problems.push(`${selector} is missing`);
              continue;
            }
            const { left, top, width, height } = button.getBoundingClientRect();
            const hit = document.elementFromPoint(left + width / 2, top + height / 2);
            if (!width || !height || !button.contains(hit)) {
              problems.push(`${selector} is clipped or covered when Garage opens`);
            }
          }
          return problems;
        });
        assert.deepEqual(problems, []);
      });
      const geometry = await garage.evaluate(dialog => {
        const { left, right, top, bottom } = dialog.getBoundingClientRect();
        return { left, right, top, bottom, clientWidth: dialog.clientWidth, scrollWidth: dialog.scrollWidth };
      });
      assert.ok(
        geometry.left >= -1 && geometry.right <= viewport.width + 1
          && geometry.top >= -1 && geometry.bottom <= viewport.height + 1,
        `The dialog must fit a ${viewport.width}×${viewport.height} viewport`,
      );
      assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1, 'The dialog must not require horizontal scrolling');
      await clickFinishFilter();
      await clickBronze();
      assert.ok(await equip.isDisabled(), 'The locked item stays previewable at this viewport');
      assert.deepEqual(await assertPrecisionStatus(bronze, 'Bronze', 'Locked'), lockedIcon);
      await closeGarage();
    }

    await page.goto(seededUrl);
    await awardPrecisionOnField();
    await page.goto(gameUrl); // Removing the query loads the normal game in a new document.
    await openGarage();
    await clickFinishFilter();
    await clickBronze();
    assert.ok(await equip.isDisabled(), 'A fixed-seed award must not unlock a career finish');
    assert.deepEqual(await assertPrecisionStatus(bronze, 'Bronze', 'Locked'), lockedIcon);
    await closeGarage();

    await awardPrecisionOnField();
    await page.reload();
    await openGarage();
    await clickFinishFilter();
    await clickBronze();
    assert.ok(await equip.isEnabled(), 'The earned Bronze finish must be equippable after reloading');
    const unlockedIcon = await assertPrecisionStatus(bronze, 'Bronze', 'Unlocked');
    assert.notDeepEqual(unlockedIcon, lockedIcon);
    await selectGoldByKeyboard();
    assert.ok(await equip.isDisabled(), 'Enter must switch the preview from earned Bronze to locked Gold');
    await clickBronze();
    assert.ok(await equip.isEnabled(), 'Clicking Bronze must switch the preview back to the earned finish');
    await page.setViewportSize({ width: 560, height: 360 });
    assert.deepEqual(await assertPrecisionStatus(bronze, 'Bronze', 'Unlocked'), unlockedIcon);
    await equip.click();
    await tick();
    assert.equal(await finish(), 'precision-1', 'Equipping must update the finish slot');
    const equippedIcon = await assertPrecisionStatus(bronze, 'Bronze', 'Equipped');
    assert.notDeepEqual(equippedIcon, lockedIcon);
    assert.notDeepEqual(equippedIcon, unlockedIcon);
    await page.setViewportSize({ width: 1280, height: 800 });
    await selectGoldByKeyboard();
    assert.deepEqual(await assertPrecisionStatus(bronze, 'Bronze', 'Equipped'), equippedIcon,
      'Equipped status must remain after selecting another preview');
    await clickBronze();
    await garage.locator('#garage-stock').click();
    await tick();
    assert.equal(await finish(), unequippedFinish, 'Restoring stock must clear the equipped finish');
    assert.deepEqual(await assertPrecisionStatus(bronze, 'Bronze', 'Unlocked'), unlockedIcon);
    await equip.click();
    await tick();
    assert.notEqual(await page.evaluate(() => window.garageTest.flushTrials()), false, 'Saving the finish must not fail');
    await page.reload();
    assert.equal(await finish(), 'precision-1', 'The equipped finish must persist across reloads');

    await page.goto(seededUrl);
    assert.equal(await finish(), unequippedFinish, 'A fixed-seed run must not load the career finish');
    await page.goto(gameUrl);
    assert.equal(await finish(), 'precision-1', 'A fixed-seed run must not overwrite the saved finish');

    await deploy();
    await page.evaluate(() => window.garageTest.lose());
    const debrief = page.locator('#over.show');
    assert.ok(await debrief.isVisible(), 'Hull loss must reach the debrief');
    await press('g');
    await assertGarageOpen();
    await clickFinishFilter();
    await selectGoldByKeyboard();
    assert.ok(!(await page.locator('#hud').isVisible()), 'Enter in the debrief Garage must not retry');
    await press('Escape');
    assert.ok(!(await garage.isVisible()), 'Escape must close the debrief Garage');
    assert.ok(await debrief.isVisible(), 'Escape must return to the debrief');
    assert.equal(page.url(), gameUrl, 'Escape must not navigate back from the debrief');
    const retry = page.locator('#retry');
    await retry.focus();
    assert.ok(await retry.evaluate(button => button === document.activeElement), 'Retry must be focusable again');
    await press('Enter');
    assert.ok(await page.locator('#hud').isVisible(), 'A fresh Enter on Retry must still deploy');

    await t.test('Stand Your Ground announces Bronze, appears in debrief, and survives reload', async () => {
      await page.reload();
      await page.locator('#site-picker').selectOption('range');
      await deploy();
      await award('stand');
      await tick();
      const notice = page.locator('#hud-trial-notice');
      assert.ok(await notice.isVisible(), 'The trial milestone must be visible while playing');
      assert.match(await notice.textContent(), /Stand Your Ground.*Bronze unlocked.*Stabilizer legs/i);

      await page.evaluate(() => window.garageTest.lose());
      assert.ok(await debrief.isVisible(), 'Hull loss after the milestone must show the debrief');
      const earned = debrief.locator('#over-trial-list li').filter({ hasText: 'Stand Your Ground' });
      assert.ok(await earned.isVisible(), 'The debrief must list the trial earned in this deployment');
      assert.match(await earned.textContent(), /Bronze unlocked/i);

      await page.reload();
      await openGarage();
      await garage.locator('[data-slot="armor"]').click();
      await garage.locator('[data-item="stand-1"]').click();
      await tick();
      assert.match(await garage.locator('#garage-item-name').textContent(), /Stabilizer legs/i);
      assert.ok(await equip.isEnabled(), 'The Bronze armor reward must remain unlocked after reload');
    });
    await t.test('a fully clipped Charger arrow still sends a distinct lock cue to the ring shader', async () => {
      await page.reload();
      await page.locator('#site-picker').selectOption('narrows');
      await deploy();
      const { tracking, locked } = await page.evaluate(() => window.garageTest.chargerLockCue());
      // The clip fraction is relative to the 1.8u warning reach; the arrow starts at 1.17u.
      assert.ok(locked[1] === 1 && locked[0] > 0 && locked[0] * 1.8 < 1.17,
        'The fixture clips the arrow before its visible start');
      assert.notDeepEqual(locked.slice(2), tracking.slice(2), 'Lock differs from the tracking ring');
      assert.notDeepEqual(locked.slice(2), [0, 0], 'Lock has a ring phase signal independent of the arrow clip');
    });

    await t.test('compact Field Trials switches between trial boards and the empty Foundry board', async () => {
      await page.setViewportSize({ width: 390, height: 700 });
      await page.reload();
      await page.getByLabel('Field', { exact: true }).selectOption('ice');
      await openGarage();
      const trialsTab = garage.getByRole('tab', { name: 'Field Trials' });
      await trialsTab.click();

      const panel = garage.getByRole('tabpanel', { name: 'Field Trials' });
      assert.ok(await panel.isVisible(), 'The Field Trials panel must remain visible');
      const cue = panel.getByText('Scroll for all five trials', { exact: true });
      const board = panel.getByRole('region', { name: 'Trial requirements' });
      const trials = board.getByRole('article');
      const ice = panel.getByRole('button', { name: 'The Ice Shelf', exact: true });
      assert.equal(await ice.getAttribute('aria-pressed'), 'true', 'Garage opens to the selected field');
      assert.deepEqual(await trials.getByRole('heading').allTextContents(), [
        'Mind the Gap', 'Borrowed Time', 'Skipping Stones', 'Drift Budget', 'Weight Limit',
      ]);
      assert.ok(await cue.isVisible(), 'The Ice Shelf must show the compact scroll cue');
      assert.match(await board.textContent(), /0 \/ 5 Golds/);

      const narrows = panel.getByRole('button', { name: 'The Narrows', exact: true });
      await narrows.click();
      assert.equal(await narrows.getAttribute('aria-pressed'), 'true', 'The field can still be changed in Garage');
      assert.ok(await cue.isVisible(), 'The compact scroll cue remains visible on The Narrows');
      assert.equal(await trials.count(), 5, 'The Narrows still shows all five trials');
      assert.equal(await board.getByRole('heading', { name: 'Canyon Surveyor' }).count(), 1);

      const freight = panel.getByRole('button', { name: 'The Freight Terminal', exact: true });
      await freight.click();
      assert.equal(await freight.getAttribute('aria-pressed'), 'true', 'The Garage can select Freight');
      assert.deepEqual(await trials.getByRole('heading').allTextContents(), [
        'Bulk Freight', 'Cutting It Fine', 'Railway Insurance', 'Back in Business', 'End of the Line',
      ]);
      assert.ok(await cue.isVisible(), 'Freight shows the compact scroll cue');
      await trials.last().getByRole('heading').scrollIntoViewIfNeeded();
      assert.ok(await board.evaluate(region => region.scrollTop > 0), 'The last Freight trial is reachable by scrolling');

      const before = await page.evaluate(() => window.garageTest.loadout());
      const previewMastery = async (id, name) => {
        const mastery = board.getByRole('heading', { name: `${name} · Mastery finish`, exact: true });
        assert.ok(await mastery.isVisible(), `${name} has a mastery card`);
        assert.match(await board.textContent(), /0 \/ 5 Golds/);
        await board.getByRole('button', { name: 'Preview finish' }).click();
        await tick();
        await assertGarageOpen();
        assert.equal(await garage.getByRole('tab', { name: 'Fitting Bay' }).getAttribute('aria-selected'), 'true');
        assert.equal(await garage.locator(`[data-item="${id}"]`).getAttribute('aria-pressed'), 'true');
        assert.equal(await garage.locator('#garage-item-name').textContent(), name);
        assert.ok(await equip.isDisabled(), `The mastery preview must not unlock ${name}`);
      };
      await previewMastery('freight-master', 'Night Shift');

      await trialsTab.click();
      const scrapyard = panel.getByRole('button', { name: 'The Scrapyard', exact: true });
      await scrapyard.click();
      assert.equal(await scrapyard.getAttribute('aria-pressed'), 'true', 'The Garage can select The Scrapyard');
      assert.equal(await trials.count(), 5);
      assert.deepEqual(new Set(await trials.getByRole('heading').allTextContents()), new Set([
        'Cascade Failure', 'Occupational Hazard', 'Warranty Void', 'Hostile Takeover', 'Everything Must Go',
      ]));
      assert.ok(await cue.isVisible(), 'Scrapyard shows the compact scroll cue');
      await trials.last().getByRole('heading').scrollIntoViewIfNeeded();
      assert.ok(await board.evaluate(region => region.scrollTop > 0), 'The last Scrapyard trial is reachable by scrolling');
      await previewMastery('scrapyard-master', 'Junkyard King');

      await trialsTab.click();
      const foundry = panel.getByRole('button', { name: 'The Foundry', exact: true });
      await foundry.click();
      assert.equal(await foundry.getAttribute('aria-pressed'), 'true', 'The Garage can browse The Foundry');
      assert.match(await board.textContent(), /no field trials or mastery finish/i);
      assert.equal(await trials.count(), 0, 'The Foundry does not inherit another field’s trial cards');
      assert.equal(await board.getByRole('button', { name: 'Preview finish' }).count(), 0);
      assert.equal(await cue.isVisible(), false, 'The empty board does not show the scroll cue');

      await ice.click();
      assert.equal(await trials.count(), 5, 'Leaving The Foundry restores the Ice Shelf trial cards');
      assert.ok(await cue.isVisible(), 'The compact scroll cue returns with the Ice Shelf trials');
      await previewMastery('ice-master', 'Aurora');
      assert.deepEqual(await page.evaluate(() => window.garageTest.loadout()), before,
        'Browsing mastery finishes must not change the installed career loadout');
      await closeGarage();
      assert.equal(await page.getByLabel('Field', { exact: true }).inputValue(), 'ice',
        'Browsing other records in the Garage must not change the deployment Field');
    });

    await t.test('matching Hazard Stripes ranks have distinct accessible names by field', async () => {
      await page.reload();
      await openGarage();
      for (const [field, id] of [['Relay Flats', 'drums-3'], ['The Scrapyard', 'occupational-3']]) {
        const name = new RegExp(`^(?=.*Hazard Stripes)(?=.*\\bGold\\b)(?=.*${field})`, 'i');
        assert.equal(await garage.getByRole('button', { name }).getAttribute('data-item'), id);
      }
      await closeGarage();
    });

    for (const [field, viewport, rewards] of [
      ['Ice Shelf', { width: 1280, height: 800 }, [
        ['gap-3', 'Survey pennants'],
        ['borrowed-3', 'Fracture plating'],
        ['skipping-3', 'Polar wake'],
        ['drift-3', 'Ice crystal burst'],
        ['weight-3', 'Pressure ridges'],
        ['ice-master', 'Aurora'],
      ]],
      ['Freight Terminal', { width: 390, height: 700 }, [
        ['bulk-3', 'Coupler sparks'],
        ['fine-3', 'Signal flare'],
        ['insurance-3', 'Rail wheels'],
        ['business-3', 'Boxcar ribs'],
        ['terminal-3', 'Locomotive black'],
        ['freight-master', 'Night Shift'],
      ]],
      ['Scrapyard', { width: 390, height: 700 }, [
        ['cascade-3', 'Sympathetic Detonation'],
        ['occupational-3', 'Hazard Stripes'],
        ['warranty-3', 'Salvaged Plating'],
        ['takeover-3', 'Afterburner'],
        ['everything-3', 'Hydraulic Claws'],
        ['scrapyard-master', 'Junkyard King'],
      ]],
    ]) {
      await t.test(`all six locked ${field} cosmetics visibly change the Fitting Bay preview at ${viewport.width}×${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await page.reload();
        await openGarage();
        assert.equal(await garage.locator('#garage-item-count').textContent(), '96 rewards');
        const before = await page.evaluate(() => window.garageTest.loadout());
        for (const [id, name] of rewards) {
          await garage.locator(`[data-item="${id}"]`).click();
          await tick();
          assert.equal(await garage.locator('#garage-item-name').textContent(), name);
          assert.ok(await equip.isDisabled(), `${name} remains locked`);
          const changed = await page.evaluate(() => window.garageTest.previewDifference());
          assert.ok(changed >= 12, `${name} must render differently from stock (${changed} changed pixels)`);
        }
        assert.deepEqual(await page.evaluate(() => window.garageTest.loadout()), before,
          'Visual previews must not change the installed career loadout');
        await closeGarage();
      });
    }
    assert.deepEqual(errors, []);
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
