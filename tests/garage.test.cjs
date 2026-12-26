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
        screen() { return state; },
        lose() { sim.p.hp = 0; frame(); },
        award(id) { trialAward(id, 1); return trialFlush(); },
        flushTrials() { return trialFlush(); },
        finish() { return trialLoadout.finish; },
        loadout() { return { ...trialLoadout }; },
        deployedSite() { return Object.keys(combatSites).find(site => combatSites[site] === sim.site); },
        previewLoadout() { return { ...garagePreviewLoadout }; },
        previewAngle() { return garageSpin; },
        previewPose() {
          if (!rangeGarage?.screen) throw new Error('Garage preview did not initialize');
          const { carousel, rig } = rangeGarage;
          return { yaw: carousel.rotation.y, pitch: rig.core.rotation.x, height: rig.core.position.y };
        },
        seedCareer(record) { localStorage.setItem(trialSaveKey, JSON.stringify(record)); },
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
      const trialTitles = trials.getByRole('heading', { level: 4 });
      const ice = panel.getByRole('button', { name: 'The Ice Shelf', exact: true });
      assert.equal(await ice.getAttribute('aria-pressed'), 'true', 'Garage opens to the selected field');
      assert.deepEqual(await trialTitles.allTextContents(), [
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
      assert.deepEqual(await trialTitles.allTextContents(), [
        'Bulk Freight', 'Cutting It Fine', 'Railway Insurance', 'Back in Business', 'End of the Line',
      ]);
      assert.ok(await cue.isVisible(), 'Freight shows the compact scroll cue');
      await trialTitles.last().scrollIntoViewIfNeeded();
      assert.ok(await board.evaluate(region => region.scrollTop > 0), 'The last Freight trial is reachable by scrolling');

      const before = await page.evaluate(() => window.garageTest.loadout());
      const previewMastery = async (id, name) => {
        const mastery = board.getByRole('heading', { name: `${name} · Mastery finish`, exact: true });
        assert.ok(await mastery.isVisible(), `${name} has a mastery card`);
        assert.match(await board.textContent(), /0 \/ 5 Golds/);
        await mastery.locator('xpath=ancestor::section[1]').getByRole('button', { name: /^Preview\b/i }).click();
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
      assert.deepEqual(new Set(await trialTitles.allTextContents()), new Set([
        'Cascade Failure', 'Occupational Hazard', 'Warranty Void', 'Hostile Takeover', 'Everything Must Go',
      ]));
      assert.ok(await cue.isVisible(), 'Scrapyard shows the compact scroll cue');
      await trialTitles.last().scrollIntoViewIfNeeded();
      assert.ok(await board.evaluate(region => region.scrollTop > 0), 'The last Scrapyard trial is reachable by scrolling');
      await previewMastery('scrapyard-master', 'Junkyard King');

      await trialsTab.click();
      const foundry = panel.getByRole('group', { name: 'Choose a field' })
        .getByRole('button', { name: /The Foundry/i });
      await foundry.click();
      assert.equal(await foundry.getAttribute('aria-pressed'), 'true', 'The Garage can browse The Foundry');
      assert.match(await board.innerText(), /no (?:field )?trials/i);
      assert.equal(await trials.count(), 0, 'The Foundry does not inherit another field’s trial cards');
      assert.equal(await board.getByRole('heading', { name: /mastery finish/i }).count(), 0);
      assert.equal(await board.getByRole('button', { name: /^Preview\b/i }).count(), 0);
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

    const openReturningGarage = async ({
      viewport = { width: 560, height: 360 },
      field = 'range',
      career = { progress: { precision: 4, stand: 14 }, loadout: { finish: 'precision-1', armor: 'stand-1' } },
    } = {}) => {
      await page.setViewportSize(viewport);
      // Seed only this test's disposable browser profile. Each scenario gets
      // an explicit career instead of depending on the awards above.
      await page.evaluate(record => window.garageTest.seedCareer(record), career);
      await page.reload();
      await page.locator('#site-picker').selectOption(field);
      await openGarage();
    };
    const unlockedFilter = garage.getByRole('button', { name: /^Unlocked\b/i });
    const installedLoadout = () => page.evaluate(() => window.garageTest.loadout());

    await t.test('Unlocked counts equipped rewards and intersects the slot filter without losing locked previews', async () => {
      await openReturningGarage();
      const before = await installedLoadout();
      assert.equal(before.finish, 'precision-1');
      assert.equal(before.armor, 'stand-1');

      const rack = garage.getByRole('region', { name: 'Rewards', exact: true });
      const rewardIds = async () => (await rack.locator('[data-item]').evaluateAll(items =>
        items.map(item => item.dataset.item))).sort();
      const count = garage.locator('#garage-item-count');
      await unlockedFilter.click();
      assert.equal(await unlockedFilter.getAttribute('aria-pressed'), 'true');
      assert.match(await count.innerText(), /^\s*3\b/);
      assert.deepEqual(await rewardIds(), ['precision-1', 'stand-1', 'stand-2'],
        'Both installed rewards count alongside the unequipped Silver armor');

      const armor = garage.locator('#garage-filters [data-slot="armor"]');
      await armor.click();
      assert.equal(await armor.getAttribute('aria-pressed'), 'true');
      assert.equal(await unlockedFilter.getAttribute('aria-pressed'), 'true');
      assert.match(await count.innerText(), /^\s*2\b/);
      assert.deepEqual(await rewardIds(), ['stand-1', 'stand-2'], 'Only earned armor remains in the intersection');

      await rack.locator('[data-item="stand-1"]').click();
      const restore = garage.getByRole('button', { name: 'Restore stock armor', exact: true });
      assert.ok(await restore.isEnabled(), 'The action explicitly identifies the installed slot it resets');
      await restore.click();
      await tick();
      assert.deepEqual(await installedLoadout(), { ...before, armor: null },
        'Restoring stock armor must not change the installed finish or any other slot');
      assert.deepEqual(await rewardIds(), ['stand-1', 'stand-2'], 'Restoring stock does not relock the reward');

      await unlockedFilter.click();
      assert.equal(await unlockedFilter.getAttribute('aria-pressed'), 'false');
      assert.equal(await armor.getAttribute('aria-pressed'), 'true', 'Clearing Unlocked keeps the chosen slot');
      const locked = rack.locator('[data-item="stand-3"]');
      await locked.click();
      await tick();
      assert.equal(await locked.getAttribute('aria-pressed'), 'true');
      assert.ok(await equip.isDisabled(), 'A locked reward can be previewed but not equipped');
      assert.deepEqual(await installedLoadout(), { ...before, armor: null });
      await closeGarage();
    });

    const rotationButton = name => garage.getByRole('button', { name, exact: true });
    const checkReducedMotionPreview = async () => {
      assert.equal(await page.getByRole('dialog', { name: /\bGarage\b/i }).and(garage).count(), 1,
        'The dialog must be announced as Garage');
      const selectedTab = garage.getByRole('tab', { selected: true });
      for (const name of ['Field Trials', 'Fitting Bay']) {
        const tab = garage.getByRole('tab', { name, exact: true });
        await tab.click();
        assert.equal(await selectedTab.count(), 1, 'Only the active tab may be announced as selected');
        assert.equal(await selectedTab.and(tab).count(), 1,
          `${name} must be announced as the current tab`);
      }

      const angle = () => page.evaluate(() => window.garageTest.previewAngle());
      assert.equal(await rotationButton('Auto-rotate preview').getAttribute('aria-pressed'), 'false',
        'Auto-rotation must start off with reduced motion');
      const still = await angle();
      // Compare signed shortest turns even when the angle wraps at a full turn.
      const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
      await rotationButton('Rotate left').focus();
      await press('Enter');
      const turned = await angle();
      assert.ok(turn(still, turned) < 0, 'Enter on Rotate left must turn the rig left');
      await rotationButton('Rotate right').click();
      await tick();
      assert.ok(turn(turned, await angle()) > 0, 'Clicking Rotate right must turn the rig right');

      await clickFinishFilter();
      const namedPreview = rank => garage.getByRole('img', {
        name: new RegExp(`^(?=.*\\bPolished titanium\\b)(?=.*\\b${rank}\\b)`, 'i'),
      }).and(preview);
      await clickBronze();
      assert.equal(await bronze.getAttribute('aria-pressed'), 'true', 'Bronze must be selected before pressing Enter on Gold');
      assert.equal(await namedPreview('Bronze').count(), 1, 'The preview must announce the selected Bronze finish');
      await selectGoldByKeyboard();
      assert.equal(await namedPreview('Gold').count(), 1, 'The preview name must follow keyboard selection to Gold');
      await assertGarageOpen();
      assert.equal(await page.evaluate(() => window.garageTest.screen()), 'title',
        'Preview interactions must not deploy a round while the Garage covers the title');
    };

    const checkCompactRig = async viewport => {
      await openReturningGarage({
        viewport,
        career: { bestStreak: 3, loadout: { finish: 'precision-3' } },
      });
      const stage = await preview.evaluate(canvas => {
        const { left, top, width, height } = canvas.getBoundingClientRect();
        const x = left + width / 2, y = top + height / 2;
        // The badge can cover the rig while remaining transparent to pointer hit tests.
        const badge = document.getElementById(canvas.getAttribute('aria-labelledby'));
        const coversCenter = badge?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
          && [...badge.getClientRects()].some(rect =>
            x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
        return {
          height, coversCenter,
          centerAndEdgesVisible: [y, top + 1, top + height - 1]
            .every(point => document.elementFromPoint(x, point) === canvas),
        };
      });
      assert.ok(stage.height >= 80, `The compact preview is only ${stage.height} CSS px tall`);
      assert.ok(stage.centerAndEdgesVisible, 'The compact canvas must not be clipped or covered');
      assert.ok(!stage.coversCenter, 'The preview badge must leave the center of the rig visible');
      for (const name of ['Rotate left', 'Rotate right', 'Auto-rotate preview']) {
        const button = rotationButton(name);
        const { width, height, hit } = await button.evaluate(element => {
          const { left, top, width, height } = element.getBoundingClientRect();
          return {
            width, height,
            hit: element.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
          };
        });
        assert.ok(width >= 24 && height >= 24, `${name} measures ${width}×${height} CSS px`);
        assert.ok(hit, `${name} is not clipped or covered`);
      }
      if (viewport.width === 560 && viewport.height === 360) await checkReducedMotionPreview();
      await closeGarage();
    };
    for (const [width, height] of [[560, 360], [667, 375]]) {
      await t.test(`${width}×${height} compact rig view stays usable alongside unobstructed 24×24 CSS-pixel rotate controls`,
        () => checkCompactRig({ width, height }));
    }

    await t.test('the stock Garage rig stays still across frames with reduced motion', async () => {
      await openReturningGarage({ career: {} });
      // An empty career can still preview a locked reward. The Unlocked filter leaves only stock.
      await unlockedFilter.click();
      await tick();
      assert.equal(await rotationButton('Auto-rotate preview').getAttribute('aria-pressed'), 'false');
      const { loadout, poses } = await page.evaluate(() => {
        const { frame, previewLoadout, previewPose } = window.garageTest;
        const poses = [previewPose()];
        for (let i = 0; i < 12; i++) {
          frame();
          poses.push(previewPose());
        }
        return { loadout: previewLoadout(), poses };
      });
      assert.ok(Object.values(loadout).every(id => id === null), 'The preview must use the stock loadout');
      for (const pose of poses.slice(1)) {
        assert.deepEqual(pose, poses[0], 'The rendered stock rig must not turn or bob without input');
      }
      await closeGarage();
    });

    await t.test('enabling reduced motion while the Garage is open stops auto-rotation but allows manual turns', async () => {
      try {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await openReturningGarage({ career: {} });
        const auto = rotationButton('Auto-rotate preview');
        const yaw = () => page.evaluate(() => window.garageTest.previewPose().yaw);
        assert.equal(await auto.getAttribute('aria-pressed'), 'true', 'Auto-rotation must start on without a motion preference');
        const initial = await yaw();
        await tick();
        assert.notEqual(await yaw(), initial, 'The open Garage must be auto-rotating before the preference changes');

        await page.emulateMedia({ reducedMotion: 'reduce' });
        // Let the browser deliver the media-query change without reloading or reopening the Garage.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await tick();
        assert.equal(await auto.getAttribute('aria-pressed'), 'false', 'The toggle must reflect the live change');
        const stopped = await yaw();
        for (let i = 0; i < 6; i++) await tick();
        assert.equal(await yaw(), stopped, 'Idle yaw must stop when reduced motion is enabled');

        await rotationButton('Rotate right').focus();
        await press('Enter');
        assert.notEqual(await yaw(), stopped, 'A manual turn must still change the rendered yaw');
        await closeGarage();
      } finally {
        await page.emulateMedia({ reducedMotion: 'reduce' });
      }
    });

    for (const [width, height, site] of [[560, 360, 'scrapyard'], [360, 640, 'ice']]) {
      await t.test(`${width}×${height} keyboard focus reveals the entire ${site} field chip`, async () => {
        await openReturningGarage({ viewport: { width, height }, field: 'narrows', career: {} });
        const field = site => `#garage-sites button[data-site="${site}"]`;
        const tabTo = async (selector, key = 'Tab') => {
          for (let i = 0; i < 16; i++) {
            await press(key);
            if (await page.evaluate(selector => document.activeElement.matches(selector), selector)) return;
          }
          assert.fail(`${selector} did not receive focus via ${key}`);
        };
        await tabTo('#garage-fitting-tab');
        await press('ArrowRight');
        await tabTo(field('narrows'));
        await press('Enter');
        assert.equal(await garage.locator(field('narrows')).getAttribute('aria-pressed'), 'true');

        const assertFocusedChipVisible = async key => {
          // Read geometry without focusing, clicking, or scrolling the chip via Playwright.
          const visible = await garage.locator(field(site)).evaluate(async chip => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const { left, right, top, bottom } = chip.getBoundingClientRect();
            for (let parent = chip.parentElement; parent; parent = parent.parentElement) {
              const box = parent.getBoundingClientRect();
              const x = box.left + parent.clientLeft, y = box.top + parent.clientTop;
              const { overflowX, overflowY } = getComputedStyle(parent);
              if (overflowX !== 'visible' && (left < x - 1 || right > x + parent.clientWidth + 1)) return false;
              if (overflowY !== 'visible' && (top < y - 1 || bottom > y + parent.clientHeight + 1)) return false;
            }
            return chip === document.activeElement && chip.matches(':focus-visible')
              && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight
              && chip.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
          });
          assert.ok(visible, `${site} must be fully visible after ${key} moves focus to it`);
        };
        await tabTo(field(site));
        await assertFocusedChipVisible('Tab');
        await tabTo(field('foundry'));
        await tabTo(field(site), 'Shift+Tab');
        await assertFocusedChipVisible('Shift+Tab');
        await closeGarage();
      });
    }

    const checkCascadePreview = async viewport => {
      const shortViewport = viewport.height <= 575;
      await openReturningGarage({
        viewport,
        field: 'scrapyard',
        career: { progress: { cascade: 2 }, loadout: { destruction: 'cascade-1' } },
      });
      const before = await installedLoadout();
      assert.equal(before.destruction, 'cascade-1', 'The fixture has Bronze Sympathetic Detonation installed');
      const trialsTab = garage.getByRole('tab', { name: 'Field Trials' });
      await trialsTab.click();
      const cascade = garage.getByRole('article').filter({
        has: page.getByRole('heading', { name: 'Cascade Failure', exact: true }),
      });
      const reward = cascade.getByRole('button', { name: /^Preview Silver Sympathetic Detonation$/i });
      await reward.click();
      await tick();
      assert.equal(await garage.locator('#garage-list [data-item="cascade-2"]').getAttribute('aria-pressed'), 'true');
      assert.match(await garage.locator('#garage-item-equipped').innerText(), /Sympathetic Detonation \(Bronze\)/i);

      const detail = garage.locator('#garage-item-readout');
      const samples = await detail.evaluate(async readout => {
        const condition = readout.querySelector('#garage-item-condition');
        const cue = document.getElementById('garage-detail-cue');
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        await frame();
        await frame();
        const result = [];
        for (let i = 0; i < 6; i++) {
          await frame();
          result.push({
            height: readout.clientHeight,
            line: parseFloat(getComputedStyle(condition).lineHeight),
            overflow: readout.scrollHeight - readout.clientHeight,
            cue: cue.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
          });
        }
        return result;
      });
      const first = samples[0];
      assert.ok(samples.every(sample => sample.height > sample.line),
        `The readout must show more than one line; measured ${samples.map(sample => sample.height).join(', ')} CSS px`);
      assert.ok(samples.every(sample => Math.abs(sample.height - first.height) <= 1 && sample.cue === first.cue),
        `The readout height and scroll cue must settle: ${JSON.stringify(samples)}`);
      assert.equal(first.cue, first.overflow > 1, 'The cue must reflect whether the readout needs scrolling');
      if (shortViewport) {
        await detail.scrollIntoViewIfNeeded();
        assert.ok(await detail.evaluate(readout => {
          const { left, top, width, height } = readout.getBoundingClientRect();
          return readout.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        }), 'The short viewport readout must be unobstructed when scrolled into view');
      }
      if (first.overflow > 1) {
        await detail.hover();
        await page.mouse.wheel(0, first.overflow + 1);
        await page.waitForFunction(() => document.getElementById('garage-item-readout').scrollTop > 0);
      }

      assert.ok(await equip.isDisabled(), 'The Silver preview must remain locked');
      await equip.scrollIntoViewIfNeeded();
      assert.ok(await equip.evaluate(button => {
        const { left, top, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      }), 'The locked Equip control must remain visible and unobstructed');
      const restore = garage.getByRole('button', { name: /^Restore stock destruction FX$/i });
      await restore.click({ trial: true }); // Reachable without actually removing the installed Bronze.
      const back = garage.getByRole('button', { name: 'Back to trial', exact: true });
      if (shortViewport) await back.scrollIntoViewIfNeeded();
      await back.click();
      assert.equal(await trialsTab.getAttribute('aria-selected'), 'true');
      assert.ok(await reward.isVisible(), 'Back returns to the originating trial on the Scrapyard board');
      assert.deepEqual(await installedLoadout(), before, 'The preview and return leave the installed reward unchanged');

      if (viewport.width === 500 && viewport.height === 330) {
        await reward.click();
        await tick();
        const goldCascade = garage.locator('#garage-list [data-item="cascade-3"]');
        await goldCascade.focus();
        const item = garage.locator('.garage-item');
        const bottom = await item.evaluate(panel => {
          panel.scrollTop = panel.scrollHeight;
          return panel.scrollTop;
        });
        assert.ok(bottom > 0, 'The item panel must be scrolled before testing keyboard selection');
        await press('Enter');
        assert.equal(await goldCascade.getAttribute('aria-pressed'), 'true', 'Enter selects the Gold preview');
        const heading = await item.evaluate(panel => {
          const title = panel.querySelector('#garage-item-name');
          const box = title.getBoundingClientRect();
          const viewportTop = panel.getBoundingClientRect().top + panel.clientTop;
          const y = box.top + Math.min(box.height, parseFloat(getComputedStyle(title).lineHeight)) / 2;
          return {
            scrollTop: panel.scrollTop,
            visible: y >= viewportTop && y < viewportTop + panel.clientHeight
              && title.contains(document.elementFromPoint(box.left + box.width / 2, y)),
          };
        });
        assert.ok(heading.visible, `Gold selection must reveal its heading (item scrollTop: ${heading.scrollTop}px)`);
        assert.match(await garage.locator('#garage-item-equipped').innerText(), /Sympathetic Detonation \(Bronze\)/i);
        assert.deepEqual(await installedLoadout(), before, 'Keyboard preview leaves Bronze installed');
      }
      await closeGarage();
    };
    for (const [width, height] of [[320, 700], [320, 575], [500, 330]]) {
      await t.test(`${width}×${height} Cascade Failure preview keeps the item readout usable and Back reachable`,
        () => checkCascadePreview({ width, height }));
    }

    await t.test('Field Trials identify the next attainable rank and preview its matching reward on the installed rig', async () => {
      await openReturningGarage();
      const before = await installedLoadout();
      await unlockedFilter.click();
      await garage.getByRole('tab', { name: 'Field Trials' }).click();
      const board = garage.getByRole('region', { name: 'Trial requirements' });
      const trial = name => board.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
      const nextRank = /\bnext(?:\s+(?:up|rank|goal|medal|reward))?[\s:·–—-]+(bronze|silver|gold)\b/i;
      const precision = trial('Precision Engineering');
      assert.equal((await precision.innerText()).match(nextRank)?.[1].toLowerCase(), 'silver');
      assert.match(await precision.innerText(), /Polished titanium/i);
      const stand = trial('Stand Your Ground');
      assert.equal((await stand.innerText()).match(nextRank)?.[1].toLowerCase(), 'gold');
      assert.match(await stand.innerText(), /\b15 waves\b/i);
      assert.match(await stand.innerText(), /Stabilizer legs/i);

      await stand.getByRole('button', { name: /^Preview\b/i }).click();
      await tick();
      assert.equal(await garage.getByRole('tab', { name: 'Fitting Bay' }).getAttribute('aria-selected'), 'true');
      assert.equal(await garage.locator('#garage-list [data-item="stand-3"]').getAttribute('aria-pressed'), 'true',
        'The action must bring the matching Gold reward into view even from the Unlocked filter');
      assert.equal(await garage.locator('#garage-item-name').innerText(), 'Stabilizer legs');
      assert.ok(await equip.isDisabled(), 'Previewing the next rank must not unlock it');
      assert.deepEqual(await page.evaluate(() => window.garageTest.previewLoadout()), { ...before, armor: 'stand-3' },
        'The preview substitutes only its matching slot onto the installed rig');
      assert.ok(await page.evaluate(() => window.garageTest.previewDifference()) >= 12,
        'The rig canvas renders the cosmetic differently from the stock slot');
      assert.deepEqual(await installedLoadout(), before, 'Previewing must not install the reward');
      await closeGarage();

      await deploy();
      await award('precision');
      await award('stand');
      await page.reload();
      await openGarage();
      await garage.getByRole('tab', { name: 'Field Trials' }).click();
      assert.equal((await precision.innerText()).match(nextRank)?.[1].toLowerCase(), 'gold',
        'Earning Silver advances Precision Engineering to Gold');
      const completed = await stand.innerText();
      assert.match(completed, /Gold earned|Gold complete|all ranks earned|trial complete/i);
      assert.doesNotMatch(completed, nextRank, 'An earned Gold has no next rank');

      await precision.getByRole('button', { name: /^Preview\b/i }).click();
      await tick();
      assert.equal(await garage.locator('#garage-list [data-item="precision-3"]').getAttribute('aria-pressed'), 'true',
        'After earning Silver, the trial action previews Gold rather than the old target');
      assert.deepEqual(await installedLoadout(), before);
      await closeGarage();
    });

    await t.test('Foundry offers an actionable trials field and remembers the last viewed field separately from deployment', async () => {
      await page.reload();
      const deployment = page.locator('#site-picker');
      await deployment.selectOption('foundry');
      await openGarage();
      const trialsTab = garage.getByRole('tab', { name: 'Field Trials' });
      await trialsTab.click();
      const panel = garage.getByRole('tabpanel', { name: 'Field Trials' });
      const fields = panel.getByRole('group', { name: 'Choose a field' });
      const board = panel.getByRole('region', { name: 'Trial requirements' });
      const foundry = fields.getByRole('button', { name: /The Foundry/i });
      assert.equal(await foundry.getAttribute('aria-pressed'), 'true');
      assert.match(await board.innerText(), /no (?:field )?trials/i);
      assert.equal(await board.getByRole('article').count(), 0);
      const switchField = board.getByRole('button', { name: /trials|records|range|narrows|shelf|flats|scrapyard|terminal/i });
      assert.ok(await switchField.isEnabled(), 'The empty board offers a field with trials');
      await switchField.click();
      assert.equal(await foundry.getAttribute('aria-pressed'), 'false');
      assert.equal(await board.getByRole('article').count(), 5, 'The empty-state action opens a real trial board');

      const ice = fields.getByRole('button', { name: 'The Ice Shelf', exact: true });
      const scrapyard = fields.getByRole('button', { name: 'The Scrapyard', exact: true });
      const [viewed, title] = await ice.getAttribute('aria-pressed') === 'true'
        ? [scrapyard, 'Cascade Failure'] : [ice, 'Mind the Gap'];
      await viewed.click(); // Distinguish the remembered field from the empty-state action's default.
      assert.equal(await viewed.getAttribute('aria-pressed'), 'true');
      await closeGarage();
      assert.equal(await deployment.inputValue(), 'foundry');

      await openGarage();
      await trialsTab.click();
      assert.equal(await viewed.getAttribute('aria-pressed'), 'true', 'The viewed field survives closing and reopening');
      assert.ok(await board.getByRole('heading', { name: title, exact: true }).isVisible());
      await closeGarage();
      assert.equal(await deployment.inputValue(), 'foundry', 'The deployment field remains independent');
    });

    await t.test('viewing records remembers the initial Ice Shelf without a field click or changing Range deployment', async () => {
      await openReturningGarage({ viewport: { width: 1280, height: 800 }, career: {} });
      const trialsTab = garage.getByRole('tab', { name: 'Field Trials' });
      const deployment = page.locator('#site-picker');
      assert.equal(await deployment.inputValue(), 'range');
      assert.equal(await trialsTab.getAttribute('aria-selected'), 'false');
      await closeGarage(); // Opening Fitting Bay alone must not remember Range.

      await deployment.selectOption('ice');
      await openGarage();
      await trialsTab.click();
      const panel = garage.getByRole('tabpanel', { name: 'Field Trials' });
      const ice = panel.getByRole('button', { name: 'The Ice Shelf', exact: true });
      assert.equal(await ice.getAttribute('aria-pressed'), 'true', 'The first viewed records follow the deployment field');
      const gap = panel.getByRole('article').filter({
        has: page.getByRole('heading', { name: 'Mind the Gap', exact: true }),
      });
      await gap.getByRole('button', { name: /^Preview Bronze Survey pennants$/i }).click();
      await tick();
      assert.equal(await garage.locator('#garage-list [data-item="gap-1"]').getAttribute('aria-pressed'), 'true');
      await closeGarage();

      await deployment.selectOption('range');
      await openGarage();
      await trialsTab.click();
      assert.equal(await ice.getAttribute('aria-pressed'), 'true', 'Viewing Ice records remembered them without a field click');
      assert.ok(await gap.isVisible());
      await closeGarage();
      assert.equal(await deployment.inputValue(), 'range');
      await deploy();
      assert.equal(await page.evaluate(() => window.garageTest.deployedSite()), 'range');
    });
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
