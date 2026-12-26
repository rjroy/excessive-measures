const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

// Manual browser check (Playwright and Chromium must already be installed):
// NODE_PATH=/path/to/node_modules node tests/resize-observer.test.cjs --head
// Use --worktree to test the current index.html instead of git HEAD.
// Append --atmosphere to run the field atmosphere check instead of resize.
const source = process.argv[2];
const atmosphere = process.argv[3] === '--atmosphere';
const root = resolve(__dirname, '..');
const normal = { width: 1280, height: 800 };
const compact = { width: 560, height: 360 };

test(atmosphere ? 'field atmosphere renders and reuses resources across all fields'
  : 'title, bench, catalog, and research resize without window errors', {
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
      writeFileSync(html, execFileSync('git', ['show', `${head}:index.html`], {
        cwd: root, maxBuffer: 8 * 1024 * 1024,
      }));
    } else {
      console.log('Testing working-tree index.html');
      copyFileSync(join(root, 'index.html'), html);
    }
    copyFileSync(join(root, '..', 'three.min.js'), join(run, 'three.min.js'));
    context = await chromium.launchPersistentContext(join(run, 'profile'), {
      executablePath: process.env.CHROMIUM_PATH || '/usr/sbin/chromium',
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      viewport: atmosphere ? { width: 800, height: 500 } : normal,
    });
    await context.addInitScript(() => {
      window.resizeTestErrors = [];
      // ResizeObserver delivery failures are reported on window, not reliably as pageerror.
      window.addEventListener('error', event => window.resizeTestErrors.push(event.message));
    });
    const page = context.pages()[0];
    page.setDefaultTimeout(10_000);
    if (atmosphere) {
      await checkAtmosphere(page, html);
      return;
    }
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

// Runs inside the disposable copy's game module. Keep all hooks out of production:
// the only atmosphere-specific contract is one named THREE.Group in the scene.
function installAtmosphereProbe() {
  function layer() {
    const matches = [];
    scene.traverse(node => { if (node.name === 'field-atmosphere') matches.push(node); });
    if (matches.length !== 1 || !matches[0].isGroup) {
      throw new Error('Expected one THREE.Group named field-atmosphere');
    }
    return matches[0];
  }

  function withoutSimulationRng(label, action) {
    const seed = _seed;
    const result = action();
    if (_seed !== seed) throw new Error(`${activeSiteId()}: ${label} advanced the simulation RNG`);
    return result;
  }
  const gameDraw = draw, render = renderer.render.bind(renderer);
  draw = (...args) => withoutSimulationRng('draw', () => gameDraw(...args));
  renderer.render = (...args) => withoutSimulationRng('render', () => render(...args));
  _clock.getDelta = () => 1 / 30;

  let pinnedCamera;
  function framebuffer({ hidden = false, isolated = false, view = isolated ? pinnedCamera : camera, target } = {}) {
    const group = layer(), changed = [];
    const hide = node => {
      if (!node.visible) return;
      changed.push(node);
      node.visible = false;
    };
    if (isolated) {
      // Remove moving gameplay art and occlusion from the motion comparison.
      // Keep the layer in place in the original scene, with its lights and fog.
      for (let node = group; node.parent; node = node.parent) {
        for (const sibling of node.parent.children) {
          if (sibling !== node && !sibling.isLight) hide(sibling);
        }
      }
    }
    if (hidden) hide(group);
    const autoUpdate = renderer.shadowMap.autoUpdate;
    const previousTarget = renderer.getRenderTarget();
    renderer.shadowMap.autoUpdate = false;
    try {
      if (target) renderer.setRenderTarget(target);
      renderer.render(scene, view);
      if (target) {
        const { width, height } = target, pixels = new Uint8Array(width * height * 4);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        return { pixels, width, height };
      }
      const gl = renderer.getContext();
      const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { pixels, width, height };
    } finally {
      if (target) renderer.setRenderTarget(previousTarget);
      renderer.shadowMap.autoUpdate = autoUpdate;
      for (const node of changed) node.visible = true;
    }
  }

  function image(options) {
    let hash = 2166136261;
    for (const byte of framebuffer(options).pixels) hash = Math.imul(hash ^ byte, 16777619);
    return hash;
  }

  function freightContrast(a, b, [left, right, near, far]) {
    // The top-down Freight probe spans x = ±40 and z = ±25. Only measure
    // pixels within one world-space region, not the entire framebuffer.
    let contrast = 0;
    for (let row = 0; row < a.height; row++) {
      const z = 25 - 50 * (row + .5) / a.height;
      if (z < near || z > far) continue;
      for (let col = 0; col < a.width; col++) {
        const x = 80 * (col + .5) / a.width - 40;
        if (x < left || x > right) continue;
        const i = 4 * (row * a.width + col);
        for (let c = 0; c < 3; c++) contrast += Math.abs(a.pixels[i + c] - b.pixels[i + c]);
      }
    }
    return contrast;
  }

  function visiblePatches({ pixels, width, height }, background, pixelsPerUnit) {
    // Use visible connected silhouettes rather than the layer's particles,
    // sprite catalogue or attributes. A small overlap can form one patch.
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) {
      const p = i * 4;
      const contrast = Math.abs(pixels[p] - background[p]) +
        Math.abs(pixels[p + 1] - background[p + 1]) + Math.abs(pixels[p + 2] - background[p + 2]);
      mask[i] = contrast >= 5;
    }
    const patches = [];
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      mask[i] = 0;
      const pending = [i];
      let left = width, right = 0, bottom = height, top = 0, sumX = 0, sumY = 0;
      for (let j = 0; j < pending.length; j++) {
        const col = pending[j] % width, row = Math.floor(pending[j] / width);
        left = Math.min(left, col); right = Math.max(right, col);
        bottom = Math.min(bottom, row); top = Math.max(top, row);
        sumX += col;
        sumY += row;
        for (let y = Math.max(0, row - 1); y <= Math.min(height - 1, row + 1); y++) {
          for (let x = Math.max(0, col - 1); x <= Math.min(width - 1, col + 1); x++) {
            const index = y * width + x;
            if (!mask[index]) continue;
            mask[index] = 0;
            pending.push(index);
          }
        }
      }
      patches.push({
        x: (sumX / pending.length + .5 - width / 2) / pixelsPerUnit,
        z: (height / 2 - sumY / pending.length - .5) / pixelsPerUnit,
        span: (1 + Math.max(right - left, top - bottom)) / pixelsPerUnit,
        area: pending.length / pixelsPerUnit ** 2,
      });
    }
    return patches;
  }

  function driftCoverage(site) {
    labSitePicker.value = site;
    startRound();
    draw(0);
    const view = new THREE.OrthographicCamera(-32, 32, 20, -20, .1, 60);
    view.position.set(0, 22, 0);
    view.up.set(0, 0, -1);
    view.lookAt(0, 0, 0);
    const target = new THREE.WebGLRenderTarget(512, 320);
    target.texture.colorSpace = renderer.outputColorSpace;
    const capture = { view, isolated: true, target };
    const early = [], late = [], openDust = new Set(), walls = combatCover() ?? [];
    let iceFlakes = 0;
    const gap = ({ x, z }, [left, near, right, far]) =>
      Math.hypot(Math.max(left - x, x - right, 0), Math.max(near - z, z - far, 0));
    const cell = ({ x, z }, size) => `${Math.floor(x / size)},${Math.floor(z / size)}`;
    try {
      const background = framebuffer({ ...capture, hidden: true }).pixels;
      for (let sample = 0; sample < 36; sample++) {
        // Advance the real draw clock for several lifetimes without moving the
        // rig, spawning hostiles or perturbing the terrain beneath the layer.
        for (let step = 0; step < 4; step++) {
          sim.time += .1;
          draw(.1);
        }
        for (const patch of visiblePatches(framebuffer(capture), background, 8)) {
          const radius = Math.hypot(patch.x, patch.z);
          if (radius < 8 || radius > 29 || Math.abs(patch.z) > 18 ||
              walls.some(wall => gap(patch, wall) < .6)) continue;
          // Falling flecks are welcome but must not satisfy the broad powder
          // check. Measure projected footprint, not sprite IDs or snow timing.
          if (site === 'ice' && (patch.span < .6 || patch.area < .12)) {
            iceFlakes++;
            continue;
          }
          (sample < 18 ? early : late).push(patch);
          if (site === 'narrows' && walls.every(wall => gap(patch, wall) > 4)) {
            openDust.add(cell(patch, 4));
          }
        }
      }
    } finally {
      target.dispose();
    }
    // Discount sub-unit flicker and bin repeated observations of a track.
    const lateCells = new Set(late.map(p => cell(p, 1)));
    const newCells = new Set(late.filter(p =>
      early.every(q => (p.x - q.x) ** 2 + (p.z - q.z) ** 2 > 1.25 ** 2)).map(p => cell(p, 1)));
    return { early: early.length, late: lateCells.size, novel: newCells.size, open: openDust.size, iceFlakes };
  }

  window.atmosphereProbe = {
    start(site) {
      show('title');
      frame();
      labSitePicker.value = site;
      startRound();
    },
    tick(count) { for (let i = 0; i < count; i++) frame(); },
    gameplay() { return { site: activeSiteId(), state, time: sim.time, offerOpen: !fieldDialog.hidden }; },
    pause(paused) { show(paused ? 'paused' : 'playing'); },
    openOffer() { combatOffer(); },
    pinCamera() { pinnedCamera = camera.clone(); },
    image,
    driftCoverage,
    freightSample(front, { exhaust = false, noPass = false } = {}) {
      // Every sample is the same round age and player position, but the train
      // reaches the requested point through its native schedule and renderer.
      labSitePicker.value = 'freight';
      startRound();
      sim.time = 1.5;
      const line = sim.freight.lines.find(track => track.dir > 0);
      sim.freight.time = noPass ? 0 : line.first + (sim.site.halfX + front) / line.speed;
      draw(0);
      const { train } = rangeArt.freight.tracks[Number(line.z > 0)];
      const view = new THREE.OrthographicCamera(-40, 40, 25, -25, .1, 60);
      view.position.set(0, 22, 0);
      view.up.set(0, 0, -1);
      view.lookAt(0, 0, 0);
      const on = framebuffer({ view, isolated: true });
      const off = framebuffer({ view, isolated: true, hidden: true });
      const result = {
        front: train.position.x, visible: train.visible,
        grit: freightContrast(on, off, [-23, 23, 1, 17]),
      };
      if (exhaust) {
        const track = [front - line.length / 3, front, line.z - 2.5, line.z + 2.5];
        result.exhaust = freightContrast(on, off, track);
        if (noPass) return result;
        const withTrain = framebuffer({ view, hidden: true });
        const visible = train.visible;
        try {
          train.visible = false;
          result.body = freightContrast(withTrain, framebuffer({ view, hidden: true }), track);
        } finally {
          train.visible = visible;
        }
      }
      return result;
    },
    resources() {
      const objects = new Set(), geometries = new Set(), materials = new Set(), textures = new Set();
      function texture(value) {
        if (Array.isArray(value)) value.forEach(texture);
        else if (value?.isTexture) textures.add(value.uuid);
      }
      layer().traverse(node => {
        objects.add(node.uuid);
        if (node.geometry) geometries.add(node.geometry.uuid);
        const meshMaterials = Array.isArray(node.material) ? node.material : [node.material];
        for (const material of meshMaterials) {
          if (!material) continue;
          materials.add(material.uuid);
          Object.values(material).forEach(texture);
          for (const uniform of Object.values(material.uniforms ?? {})) texture(uniform.value);
        }
      });
      return [objects, geometries, materials, textures].map(set => [...set].sort());
    },
  };
}

async function checkAtmosphere(page, html) {
  const entry = 'renderer.setAnimationLoop(frame);';
  const game = readFileSync(html, 'utf8');
  assert.equal(game.split(entry).length, 2, 'Expected one game loop entry for manual frame stepping');
  writeFileSync(html, game.replace(entry, () => `(${installAtmosphereProbe})();`));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`${pathToFileURL(html).href}#seed=1`);
  await page.waitForFunction(() => window.atmosphereProbe || window.resizeTestErrors.length);
  assert.deepEqual(await page.evaluate(() => window.resizeTestErrors), []);

  const sites = ['range', 'flats', 'narrows', 'ice', 'freight', 'scrapyard', 'foundry'];
  const warmed = new Map();
  for (const site of [...sites, ...sites]) {
    const firstVisit = !warmed.has(site);
    const result = await page.evaluate(({ site, firstVisit }) => {
      const probe = window.atmosphereProbe;
      probe.start(site);
      probe.tick(4);
      const before = probe.resources();
      probe.tick(4);
      return {
        gameplay: probe.gameplay(),
        before, after: probe.resources(),
        withLayer: firstVisit ? probe.image() : null,
        withoutLayer: firstVisit ? probe.image({ hidden: true }) : null,
      };
    }, { site, firstVisit });
    assert.equal(result.gameplay.site, site);
    assert.equal(result.gameplay.state, 'playing');
    assert.ok(result.gameplay.time > 0, `${site}: simulation did not run`);
    assert.deepEqual(result.after, result.before, `${site}: scene objects or resources churned across frames`);
    if (firstVisit) {
      assert.notEqual(result.withLayer, result.withoutLayer, `${site}: layer made no visible contribution`);
      warmed.set(site, result.after);
    } else {
      assert.deepEqual(result.after, warmed.get(site), `${site}: resources were not reused on revisit`);
    }
  }

  const movement = await page.evaluate(() => {
    const probe = window.atmosphereProbe;
    probe.start('range');
    probe.tick(4);
    probe.pinCamera();
    const sample = () => probe.image({ isolated: true });
    const before = sample();
    probe.tick(8);
    const after = sample();
    probe.pause(true);
    probe.tick(1);
    const paused = sample();
    probe.tick(8);
    const stillPaused = sample();
    probe.pause(false);
    probe.tick(8);
    return { before, after, paused, stillPaused, resumed: sample() };
  });
  assert.notEqual(movement.after, movement.before, 'Passive atmosphere did not move during play');
  assert.equal(movement.stillPaused, movement.paused, 'Passive atmosphere moved while paused');
  assert.notEqual(movement.resumed, movement.stillPaused, 'Passive atmosphere did not resume');

  const timeBeforePreference = await page.evaluate(() => window.atmosphereProbe.gameplay().time);
  async function samplePreference(reducedMotion) {
    await page.emulateMedia({ reducedMotion });
    return page.evaluate(async () => {
      // Allow live media-query listeners to run before stepping game frames.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const probe = window.atmosphereProbe;
      probe.tick(1);
      const before = probe.image({ isolated: true });
      probe.tick(8);
      return { before, after: probe.image({ isolated: true }), gameplay: probe.gameplay() };
    });
  }
  const reduced = await samplePreference('reduce');
  assert.equal(reduced.after, reduced.before, 'Live reduced motion did not still or hide passive atmosphere');
  const restored = await samplePreference('no-preference');
  assert.notEqual(restored.after, restored.before, 'Passive movement did not return after restoring the preference');
  let previousTime = timeBeforePreference;
  for (const { gameplay } of [reduced, restored]) {
    assert.equal(gameplay.site, 'range');
    assert.equal(gameplay.state, 'playing');
    assert.ok(gameplay.time > previousTime, 'Changing reduced motion interrupted or restarted the round');
    previousTime = gameplay.time;
  }

  const offer = await page.evaluate(() => {
    const probe = window.atmosphereProbe;
    probe.openOffer();
    probe.tick(1);
    const opened = probe.gameplay(), before = probe.image({ isolated: true });
    probe.tick(8);
    return { opened, stillOpen: probe.gameplay(), before, after: probe.image({ isolated: true }) };
  });
  assert.equal(offer.opened.state, 'playing');
  assert.equal(offer.opened.offerOpen, true, 'The native offer never opened');
  assert.deepEqual(offer.stillOpen, offer.opened, 'An open offer did not hold the simulation');
  assert.equal(offer.after, offer.before, 'Passive atmosphere moved behind an open offer');
  await page.locator('#field-actions [aria-keyshortcuts="C"]').click();
  const continued = await page.evaluate(() => {
    const probe = window.atmosphereProbe;
    probe.tick(8);
    return { gameplay: probe.gameplay(), image: probe.image({ isolated: true }) };
  });
  assert.equal(continued.gameplay.offerOpen, false);
  assert.ok(continued.gameplay.time > offer.stillOpen.time, 'The field did not continue after the offer');
  assert.notEqual(continued.image, offer.after, 'Passive atmosphere did not resume after the offer');

  const { pass, empty, inside, outside } = await page.evaluate(() => {
    const probe = window.atmosphereProbe;
    // Straddle the reported discontinuity with nearly identical train poses.
    return {
      pass: probe.freightSample(30, { exhaust: true }),
      empty: probe.freightSample(30, { exhaust: true, noPass: true }),
      inside: probe.freightSample(34.9), outside: probe.freightSample(35.1),
    };
  });
  assert.ok(!empty.visible && pass.visible && inside.visible && outside.visible && pass.front < inside.front &&
    inside.front < 35 && outside.front > 35 && outside.front - inside.front < .25,
    'The native train did not move through the sampled positions');
  assert.ok(pass.body > 0, 'The train body did not draw in the sampled rail corridor');
  assert.ok(pass.exhaust > empty.exhaust, 'No extra atmosphere drew behind the passing train');
  assert.ok(Math.min(inside.grit, outside.grit) > .75 * Math.max(inside.grit, outside.grit),
    `Freight grit should stay visible without an abrupt opacity jump (${inside.grit} → ${outside.grit})`);

  const driftFailures = [];
  for (const [site, effect] of [['narrows', 'dust'], ['ice', 'broad powder'], ['scrapyard', 'offcuts']]) {
    const coverage = await page.evaluate(site => window.atmosphereProbe.driftCoverage(site), site);
    if (!coverage.early || coverage.novel < Math.max(3, coverage.late * .10)) {
      driftFailures.push(`${site} ${effect}: ${coverage.novel}/${coverage.late} late cells extend beyond early tracks` +
        ` (${coverage.early} early observations)`);
    }
    if (site === 'narrows' && coverage.open < 3) {
      driftFailures.push(`narrows dust reached only ${coverage.open} open-ground cells away from walls`);
    }
    if (site === 'ice' && !coverage.iceFlakes) {
      driftFailures.push('ice: no fine snowfall remained visible alongside broad powder');
    }
  }
  assert.deepEqual(driftFailures, [], driftFailures.join('\n'));
  assert.deepEqual(await page.evaluate(() => window.resizeTestErrors), []);
}
