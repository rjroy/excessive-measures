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
      function fieldWarningPixels(x, z, halfSize = 14, capture = sample => sample()) {
        // Keep the camera and sampling area fixed even for an offscreen warning.
        const size = 128;
        const view = new THREE.OrthographicCamera(-halfSize, halfSize, halfSize, -halfSize, .1, 100);
        view.position.set(x, 28, z);
        view.up.set(0, 0, -1);
        view.lookAt(x, 0, z);
        const target = new THREE.WebGLRenderTarget(size, size);
        const previous = renderer.getRenderTarget();
        try {
          drawWorld(0);
          renderer.setRenderTarget(target);
          return capture(() => {
            renderer.render(scene, view);
            const pixels = new Uint8Array(size * size * 4);
            renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
            return pixels;
          });
        } finally {
          renderer.setRenderTarget(previous);
          target.dispose();
        }
      }
      const pixelChange = (a, b, i) =>
        Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      function foundryFramesUntil(ready, message, steps = 12) {
        const getDelta = _clock.getDelta;
        _clock.getDelta = () => steps * STEP;
        try {
          for (let i = 0; i < 30 && !ready(); i++) frame();
          if (!ready()) throw new Error(message);
        } finally {
          _clock.getDelta = getDelta;
        }
      }
      const placeFoundryBody = (body, { x, z }) => Object.assign(body, { x, z, vx: 0, vz: 0 });
      function fieldDrawLoad() {
        // Sample combat submissions after drawWorld updates the scene, without
        // counting the changing atmospheric geometry or altering pixel probes.
        const atmosphere = scene.getObjectByName('field-atmosphere');
        const wasVisible = atmosphere?.visible;
        if (atmosphere) atmosphere.visible = false;
        try {
          renderer.render(scene, camera);
          const { calls, triangles, points, lines } = renderer.info.render;
          return calls + triangles + points + lines;
        } finally {
          if (atmosphere) atmosphere.visible = wasVisible;
        }
      }
      // The final instance group is the floor shadow, not part of the model.
      const modelBodyGroups = kind => rangeArt.creatures[kind]?.set.slice(0, -1) ?? [];
      function aboveGroundGroups(groups, index) {
        const matrix = new THREE.Matrix4(), bounds = new THREE.Box3();
        return groups.filter(group => group.some(mesh => {
          if (!mesh.visible || mesh.count <= index) return false;
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          mesh.getMatrixAt(index, matrix);
          return bounds.copy(mesh.geometry.boundingBox).applyMatrix4(matrix).max.y > 0;
        })).length;
      }
      function drawnMeshes(meshes) {
        const submitted = new Set();
        const hooks = meshes.map(mesh => mesh.onAfterRender);
        try {
          meshes.forEach((mesh, i) => {
            mesh.onAfterRender = (...args) => {
              submitted.add(mesh);
              hooks[i].apply(mesh, args);
            };
          });
          renderer.render(scene, camera);
        } finally {
          meshes.forEach((mesh, i) => { mesh.onAfterRender = hooks[i]; });
        }
        return submitted;
      }
      window.debriefTest = {
        frame,
        catalogPrices: () => partIds.map(id => ({ id, name: PARTS[id].name, price: PARTS[id].price })),
        primeResearchSave({ unlocked, oneAway = [], equipped, extracted = false, cascadeOneAway = false }) {
          const progress = Object.fromEntries([
            ...unlocked.map(id => [id, DISCIPLINE_GOALS[id]]),
            ...oneAway.map(id => [id, DISCIPLINE_GOALS[id] - 1]),
          ]);
          localStorage.setItem(researchSaveKey('disciplines'), JSON.stringify({
            version: RESEARCH_SAVE_VERSION, ...progress, equipped, extracted,
          }));
          if (cascadeOneAway) localStorage.setItem(researchSaveKey('research'), JSON.stringify({
            version: RESEARCH_SAVE_VERSION, kills: CASCADE_KILL_GOAL - 1,
          }));
        },
        stageResearchObservations(ids) {
          for (const id of ids) observations[id] = 1;
        },
        stageDebriefStats({ kills, seconds, chains }) {
          score = kills;
          sim.time = seconds;
          sim.chains = chains;
        },
        lose() { sim.p.hp = 0; frame(); },
        offer() { combatOffer(); frame(); },
        stageFieldChoice({ hull = 3, includeRations = false } = {}) {
          // Stage the clear and control the draw; don't replace authorization,
          // the effect catalog, input, or the next-wave/extraction transitions.
          sim.p.hp = hull;
          sim.enemies.length = 0;
          for (let i = 0; i < 64; i++) {
            combat.offerEntropy = Math.imul(i, 0x9e3779b9);
            combatOffer();
            if (!includeRations || fieldOffer.choices.some(mod => mod.id === 'repair')) {
              frame();
              return;
            }
          }
          throw new Error('Could not draw Emergency Rations for the fixture');
        },
        fieldChoiceState() {
          return { wave: combat.wave + 1, hull: sim.p.hp, time: sim.time,
            mods: fieldMods.map(({ id, rank }) => [id, rank]) };
        },
        fieldExtractionSave() {
          const record = JSON.parse(localStorage.getItem(researchSaveKey('disciplines')));
          return { credits: readProcurement()?.credits, extracted: record?.extracted,
            fusion: protocolUnlocked('fusion', readDisciplines(record).progress) };
        },
        stageHudHostiles(count) {
          combat.spawn = combat.fire = combat.special = Infinity;
          sim.enemies.length = 0;
          for (let i = 0; i < count; i++) {
            combatAddEnemy(combat.tuning, 'normal', i * 2 - count, -sim.site.halfZ + 2);
          }
          frame();
        },
        award(id) { trialAward(id); return trialFlush(); },
        siteName() { return sim.site.name; },
        combatRigSample(weapon) {
          if (weapon !== undefined) kit = weapon;
          drawWorld(0);
          const { core, barrel, fittings, legs, rams, jet } = rangeArt.rig;
          const meshesIn = group => {
            const meshes = [];
            group.traverse(object => { if (object.isMesh) meshes.push(object); });
            return meshes;
          };
          const chassis = core.children.filter(object => object.isMesh);
          const models = [chassis, ...[barrel, fittings.delivery[1], fittings.delivery[3], ...legs].map(meshesIn)];
          const submitted = drawnMeshes([...new Set([...models.flat(), ...rams, jet])]);
          const [body, stock, rail, mortar, ...feet] = models.map(meshes => meshes.some(mesh => submitted.has(mesh)));
          // The plume mesh extends from its nozzles along local -Z.
          const trail = new THREE.Vector3(0, 0, -1).transformDirection(jet.matrixWorld);
          return { body, stock, rail, mortar, feet, exhaust: submitted.has(jet), trail: [trail.x, trail.z],
            position: [sim.p.x, sim.p.z], heading: sim.p.angle, dashing: combat.dash > 0,
            limbs: legs.map((leg, i) => ({
              pitch: leg.rotation.x, pistonDrawn: submitted.has(rams[i]), extension: rams[i].scale.y,
            })),
          };
        },
        volleyOutput(stage = false) {
          if (stage) {
            combatZone('gravity', -4, 0, 2, 2);
            combatMine({ x: 0, z: 3, angle: 0 });
            combatScheduleStrike('orbital', 4, 0, 1, 2, 1, { fromX: 0, fromZ: 0 });
          }
          drawWorld(0);
          const { mesh } = rangeArt.volley;
          return mesh.geometry.instanceCount > 0 && drawnMeshes([mesh]).has(mesh);
        },
        fittingFlashes(kind) {
          resetCombat('range');
          const target = combatAddEnemy(combat.tuning, 'normal', 0, 7);
          Object.assign(target, { hp: 20, maxHP: 20, phase: 'rest', timer: Infinity });
          const equip = id => {
            const mod = eligibleFieldMods().find(mod => mod?.id === id);
            if (!mod) throw new Error('Missing fixture fitting ' + id);
            fieldMods.push({ ...mod, rank: 1 });
          };
          if (kind === 'Harpoon') {
            equip('harpoon');
            combatHarpoon();
          } else if (kind === 'Cold Front') {
            payloadMode = () => 'cryo';
            equip('cold-front');
            combat.fire = 0;
            combat.special = Infinity;
            combatWeapons(STEP);
          } else {
            activeProtocol = 'gravity2';
            if (!combatProtocolFire(activeProtocol, sim.p)) throw new Error('Mass Transfer did not cast');
          }
          if (!this.volleyOutput()) throw new Error('No volley was drawn for ' + kind);
          const { mesh } = rangeArt.volley;
          const { startWidth: a, endBrush: b } = mesh.geometry.attributes;
          const anchor = kind === 'Harpoon' ? rangeArt.rig.gun : rangeArt.rig.core;
          const near = [];
          for (let i = 0; i < mesh.geometry.instanceCount; i++) {
            if (b.getW(i) !== shotBrush.flash) continue;
            const center = new THREE.Vector3((a.getX(i) + b.getX(i)) / 2, (a.getY(i) + b.getY(i)) / 2,
              (a.getZ(i) + b.getZ(i)) / 2);
            if (Math.hypot(center.x - sim.p.x, center.z - sim.p.z) < 3) near.push(anchor.worldToLocal(center).toArray());
          }
          return near;
        },
        deathVisualFrames(frames) {
          const getDelta = _clock.getDelta;
          _clock.getDelta = () => .1;
          try {
            for (let i = 0; i < frames; i++) frame();
            return { load: fieldDrawLoad(), time: sim.time };
          } finally {
            _clock.getDelta = getDelta;
          }
        },
        deathVisualSmoke(kind, mode = 'play') {
          const sample = (dt = 0) => {
            drawWorld(dt);
            return fieldDrawLoad();
          };
          const quiet = () => { combat.spawn = combat.fire = combat.special = Infinity; };
          const advance = () => {
            for (let i = 0; i < 12; i++) stepCombat(STEP);
            return sample(12 * STEP);
          };
          resetCombat('range');
          quiet();
          const empty = sample();
          const witness = combatAddEnemy(combat.tuning, 'normal', 4, 1.5);
          Object.assign(witness, { phase: 'rest', timer: Infinity });
          // Keep the field and witness in both renders so only aftermath adds submissions.
          const baseline = sample();
          let victim;
          if (kind === 'locomotive') {
            if (!combatEnterBoss(combatBossById.get(kind), () => false, 0)) throw new Error('Could not spawn Locomotive');
            victim = placeFoundryBody(sim.enemies.at(-1), { x: 4, z: 0 });
          } else victim = combatAddEnemy(combat.tuning, kind, 4, 0);
          const hull = [sim.p.hp, witness.hp];
          victim.hp = 0;
          combatDeaths();
          const credited = score;
          const visible = [sample() > baseline];
          if (mode !== 'play') {
            visible.push(advance() > baseline);
            if (mode === 'stage') return { visible, baseline };
            resetCombat('range');
            quiet();
            const clean = [sample() === empty];
            for (let i = 0; i < 24; i++) clean.push(advance() === empty);
            return { visible, clean };
          }
          for (let i = 0; i < 30; i++) visible.push(advance() > baseline);
          return { visible, harmless: sim.p.hp === hull[0] && witness.hp === hull[1] && score === credited };
        },
        mortarVisualSmoke() {
          resetCombat('range');
          kit = 3;
          placeFoundryBody(sim.p, { x: -5, z: 0 });
          sim.p.angle = Math.PI / 2;
          const target = combatAddEnemy(combat.tuning, 'normal', 5, 0);
          target.hp = target.maxHP = 30;
          Object.assign(target, { phase: 'rest', timer: Infinity });
          const sample = ({ x, z }) => fieldWarningPixels(x, z, 2.4);
          const changed = (before, after) => before.some((channel, i) => channel !== after[i]);
          const idleMuzzle = sample(sim.p);
          const baseline = fieldDrawLoad();
          combat.spawn = combat.fire = Infinity;
          combat.special = 0;
          combatWeapons(STEP);
          combat.special = Infinity;
          const shot = sim.strikes.find(strike => strike.kind === 'mortar');
          if (!shot) throw new Error('The mortar did not schedule a shot');
          const launch = changed(idleMuzzle, sample(sim.p));

          sim.time = (shot.start + shot.at) / 2;
          const midway = { x: (sim.p.x + target.x) / 2, z: (sim.p.z + target.z) / 2 };
          const flying = sample(midway);
          // Compare the same frame without the in-flight strike or its target marker.
          sim.strikes.splice(sim.strikes.indexOf(shot), 1);
          const trail = changed(sample(midway), flying);
          sim.time = shot.at;
          const clearImpact = sample(target);
          const beforeImpact = target.hp;
          sim.strikes.push(shot);
          combatStepOrdnance(STEP);
          const impact = changed(clearImpact, sample(target));
          const afterImpact = target.hp;

          sim.time += 3;
          stepCombat(STEP);
          drawWorld(3);
          return { launch, trail, impact, beforeImpact, afterImpact, finalHull: target.hp,
            settled: fieldDrawLoad() === baseline };
        },
        locomotiveWreckHeading() {
          resetCombat('range');
          const origin = { x: 4, z: 0 };
          if (!combatEnterBoss(combatBossById.get('locomotive'), () => false, 0)) throw new Error('Could not spawn Locomotive');
          const boss = Object.assign(placeFoundryBody(sim.enemies.at(-1), origin), { angle: 0 });
          combatBossTell(boss);
          if (!sim.strikes.some(strike => strike.owner === boss && strike.ride)) throw new Error('Expected a committed windup');
          drawWorld(0);
          const body = modelBodyGroups('locomotive')[0].find(mesh => mesh.visible && mesh.count > 0);
          const matrix = new THREE.Matrix4();
          body.getMatrixAt(0, matrix);
          const forward = new THREE.Vector3(0, 0, 1).transformDirection(matrix);
          const facing = forward.x * Math.sin(boss.angle) + forward.z * Math.cos(boss.angle);
          boss.hp = 0;
          combatDeaths();
          // The first detached plume comes off the nose, outside the central plume.
          for (let i = 0; i < 20; i++) {
            sim.time += 3 * STEP;
            drawWorld(3 * STEP);
            const plume = rangeArt.wreckage.plume;
            for (let j = 0; j < plume.count; j++) {
              plume.getMatrixAt(j, matrix);
              const dx = matrix.elements[12] - origin.x, dz = matrix.elements[14] - origin.z;
              const distance = Math.hypot(dx, dz);
              if (distance > 1.2 && drawnMeshes([plume]).size) {
                return { facing, alignment: (dx * forward.x + dz * forward.z) / distance };
              }
            }
          }
          throw new Error('No detached locomotive wreck plume was drawn');
        },
        bossModelSmoke() {
          const matrix = new THREE.Matrix4();
          const spawn = profile => {
            sim.enemies.length = 0;
            if (!combatEnterBoss(profile, () => false, 0)) throw new Error('Could not spawn ' + profile.id);
            return Object.assign(sim.enemies.at(-1), { x: 3, z: 0, angle: .4 });
          };
          const sample = boss => {
            const label = boss.bossId + ' phase ' + boss.bossPhase;
            drawWorld(0);
            const groups = modelBodyGroups(boss.bossId);
            const meshes = groups.flat().filter(mesh => mesh.visible && mesh.count > 0);
            if (!aboveGroundGroups(groups, 0)) throw new Error('No visible body geometry for ' + label);
            for (const mesh of meshes) {
              mesh.getMatrixAt(0, matrix);
              if (!matrix.elements.every(Number.isFinite)) throw new Error('Nonfinite pose for ' + label);
            }
            if (!drawnMeshes(meshes).size) throw new Error('Renderer did not draw ' + label);
          };
          const boardPhases = [], armor = [];
          const boardArmor = () => aboveGroundGroups(modelBodyGroups('board').slice(2), 0);
          for (const profile of combatBosses) {
            const boss = spawn(profile);
            if (profile.id !== 'board') {
              sample(boss);
              continue;
            }
            for (const hull of [.9, .7, .5, .3, .1]) {
              boss.hp = boss.maxHP * hull;
              combatBoardPhase(boss);
              drawWorld(0); // Register the phase change before advancing its pose transition.
              sim.time += .5;
              sample(boss);
              boardPhases.push(boss.bossPhase);
              armor.push(boardArmor());
            }
          }
          const oldBoardMeshes = rangeArt.creatures.board.set.flat();
          resetCombat('range');
          drawWorld(0);
          if (oldBoardMeshes.some(mesh => mesh.count > 0)) throw new Error('Board instances survived a field reset');
          const freshBoard = spawn(combatBossById.get('board'));
          sample(freshBoard);
          return { roster: combatBosses.length, boardPhases, armor,
            freshPhase: freshBoard.bossPhase, freshArmor: boardArmor() };
        },
        ordinaryEnemyModelSmoke() {
          sim.enemies.length = 0;
          const kinds = Object.keys(combatKinds);
          const spawn = (kind, mutations = []) => {
            const i = sim.enemies.length;
            return combatAddEnemy(combat.tuning, kind, -9 + i % 4 * 6, -6 + Math.floor(i / 4) * 4,
              false, 0, 0, mutations);
          };
          const plain = kinds.map(kind => spawn(kind));
          const elites = combatMutations.map(trait => spawn('normal', [trait]));
          Object.assign(spawn('charger'), { phase: 'charge', timer: .3 });
          sim.time += combatBirthTime;
          drawWorld(0);

          const bodies = new Map(kinds.map(kind => [kind, modelBodyGroups(kind)]));
          const marks = new Map(combatMutations.map(trait => [trait, rangeArt.mutations[trait]?.set.flat() ?? []]));
          const submitted = drawnMeshes([...bodies.values()].flat(2).concat([...marks.values()].flat())
            .filter(mesh => mesh.visible && mesh.count > 0));
          const matrix = new THREE.Matrix4(), bounds = new THREE.Box3();
          const requireGeometry = (meshes, enemy, label, primary = meshes) => {
            let atEnemy = false;
            for (const mesh of meshes) {
              if (!submitted.has(mesh)) continue;
              if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
              for (let i = 0; i < mesh.count; i++) {
                mesh.getMatrixAt(i, matrix);
                if (!matrix.elements.every(Number.isFinite)) throw new Error('Nonfinite instance: ' + label);
                const x = matrix.elements[12], z = matrix.elements[14];
                if (primary.includes(mesh) && Math.hypot(x - enemy.x, z - enemy.z) < 1.5 &&
                    bounds.copy(mesh.geometry.boundingBox).applyMatrix4(matrix).max.y > 0) atEnemy = true;
              }
            }
            if (!atEnemy) throw new Error('No above-ground geometry submitted at ' + label);
          };
          // Separate positions catch a shared batch that drops or overwrites one instance.
          for (const enemy of sim.enemies) {
            const groups = bodies.get(enemy.kind);
            requireGeometry(groups.flat(), enemy,
              enemy.kind + ' primary body at ' + enemy.x + ', ' + enemy.z, groups[0] ?? []);
          }
          for (const elite of elites) requireGeometry(marks.get(elite.mutations[0]), elite, elite.mutations[0]);
          return { ordinary: plain.length, elites: elites.length };
        },
        hydraJawSmoke() {
          sim.enemies.length = sim.strikes.length = 0;
          placeFoundryBody(sim.p, { x: 0, z: 0 });
          if (!combatEnterBoss(combatBossById.get('hydra'), () => false, 0)) throw new Error('Could not spawn Hydra');
          const hydra = Object.assign(sim.enemies.at(-1), { x: 3, z: 0 });
          combatBossTell(hydra);
          const heads = combatBossUnits(hydra, 'head');
          const strikes = sim.strikes.filter(strike => strike.owner === hydra && strike.shape === 'strip');
          if (heads.length !== 2 || strikes.length !== 2) throw new Error('Expected both Hydra heads to commit strips');
          const matrix = new THREE.Matrix4(), forward = new THREE.Vector3();
          const sample = (strike, targets, rigX) => {
            placeFoundryBody(sim.p, { x: rigX, z: 0 });
            combatMoveEnemies(STEP, combat.tuning);
            drawWorld(0);
            renderer.render(scene, camera);
            const index = targets.indexOf(strike.source);
            const [, jaw, ...notches] = modelBodyGroups('aux-head');
            const mesh = jaw?.find(mesh => mesh.visible && mesh.count > index);
            if (index < 0 || !mesh) throw new Error('Expected a posed Hydra jaw for the strike source');
            mesh.getMatrixAt(index, matrix);
            forward.set(0, 0, 1).transformDirection(matrix);
            return {
              side: strike.source.bossSide, notches: aboveGroundGroups(notches, index),
              jaw: Math.atan2(forward.z, forward.x),
              facing: Math.PI / 2 - strike.source.angle,
              strike: combatBossHazardPose(strike).angle,
            };
          };
          const strips = strikes.map(strike => sample(strike, heads, 9));
          heads[1].hp = 0;
          sim.strikes.length = 0;
          combatBossTell(hydra);
          const sweep = sim.strikes.find(strike => strike.owner === hydra && strike.shape === 'sweep');
          if (!sweep || sweep.source !== heads[0]) throw new Error('Expected the surviving head to commit a sweep');
          const sweepSamples = [.25, .75].map(progress => {
            sim.time = sweep.at + sweep.travel * progress;
            return sample(sweep, [heads[0]], -8);
          });
          return { strips, sweepSamples };
        },
        sceneStatus() {
          return {
            scrolling: rangeArt.scrolling,
            rangeVisible: rangeArt.range.visible,
            drawCalls: renderer.info.render.calls,
            scrapyardWalls: sim.scrapyard?.walls.length ?? 0,
            foundryVisible: Boolean(rangeArt.foundry?.root?.visible),
          };
        },
        foundryPressPixels() {
          const root = rangeArt.foundry?.root;
          if (!root?.visible) throw new Error('Expected the live Foundry scene');
          const { x, z, w, d } = sim.foundry.lines[0].press;
          const halfX = w / 2 + 1, halfZ = d / 2 + 1;
          const view = new THREE.OrthographicCamera(-halfX, halfX, halfZ, -halfZ, .1, 100);
          view.position.set(x, 28, z);
          view.up.set(0, 0, -1);
          view.lookAt(x, 0, z);
          const size = 128;
          const target = new THREE.WebGLRenderTarget(size, size);
          const previous = renderer.getRenderTarget();
          const objects = [];
          const sample = () => {
            renderer.render(scene, view);
            const pixels = new Uint8Array(size * size * 4);
            renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
            return pixels;
          };
          try {
            scene.updateMatrixWorld(true);
            root.traverseVisible(object => {
              if (!object.isMesh) return;
              const geometry = object.geometry;
              if (!geometry.boundingBox) geometry.computeBoundingBox();
              const box = geometry.boundingBox.clone().applyMatrix4(object.matrixWorld);
              // Preserve the paving and flat floor markings for the comparison.
              if (box.max.y > .2 && box.max.y - box.min.y > .2) objects.push(object);
            });
            renderer.setRenderTarget(target);
            const live = sample();
            for (const object of objects) object.visible = false;
            const flat = sample();
            let changed = 0;
            for (let i = 0; i < live.length; i += 4) {
              if (pixelChange(live, flat, i) > 24) changed++;
            }
            return changed;
          } finally {
            for (const object of objects) object.visible = true;
            renderer.setRenderTarget(previous);
            target.dispose();
          }
        },
        foundryTargetSample(control, point) {
          const { site, foundry, p } = sim;
          const line = foundry.lines[0];
          const pad = line[control], isPlate = control === 'plate';
          const machine = isPlate ? line.press : line.pour;
          const place = spot => placeFoundryBody(p, spot);
          const advance = ready => foundryFramesUntil(ready, 'Foundry did not reach ' + point + ' for ' + control);
          let hudBottomBeforeHold;
          if (point === 'early hold') {
            // Leave the wave live but keep enemies from interfering with the controls.
            combat.spawn = Infinity;
            if (!isPlate) {
              place(line.gate);
              frame(); // Use the real gate to select the non-default outlet.
            }
            place(pad);
            // Read the camera's HUD boundary before the first hold frame, with the rig already on the pad.
            hudBottomBeforeHold = $('hud').getBoundingClientRect().bottom;
            advance(() => pad.progress >= .2);
          } else if (point === 'late hold') {
            advance(() => pad.progress >= .65);
          } else if (point === 'commit') {
            advance(() => machine.phase === 'warn');
          } else if (point === 'release') {
            place({ x: -site.halfX + 6, z: 0 });
            frame();
          } else if (point === 'late warning') {
            advance(() => machine.phase !== 'warn' || machine.progress >= .65);
          }
          const target = isPlate ? machine : line.channels[machine.phase === 'idle' ? line.route : machine.route];
          camera.updateMatrixWorld();
          const projectedX = [-1, 1].flatMap(x => [-1, 1].map(z => new THREE.Vector3(
            target.x + x * target.w / 2, 0, target.z + z * target.d / 2).project(camera).x));
          return {
            phase: machine.phase, pressing: pad.pressed, route: line.route, hudBottomBeforeHold,
            offscreen: projectedX.every(x => x > 1) || projectedX.every(x => x < -1),
          };
        },
        foundryOverlapSample(point) {
          const { valve, press, pour } = sim.foundry.lines[0];
          const ready = {
            'valve hold': () => valve.progress > 0,
            'both warnings': () => pour.phase === 'warn',
            'press expiry': () => press.phase !== 'warn',
            'outlet expiry': () => pour.phase !== 'warn',
          };
          foundryFramesUntil(ready[point], 'Expected Foundry ' + point);
          return [press.phase, pour.phase];
        },
        foundryArmCastingPress() {
          const press = sim.foundry.presses[2];
          const { plate } = sim.foundry.lines.find(line => line.press === press);
          combat.spawn = Infinity;
          placeFoundryBody(sim.p, plate);
          foundryFramesUntil(() => plate.progress >= .5, 'Expected 03A plate to charge');
          foundryFramesUntil(() => press.phase === 'warn', 'Expected Press 03 to warn', 1);
        },
        foundryWalkFromCastingPlate() {
          const { x, z } = sim.p;
          const time = sim.time;
          for (let i = 0; i < Math.round(.60 / STEP); i++) frame();
          return { dx: sim.p.x - x, dz: sim.p.z - z, elapsed: sim.time - time };
        },
        foundryCastingWarningCoverage() {
          const { x, z, w, d, phase } = sim.foundry.presses[2];
          const canvas = renderer.domElement.getBoundingClientRect();
          camera.updateMatrixWorld();
          const path = new Path2D();
          // Project the actual press strike footprint, including perspective, into CSS pixels.
          for (const [i, [sx, sz]] of [[-1, -1], [1, -1], [1, 1], [-1, 1]].entries()) {
            const p = new THREE.Vector3(x + sx * w / 2, .14, z + sz * d / 2).project(camera);
            if (Math.abs(p.z) >= 1) throw new Error('Press 03 footprint crosses the camera depth limit');
            path[i ? 'lineTo' : 'moveTo'](canvas.left + (1 + p.x) * canvas.width / 2,
              canvas.top + (1 - p.y) * canvas.height / 2);
          }
          path.closePath();
          const probe = document.createElement('canvas');
          probe.width = innerWidth;
          probe.height = innerHeight;
          const ctx = probe.getContext('2d');
          const rail = $('foundry-target');
          const cards = [...rail.children].map(card => card.getBoundingClientRect());
          let visible = 0, covered = 0;
          // Sample the portion on the canvas and below the permanent HUD, not the offscreen area.
          const top = Math.max(0, canvas.top, $('hud').getBoundingClientRect().bottom);
          for (let y = Math.ceil(top) + .5; y < Math.min(innerHeight, canvas.bottom); y++) {
            for (let x = Math.ceil(Math.max(0, canvas.left)) + .5; x < Math.min(innerWidth, canvas.right); x++) {
              if (!ctx.isPointInPath(path, x, y)) continue;
              visible++;
              if (cards.some(rect => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)) covered++;
            }
          }
          return { phase, visible, covered };
        },
        foundryStageStationaryValve() {
          placeFoundryBody(sim.p, sim.foundry.lines[0].valve);
          drawWorld(0); // Update the view without registering a valve hold yet.
        },
        foundryCameraFraming() {
          // Ordinary follow changes X/Z only. Height and projection capture the field fit.
          return {
            rig: [sim.p.x, sim.p.z],
            height: camera.position.y, projection: camera.projectionMatrix.toArray(),
            hudBottom: $('hud').getBoundingClientRect().bottom,
          };
        },
        foundryHandoff(owner) {
          const { plate, press } = sim.foundry.lines[0];
          foundryFramesUntil(() => plate.progress >= .85, 'Expected a nearly armed plate', 1);
          const p = sim.p, away = { x: plate.x, z: plate.z + 3 };
          combat.fire = combat.special = Infinity;
          const enemy = combatAddEnemy(combat.tuning, 'normal', plate.x, plate.z + 1);
          Object.assign(enemy, { phase: 'rest', timer: Infinity });
          if (owner === 'enemy') placeFoundryBody(p, away);

          // Run real simulation ticks before the next draw. Move the relevant
          // body away after commitment but before the renderer can sample it.
          let ticks = 0;
          while (press.phase === 'idle' && ticks < 11) {
            stepCombat(STEP);
            ticks++;
          }
          const atCommit = { rig: foundryOnPad(p, plate), enemy: foundryOnPad(enemy, plate) };
          if (owner === 'rig') placeFoundryBody(p, away);
          else placeFoundryBody(enemy, { x: plate.x - 3, z: plate.z });
          frame();
          return { ticks, atCommit, phase: press.phase, pressed: plate.pressed };
        },
        foundryHostileWarning(kind) {
          if (!rangeArt.foundry?.root?.visible) throw new Error('Expected live Foundry art');
          const { presses, lines } = sim.foundry;
          const press = presses[1], feed = lines.find(line => line.press === press);
          const molten = kind === 'molten';
          const machinery = molten ? press : feed.plate;
          const radius = molten ? 2.25 : 1.05, delay = molten ? 1.15 : .82;
          const geometry = molten ? { shape: 'disk', travel: 3.25, linger: true } : {};
          const time = sim.time;
          const measure = ({ x, z }) => {
            const strike = combatHostileTell(kind, x, z, radius, delay, null, geometry);
            sim.time = strike.start + delay / 2;
            try {
              const warned = fieldWarningPixels(x, z, radius + 1);
              // Remove only the hostile record. The real machinery, its own
              // markings, the camera, and the warning clock stay unchanged.
              sim.strikes.splice(sim.strikes.indexOf(strike), 1);
              const baseline = fieldWarningPixels(x, z, radius + 1);
              let changed = 0;
              for (let i = 0; i < warned.length; i += 4) {
                if (pixelChange(warned, baseline, i) > 24) changed++;
              }
              return changed;
            } finally {
              const index = sim.strikes.indexOf(strike);
              if (index >= 0) sim.strikes.splice(index, 1);
              sim.time = time;
            }
          };
          return { open: measure({ x: 0, z: 8 }), machinery: measure(machinery) };
        },
        locomotiveOverlayPixels() {
          Object.assign(sim.p, { x: 0, z: 0, vx: 0, vz: 0, inv: Infinity });
          if (!combatEnterBoss(combatBossById.get('locomotive'), () => false, 0)) {
            throw new Error('Expected to spawn The Locomotive');
          }
          const boss = sim.enemies.at(-1);
          Object.assign(boss, { x: -10, z: 0 });
          combatBossTell(boss);
          const legs = sim.strikes.filter(s => s.owner === boss && s.kind === 'charge-track' && s.ride);
          if (legs.length !== 2) throw new Error('Expected an outbound and a return charge');
          const midpoint = leg => {
            sim.time = leg.at + leg.travel / 2;
            if (combatStepBossHazard(leg, STEP)) throw new Error('The leg ended before the active sample');
            return fieldWarningPixels(leg.x, leg.z, 3.5, sample => {
              const overlay = rangeArt.hostileTells.filter(mesh => {
                const { mode, geometry } = mesh.material.uniforms;
                return mesh.visible && mode.value === 22 && geometry.value.x === 1 && geometry.value.z === 1;
              });
              if (!overlay.length || !rangeArt.hostileGuides.some(mesh => mesh.visible)) {
                throw new Error('Expected separate active charge and route meshes');
              }
              const shown = sample();
              // Leave the route guide, boss, and machinery untouched.
              for (const mesh of overlay) mesh.visible = false;
              try {
                const hidden = sample();
                let changed = 0;
                for (let i = 0; i < shown.length; i += 4) {
                  if (pixelChange(shown, hidden, i) > 24) changed++;
                }
                return changed;
              } finally {
                for (const mesh of overlay) mesh.visible = true;
              }
            });
          };
          const [outbound, returning] = legs;
          const outPixels = midpoint(outbound);
          sim.time = outbound.at + outbound.travel;
          if (!combatStepBossHazard(outbound, STEP)) throw new Error('Expected the outbound leg to finish');
          sim.strikes.splice(sim.strikes.indexOf(outbound), 1);
          return { outbound: outPixels, return: midpoint(returning) };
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
          const cleanPixels = fieldWarningPixels(x, z);
          scrapyardDamage(pile.bounds, pile.hp);
          const warned = fieldWarningPixels(x, z);
          // Omit only the live hazard records in the comparison render. The collapsed
          // pile, sparks, camera, and simulation time are the same in both samples.
          const records = hazards.splice(0);
          let unmarked;
          try {
            unmarked = fieldWarningPixels(x, z);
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
          const restored = fieldWarningPixels(x, z);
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
    async function check(name, behavior, launch = '#seed=1', viewport) {
      await t.test(name, async () => {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.stack ?? error.message));
        page.setDefaultTimeout(10_000);
        try {
          if (viewport) await page.setViewportSize(viewport);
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

    // isVisible() alone counts text fully clipped by a scrollport as visible.
    // Inspect line boxes and clipping ancestors without moving focus or scrolling.
    function fitsTextInView(element) {
      if (!element.checkVisibility()) return false;
      const inside = (rect, bounds, x = true, y = true) =>
        (!x || (rect.left >= bounds.left - 0.5 && rect.right <= bounds.right + 0.5)) &&
        (!y || (rect.top >= bounds.top - 0.5 && rect.bottom <= bounds.bottom + 0.5));
      const withinClips = (rect, node) => {
        if (!inside(rect, { left: 0, top: 0, right: innerWidth, bottom: innerHeight })) return false;
        for (; node; node = node.parentElement) {
          const { overflowX, overflowY } = getComputedStyle(node);
          if (overflowX === 'visible' && overflowY === 'visible') continue;
          const box = node.getBoundingClientRect();
          const left = box.left + node.clientLeft, top = box.top + node.clientTop;
          if (!inside(rect, { left, top, right: left + node.clientWidth, bottom: top + node.clientHeight },
            overflowX !== 'visible', overflowY !== 'visible')) return false;
        }
        return true;
      };
      if (element.matches('button, select') &&
          !withinClips(element.getBoundingClientRect(), element.parentElement)) return false;
      if (element.matches('select')) return true; // The native control paints its value, not the option DOM.
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = [...range.getClientRects()].filter(rect => rect.width && rect.height);
      return lines.length > 0 && lines.every(rect => withinClips(rect, element));
    }

    async function assertTextInView(locator, label) {
      assert.ok(await locator.isVisible(), `${label} is rendered`);
      assert.ok(await locator.evaluate(fitsTextInView), `${label} fits without viewport or ancestor clipping`);
    }

    await check('Space on the focused Garage button opens Garage instead of deploying', async ({ page, press }) => {
      await page.locator('#title #garage-open').focus();
      await press('Space');
      assert.ok(await page.locator('#garage[open]').isVisible(), 'Space activates the focused Garage button');
      assert.equal(await page.locator('#hud').isVisible(), false, 'Opening Garage does not deploy');
    });

    await check('Field focus after Help Back preserves the E, B, and G lab shortcuts', async ({ page, press, tick }) => {
      const picker = page.getByLabel('Field', { exact: true });
      await picker.selectOption('foundry');
      for (const [key, dialog] of [['e', '#engineering-bench'], ['b', '#research-dept'], ['g', '#garage']]) {
        await picker.focus();
        await press('Shift+Slash');
        await page.locator('#help.show').getByRole('button', { name: /^Back\b/i }).click();
        await tick();
        assert.ok(await picker.evaluate(select => select === document.activeElement), 'Help Back restores Field focus');
        await press(key);
        const modal = page.locator(`${dialog}[open]`);
        assert.ok(await modal.isVisible(), `${key.toUpperCase()} opens its lab dialog while Field is focused`);
        await press('Escape');
        assert.equal(await modal.isVisible(), false);
        assert.equal(await picker.inputValue(), 'foundry', 'Lab shortcuts do not change the selected Field');
      }
    });

    for (const viewport of [{ width: 560, height: 360 }, { width: 360, height: 640 }]) {
      await check(`compact lab shows the objective, Field, loadout, and actions together at ${viewport.width}x${viewport.height}`,
        async ({ page, tick, playing }) => {
          const title = page.locator('#title.show');
          const picker = title.getByLabel('Field', { exact: true });
          const objective = title.locator('#field-brief');
          const guidance = title.locator('#site-detail');
          const kit = title.locator('#kit-name');
          const targeting = title.locator('#kit-targeting');
          const protocol = title.locator('#lab-protocol');
          const nextKit = title.getByRole('button', { name: 'Next kit' });
          const deployButton = title.locator('#deploy');
          const text = async locator => (await locator.innerText()).trim();
          // Read geometry before any interaction can scroll a control into view.
          for (const [locator, label] of [
            [objective, 'Wave 3 objective'], [picker, 'Field selector'], [guidance, 'Field guidance'],
            [kit, 'Selected kit'], [targeting, 'Targeting'], [protocol, 'Protocol'],
            [deployButton, 'Deploy'], [title.locator('#engineer'), 'Engineer'],
            [title.locator('#garage-open'), 'Garage'], [title.locator('#research-button'), 'Research'],
          ]) await assertTextInView(locator, label);
          const objectiveText = await text(objective);
          assert.match(objectiveText, /\bwave\s+3\b/i);
          assert.match(objectiveText, /\bextract(?:ion)?\b/i);
          assert.match(objectiveText, /\b(?:continue|stay|overtime|keep fighting)\b/i);
          assert.equal(await picker.inputValue(), 'range');
          const rangeGuidance = await text(guidance);
          assert.match(rangeGuidance, /\b(?:test bay|fixed (?:view|camera))\b/i);
          const readLoadout = async () => Promise.all([text(kit), text(targeting), text(protocol)]);
          const initialLoadout = await readLoadout();
          assert.ok(initialLoadout.every(Boolean), 'Kit, targeting, and protocol show their current values');

          // The harness shares its browser profile between checks.
          const prefs = await page.evaluate(() => ['field', 'kit'].map(name => {
            const key = `omarchy-game:excessive-measures:${name}`;
            return [key, localStorage.getItem(key)];
          }));
          try {
            await picker.selectOption('foundry');
            const foundryGuidance = await text(guidance);
            assert.match(foundryGuidance, /\b(?:conveyors?|press(?:es)?|molten)\b/i);
            assert.notEqual(foundryGuidance, rangeGuidance);
            assert.deepEqual(await readLoadout(), initialLoadout, 'Changing Field leaves the loadout intact');

            await nextKit.click();
            const changedLoadout = await readLoadout();
            assert.notEqual(changedLoadout[0], initialLoadout[0], 'Next kit changes the selection');
            assert.equal(await picker.inputValue(), 'foundry', 'Changing kit leaves the Field selected');
            assert.equal(await text(guidance), foundryGuidance, 'Changing kit leaves Field guidance intact');

            await page.reload();
            assert.equal(await picker.inputValue(), 'range', 'Field is not saved until Deploy');
            assert.deepEqual(await readLoadout(), changedLoadout, 'Kit selection is already saved');
            await picker.selectOption('foundry');
            await deployButton.click();
            await tick();
            await playing('Deploy starts combat with the chosen Field');
            assert.equal(await page.evaluate(() => window.debriefTest.siteName()), 'The Foundry');
            await page.reload();
            assert.equal(await picker.inputValue(), 'foundry', 'Deploy saves the Field');
            assert.equal(await text(guidance), foundryGuidance);
            assert.deepEqual(await readLoadout(), changedLoadout, 'Deploy preserves the saved loadout');
          } finally {
            await page.evaluate(entries => {
              for (const [key, value] of entries) {
                if (value === null) localStorage.removeItem(key);
                else localStorage.setItem(key, value);
              }
            }, prefs);
          }
        }, '', viewport);
    }

    await check('the title canvas is inert while explicit Deploy still starts combat', async ({ page, tick, playing }) => {
      const point = await page.locator('body > canvas').evaluate(canvas => {
        const box = canvas.getBoundingClientRect();
        for (let y = 12; y < box.bottom; y += 24) for (let x = 12; x < box.right; x += 24) {
          if (document.elementFromPoint(x, y) === canvas) return { x, y };
        }
        return null;
      });
      assert.ok(point, 'There is exposed canvas to click');
      await page.mouse.click(point.x, point.y);
      await tick();
      assert.ok(await page.locator('#title.show').isVisible(), 'A canvas click must not deploy');
      await page.locator('#deploy').click();
      await tick();
      await playing('Explicit Deploy still starts combat');
    });

    for (const screen of ['title', 'debrief']) {
      await check(`P stays on the ${screen} while Escape leaves for the launcher`, async ({ page, deploy, lose, press }) => {
        const launcher = `${gameUrl}?test=launcher`;
        const game = `${gameUrl}?test=leave#seed=1`;
        await page.goto(launcher);
        await page.goto(game);
        if (screen === 'debrief') {
          await deploy();
          await lose();
        }
        const leftOnP = page.waitForURL(launcher, { timeout: 400 }).then(() => true, () => false);
        await press('p');
        assert.equal(await leftOnP, false, 'P must not navigate back');
        assert.ok(await page.locator(screen === 'title' ? '#title.show' : '#over.show').isVisible());
        // Run the manual frame after the game's keydown listener on the old page.
        // A separate tick after pressing Escape can race with history navigation.
        await page.evaluate(() => {
          window.addEventListener('keydown', event => {
            if (event.code === 'Escape') window.debriefTest.frame();
          }, { once: true });
        });
        await Promise.all([page.waitForURL(launcher), page.keyboard.press('Escape')]);
      });
    }

    await check('compact Pause shows active Narrows guidance in Help and Back preserves the pending choice', async ({ page, deploy, press, tick }) => {
      await page.setViewportSize({ width: 560, height: 360 });
      await page.getByLabel('Field', { exact: true }).selectOption('narrows');
      await deploy();
      assert.equal(await page.evaluate(() => window.debriefTest.siteName()), 'The Narrows');
      await page.evaluate(() => window.debriefTest.offer());
      const offer = page.locator('#field-auth');
      assert.ok(await offer.isVisible());
      const choices = () => offer.getByRole('button').allTextContents();
      const before = await choices();
      assert.ok(before.length > 1);
      const choice = offer.locator('#field-choices button').first();
      const pause = page.locator('#paused.show');
      const details = pause.locator('#paused-details');
      const resume = pause.getByRole('button', { name: /^Resume\b/i });
      const controls = pause.getByRole('button', { name: /^Controls\b/i });
      const help = page.locator('#help.show');
      for (const viewport of [{ width: 560, height: 360 }, { width: 400, height: 320 }]) {
        const size = `${viewport.width}×${viewport.height}`;
        await page.setViewportSize(viewport);
        await choice.focus();
        await press('p');
        if (viewport.width === 560) {
          for (const button of [resume, controls]) {
            const box = await button.boundingBox();
            assert.ok(box && box.x >= 0 && box.y >= 0 &&
              box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
              'Pause actions are reachable without scrolling at compact height');
          }
        }
        const pauseScroll = await details.evaluate(element => {
          element.scrollTop = element.scrollHeight;
          return element.scrollTop;
        });
        assert.ok(pauseScroll > 0, 'The active Field has enough Pause details to scroll');
        await controls.click();
        await tick();

        // Check the actual active tip on entry, not a mention in the general reference.
        const site = help.locator('#help-site');
        const advice = help.locator('#help-site-advice');
        assert.match(await site.innerText(), /\bThe Narrows\b/i);
        assert.match(await advice.innerText(),
          /(?=.*\b(?:rock|ridges?|sandstone|cover)\b)(?=.*\b(?:direct fire|line of sight|mortars?|artillery|orbitals?)\b)/i);
        await assertTextInView(site, `Active field heading on Help entry at ${size}`);
        await assertTextInView(advice, `Every line of Narrows advice on Help entry at ${size}`);
        await assertVisibleMatch(help, /\bWASD\b/i, `Movement keys at ${size}`);
        await assertVisibleMatch(help, /\bdash\b/i, `Dash guidance at ${size}`);
        await assertVisibleMatch(help, /\bspace\b/i, `Dash key at ${size}`);

        await help.getByRole('button', { name: /^Back\b/i }).click();
        await tick();
        assert.ok(await pause.isVisible(), 'Help Back returns to Pause');
        assert.ok(await controls.evaluate(element => element === document.activeElement), 'Back restores focus to Controls');
        assert.ok(Math.abs(await details.evaluate(element => element.scrollTop) - pauseScroll) <= 1,
          'Back preserves the paused details scroll position');
        await resume.click();
        await tick();
        assert.ok(await offer.isVisible(), 'Resume returns to the pending choice');
        assert.deepEqual(await choices(), before, 'The pending choices and their order are unchanged');
        assert.ok(await choice.evaluate(element => element === document.activeElement), 'Resume restores the original choice focus');
      }
    });

    const compactAuthorization = { width: 560, height: 360 };
    const stageFieldChoice = (page, fixture = {}) =>
      page.evaluate(fixture => window.debriefTest.stageFieldChoice(fixture), fixture);
    const fieldChoiceState = page => page.evaluate(() => window.debriefTest.fieldChoiceState());
    const authorization = page => page.locator('#field-auth');
    const fieldAction = (offer, key) => offer.locator(`button[aria-keyshortcuts="${key}"]`);
    async function assertNextWave(offer, wave) {
      assert.match(await fieldAction(offer, 'C').innerText(), new RegExp(`\\bwave\\s+0?${wave}\\b`, 'i'),
        'Continue names the next wave');
    }

    async function assertInitialEffects(offer) {
      const effects = offer.locator('#field-choices .field-effect');
      assert.equal(await effects.count(), 3, 'The fixture presents three effects');
      const clipped = await Promise.all((await effects.all()).map(async effect =>
        await effect.evaluate(fitsTextInView) ? null : await effect.textContent()));
      assert.deepEqual(clipped.filter(text => text !== null), [],
        'All three full effects fit on entry without focusing a card or scrolling');
    }

    await check('compact authorization compares all three effects, hull, and new versus upgraded run slots',
      async ({ page, deploy, press, tick, lose }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await deploy();
        const offer = authorization(page);
        const rations = offer.locator('#field-choices').getByRole('button', { name: /Emergency Rations/i });
        const newSlot = /\+\s*1\s+slot\b|\b(?:new slot|(?:uses?|fills?|takes?|occupies?|adds?) (?:a|one|1) slot)\b/i;
        const sameSlot = /\+\s*0\s+slot\b|\b(?:(?:same|existing) slot|no (?:new |extra |additional )?slot|slots? unchanged)\b/i;
        const runOnly = /\b(?:this (?:test|run|deployment) only|run[- ]only|only (?:for |in )?this (?:test|run|deployment))\b/i;
        const showRations = async (wave, hull) => {
          await stageFieldChoice(page, { includeRations: true, hull });
          assert.equal(Number(await offer.locator('#field-completed-wave').innerText()), wave);
          await assertInitialEffects(offer); // Before any interaction can scroll the offer.
          const text = await offer.innerText();
          assert.match(text, new RegExp(`\\b${hull}\\s*(?:/|of)\\s*6\\b`), 'Shows current and maximum hull');
          assert.match(text, /\bhull\b/i);
          assert.match(text, runOnly, 'Slots are for this run only');
          await assertNextWave(offer, wave + 1);
        };

        await showRations(1, 2);
        assert.match(await rations.innerText(), newSlot, 'Installing adds a slot');
        const before = await fieldChoiceState(page);
        await press('x');
        assert.ok(await offer.isVisible(), 'Extraction is unavailable before Wave 3');
        assert.deepEqual(await fieldChoiceState(page), before, 'Inspecting the offer does not heal or advance combat');
        const key = await rations.getAttribute('aria-keyshortcuts');
        assert.match(key ?? '', /^[1-3]$/, 'The offered repair keeps a numbered shortcut');
        await press(key);
        assert.equal(await offer.isVisible(), false);
        assert.deepEqual(await fieldChoiceState(page), { ...before, wave: 2, hull: 3, mods: [['repair', 1]] },
          'A numbered choice installs once, heals immediately, and starts the next wave');

        await stageFieldChoice(page);
        await press('c');
        assert.deepEqual(await fieldChoiceState(page), { ...before, wave: 3, hull: 3, mods: [['repair', 1]] },
          'C advances without using a slot or changing a rank');
        await showRations(3, 4);
        assert.ok(await fieldAction(offer, 'X').isVisible(), 'The second compact sample is the extraction offer');
        assert.match(await rations.innerText(), sameSlot, 'Ranking up keeps the same slot');
        assert.match(await rations.locator('.field-effect').innerText(), /\b65\b[^\d]+\b60\b/,
          'The rank-up effect compares the old and new defeats required for a repair');
        await rations.click();
        await tick();
        assert.equal(await offer.isVisible(), false);
        assert.deepEqual(await fieldChoiceState(page), { ...before, wave: 4, hull: 5, mods: [['repair', 2]] },
          'Selecting a rank-up at extraction still heals and immediately starts Wave 4 without adding a slot');
        await lose();
        assert.match(await page.locator('#parts-breakdown').innerText(), /\bextraction\s+\+\s*0\b/i);
        await page.locator('#retry').click();
        await tick();
        assert.deepEqual((await fieldChoiceState(page)).mods, [], 'Retry cannot carry forward a run-only experiment');
      }, '#seed=1', compactAuthorization);

    await check('tiny authorization keeps its scroll through Pause and opens the next offer at its heading',
      async ({ page, deploy, press }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await deploy();
        const offer = authorization(page);
        const sheet = offer.locator('.field-sheet');
        const heading = offer.locator('#field-heading');
        const scrollTop = () => sheet.evaluate(element => element.scrollTop);
        await stageFieldChoice(page);

        // Keyboard navigation to the footer must scroll the actual sheet.
        await press('Shift+Tab');
        const down = await scrollTop();
        assert.ok(down > 1, 'The tiny offer scrolls to reach its actions');
        await press('p');
        assert.ok(await page.locator('#paused.show').isVisible());
        await press('p');
        assert.ok(await offer.isVisible());
        assert.ok(Math.abs(await scrollTop() - down) <= 1, 'Resuming the pending offer preserves the scroll position');

        await press('c');
        assert.equal(await offer.isVisible(), false, 'Continue dismisses the original offer');
        await stageFieldChoice(page);
        assert.equal(Number(await offer.locator('#field-completed-wave').innerText()), 2);
        assert.ok(await heading.evaluate(element => element === document.activeElement), 'The new heading receives focus');
        assert.ok(await heading.evaluate(element => {
          const sheet = element.closest('.field-sheet').getBoundingClientRect();
          const heading = element.getBoundingClientRect();
          return heading.top >= sheet.top && heading.bottom <= sheet.bottom;
        }), 'The focused heading is back inside the scrollport without further input');
      }, '#seed=1', { width: 320, height: 180 });

    for (const tab of ['build', 'catalog']) for (const exit of ['Close', 'Escape']) {
      await check(`dirty Bench ${tab} on ${exit} offers Keep editing or Discard`, async ({ page, press, tick }) => {
        const bench = page.locator('#engineering-bench');
        const open = async () => { await page.locator('#engineer').click(); await tick(); };
        const leave = async () => {
          if (exit === 'Escape') await press('Escape');
          else { await bench.locator('#bench-close').click(); await tick(); }
        };
        const name = bench.locator('#bench-name');
        await open();
        await name.fill('Unfiled prototype');
        if (tab === 'catalog') await bench.locator('#bench-catalog-toggle').click();
        await leave();
        assert.ok(await bench.isVisible(), 'A dirty exit keeps the Bench open for confirmation');
        await bench.getByRole('button', { name: /^Keep editing$/i }).click();
        if (tab === 'catalog') assert.ok(await bench.locator('#bench-catalog').isVisible(), 'Keep editing returns to the catalog');
        await bench.locator('#bench-build-toggle').click();
        assert.equal(await name.inputValue(), 'Unfiled prototype');
        if (tab === 'catalog') await bench.locator('#bench-catalog-toggle').click();
        await leave();
        await bench.getByRole('button', { name: /^Discard\b/i }).click();
        assert.equal(await bench.isVisible(), false);
        await open();
        await bench.locator('#bench-build-toggle').click();
        assert.equal(await name.inputValue(), '', 'Reopening does not restore a discarded draft');
        await leave();
        assert.equal(await bench.isVisible(), false, 'A clean exit needs no confirmation');
      });
    }

    await check('Escape backs out of Bench replacement without losing the draft', async ({ page, press, tick }) => {
      const bench = page.locator('#engineering-bench');
      const open = async () => { await page.locator('#engineer').click(); await tick(); };
      const name = bench.locator('#bench-name');
      await open();
      await name.fill('Stored prototype');
      await bench.locator('#bench-destination').selectOption('0');
      await bench.locator('#bench-save').click();
      await tick();
      assert.equal(await bench.isVisible(), false, 'Saving the first prototype closes the Bench');
      await press('ArrowLeft'); // Start a new draft from a preset, not the saved slot being replaced.
      await open();
      await name.fill('Replacement draft');
      await bench.locator('#bench-destination').selectOption('0');
      await bench.locator('#bench-save').click();
      const confirmation = bench.locator('#bench-confirm');
      assert.ok(await confirmation.isVisible(), 'An occupied slot prompts before replacing');
      assert.match(await confirmation.innerText(), /^Replace\b/i);
      await press('Escape');
      assert.ok(await bench.isVisible(), 'Escape closes only the innermost confirmation');
      assert.equal(await confirmation.isVisible(), false);
      assert.equal(await name.inputValue(), 'Replacement draft');
    });

    const compactBench = { width: 560, height: 360 };
    const alpha = { name: 'Test Alpha', weapon: 0, payload: 'pool', reaction: 'blast', targeting: 'proximity' };
    // Legacy form makes an unintended save detectable even if the editor values are unchanged.
    const beta = { name: 'Test Beta', weapon: 1, trail: true, arc: true };
    const gamma = { ...alpha, name: 'Test Gamma', payload: 'trail' };
    function checkBench(name, { slots, selected = 2, wallet, viewport }, behavior) {
      return check(name, async test => {
        const { page, tick } = test;
        const bench = page.locator('#engineering-bench');
        const original = await page.evaluate(() => ['custom-kits', 'kit', 'procurement'].map(name => {
          const key = `omarchy-game:excessive-measures:${name}`;
          return [key, localStorage.getItem(key)];
        }));
        const read = name => page.evaluate(name => localStorage.getItem(`omarchy-game:excessive-measures:${name}`), name);
        const open = async () => {
          await page.locator('#engineer').click();
          await tick();
          assert.ok(await bench.isVisible(), 'Engineer opens the Bench');
        };
        const catalog = await page.evaluate(() => window.debriefTest.catalogPrices());
        try {
          const values = [slots, selected, wallet ? wallet(catalog) : { credits: 0, owned: [] }];
          await page.evaluate(entries => {
            for (const [key, value] of entries) localStorage.setItem(key, JSON.stringify(value));
          }, original.map(([key], index) => [key, values[index]]));
          await page.reload();
          await behavior({ ...test, bench, open, read, catalog });
        } finally {
          // check() shares a browser profile with the rest of this suite.
          await page.evaluate(entries => {
            for (const [key, value] of entries) {
              if (value === null) localStorage.removeItem(key);
              else localStorage.setItem(key, value);
            }
          }, original);
        }
      }, '', viewport);
    }

    async function withRejectedWrites(page, names, behavior) {
      const writeFault = await page.evaluateHandle(names => {
        const blocked = new Set(names.map(name => `omarchy-game:excessive-measures:${name}`));
        const prototype = Storage.prototype;
        const original = Object.getOwnPropertyDescriptor(prototype, 'setItem');
        let rejected = 0;
        Object.defineProperty(prototype, 'setItem', {
          ...original,
          value(key, value) {
            if (this === localStorage && blocked.has(key)) {
              rejected++;
              throw new DOMException('Test fixture: storage write rejected', 'QuotaExceededError');
            }
            return original.value.call(this, key, value);
          },
        });
        return { rejected: () => rejected, restore: () => Object.defineProperty(prototype, 'setItem', original) };
      }, names);
      try {
        await behavior(() => writeFault.evaluate(fault => fault.rejected()));
      } finally {
        await writeFault.evaluate(fault => { fault.restore(); });
        await writeFault.dispose();
      }
    }

    await checkBench('editing an unchanged saved build is separate from selecting it for the next test', {
      slots: [alpha, beta, null],
    }, async ({ page, bench, open, read, press }) => {
      const name = bench.locator('#bench-name');
      const titleKit = page.locator('#kit-name');
      const slot = index => bench.locator(`[data-bench-slot="${index}"]`);
      const editBeta = bench.getByRole('button', { name: /(?=.*Test Beta)(?=.*Edit saved kit)/i });
      const originalRack = await read('custom-kits');
      assert.equal(await titleKit.innerText(), alpha.name);

      await open();
      await editBeta.click();
      assert.equal(await name.inputValue(), beta.name);
      assert.match(await slot(1).innerText(), /\bEditing\b/i);
      assert.doesNotMatch(await slot(1).innerText(), /\bSelected for next test\b/i);
      assert.match(await slot(0).innerText(), /\bSelected for next test\b/i);
      await press('Escape');
      assert.equal(await bench.isVisible(), false, 'Opening another saved build does not dirty it');
      assert.equal(await titleKit.innerText(), alpha.name, 'Editing a different slot did not select it');
      assert.equal(await read('custom-kits'), originalRack);

      await open();
      await editBeta.click();
      await bench.getByRole('button', { name: /^Select for next test$/i }).click();
      if (await bench.isVisible()) await press('Escape');
      assert.equal(await bench.isVisible(), false, 'Selection needed no save, replacement, or discard confirmation');
      assert.equal(await titleKit.innerText(), beta.name);
      assert.equal(await read('custom-kits'), originalRack, 'Selecting a saved build does not rewrite the rack');
      await page.reload();
      assert.equal(await titleKit.innerText(), beta.name, 'The explicitly selected slot survives reload');
      assert.match(await page.locator('#kit-detail').innerText(), /\bFire trail\b/i, 'The selected recipe is unchanged');
    });

    await checkBench('rejecting the kit preference write leaves the prior selection and reports the failure', {
      slots: [alpha, beta, null],
    }, async ({ page, bench, open, read }) => {
      const prior = await read('kit');
      const originalRack = await read('custom-kits');
      await open();
      await bench.getByRole('button', { name: /(?=.*Test Beta)(?=.*Edit saved kit)/i }).click();
      await withRejectedWrites(page, ['kit'], async rejected => {
        await bench.getByRole('button', { name: /^Select for next test$/i }).click();
        assert.ok(await rejected() > 0, 'The storage fault intercepted selection');
        assert.ok(await bench.isVisible(), 'Failed selection does not close the Bench');
        const error = bench.getByRole('status').filter({
          hasText: /could not|couldn['’]t|unable|not saved|not persisted|failed/i,
        });
        assert.ok(await error.first().isVisible(), 'The Bench explains that selection could not be saved');
        assert.equal(await bench.locator('#bench-name').inputValue(), beta.name, 'The candidate remains open');
        assert.equal(await bench.locator('#bench-next').textContent(), alpha.name);
        assert.equal(await page.locator('#kit-name').textContent(), alpha.name, 'The active next-test kit is unchanged');
        assert.equal(await read('kit'), prior, 'The prior persisted selection is intact');
        assert.equal(await read('custom-kits'), originalRack, 'The stored builds are not rewritten');
      });
    });

    await checkBench('retrying a new prototype after storage recovers saves and selects its recipe across reload', {
      slots: [alpha, beta, null],
    }, async ({ page, bench, open, read }) => {
      const prior = await read('kit');
      const originalRack = await read('custom-kits');
      const name = bench.locator('#bench-name');
      const weapon = bench.locator('select[name="weapon"]');
      const payload = bench.locator('select[name="payload"]');
      const reaction = bench.locator('select[name="reaction"]');
      const save = bench.locator('#bench-save');
      const recipeName = 'Test recovered prototype';
      await open();
      await name.fill(recipeName);
      await weapon.selectOption('1');
      await payload.selectOption('trail');
      await reaction.selectOption('arc');
      await bench.locator('#bench-destination').selectOption('2');

      await withRejectedWrites(page, ['custom-kits', 'kit'], async rejected => {
        await save.click();
        assert.ok(await rejected() > 0, 'The save hit the storage fault');
        assert.equal(await read('custom-kits'), originalRack);
        assert.equal(await read('kit'), prior);
        assert.ok(await bench.isVisible(), 'The failed save leaves the Bench open for retry');
        assert.equal(await name.inputValue(), recipeName, 'The player need not re-enter the draft');
      });

      await save.click();
      await page.reload();
      assert.equal(await page.locator('#kit-name').textContent(), recipeName, 'Reload selects the newly saved prototype');
      await open();
      assert.equal(await name.inputValue(), recipeName);
      assert.deepEqual(await Promise.all([weapon.inputValue(), payload.inputValue(), reaction.inputValue()]),
        ['1', 'trail', 'arc'], 'Reload restores the fitted parts of the selected recipe');
    });

    await checkBench('retrying selection after a partial save does not rewrite the persisted rack', {
      slots: [alpha, beta, null],
    }, async ({ page, bench, open, read }) => {
      const prior = await read('kit');
      const recipe = { ...alpha, name: 'Test saved before selection', payload: 'trail' };
      const save = bench.locator('#bench-save');
      await open();
      await bench.locator('#bench-name').fill(recipe.name);
      await bench.locator('select[name="payload"]').selectOption(recipe.payload);
      await bench.locator('#bench-destination').selectOption('2');

      await withRejectedWrites(page, ['kit'], async rejected => {
        await save.click();
        assert.ok(await rejected() > 0, 'Selection encountered the storage fault');
        assert.deepEqual(JSON.parse(await read('custom-kits'))[2], recipe, 'The recipe was saved despite the selection failure');
        assert.equal(await read('kit'), prior);
        assert.equal(await page.locator('#kit-name').textContent(), alpha.name);
        assert.ok(await bench.isVisible(), 'The Bench stays open to retry selection');
      });

      const persistedRack = await read('custom-kits');
      await withRejectedWrites(page, ['custom-kits'], async rejected => {
        await bench.getByRole('button', { name: /^Select for next test$/i }).click();
        assert.equal(await rejected(), 0, 'Retry must not even attempt to rewrite the saved rack');
        assert.equal(await read('custom-kits'), persistedRack);
      });
      await page.reload();
      assert.equal(await page.locator('#kit-name').textContent(), recipe.name, 'Retried selection survives reload');
    });

    await checkBench('requesting an unavailable saved build disarms a pending discard and edit', {
      // A valid saved Cryo Fan recipe can outlive a restore of the procurement record without that part.
      slots: [alpha, beta, { ...gamma, payload: 'cryo' }],
    }, async ({ bench, open, read, press }) => {
      const originalRack = await read('custom-kits');
      const name = bench.locator('#bench-name');
      const payload = bench.locator('select[name="payload"]');
      const confirmation = bench.locator('#bench-confirm');
      const draft = 'Keep this test draft';
      await open();
      await payload.selectOption('trail');
      await name.fill(draft);
      await bench.getByRole('button', { name: /(?=.*Test Beta)(?=.*Edit saved kit)/i }).click();
      assert.ok(await confirmation.isVisible(), 'The request to edit the available build arms a confirmation');
      assert.match(await confirmation.innerText(), /^Discard & edit$/i);

      await bench.getByRole('button', { name: /(?=.*Test Gamma)(?=.*part unavailable)/i }).click();
      const status = bench.locator('#bench-status');
      assert.ok(await status.isVisible(), 'The unavailable request has visible feedback');
      assert.match(await status.innerText(), /unavailable/i);
      assert.equal(await confirmation.isVisible(), false, 'The previous discard-and-edit action is no longer offered');
      assert.equal(await name.inputValue(), draft);
      assert.equal(await payload.inputValue(), 'trail');
      assert.equal(await read('custom-kits'), originalRack);

      await press('Escape');
      const discard = bench.getByRole('button', { name: /^Discard & close$/i });
      assert.ok(await discard.isVisible(), 'Escape reaches the dirty exit guard, not a leftover edit confirmation');
      await bench.getByRole('button', { name: /^Keep editing$/i }).click();
      assert.equal(await name.inputValue(), draft, 'Keeping the dirty draft preserves the pending changes');
    });

    await checkBench('discard and edit preserves the draft if the target loses part ownership during review', {
      slots: [alpha, { ...gamma, payload: 'cryo' }, null],
      wallet: () => ({ credits: 0, owned: ['cryo-fan'] }),
    }, async ({ page, bench, open, read }) => {
      const originalRack = await read('custom-kits');
      const name = bench.locator('#bench-name');
      const payload = bench.locator('select[name="payload"]');
      const confirm = bench.getByRole('button', { name: /^Discard & edit$/i });
      const draft = 'Keep this test draft';
      await open();
      await name.fill(draft);
      await payload.selectOption('trail');
      await bench.getByRole('button', { name: /(?=.*Test Gamma)(?=.*Edit saved kit)/i }).click();
      assert.ok(await confirm.isVisible(), 'The initially available recipe can be requested for editing');

      // Change the wallet from another document so Chromium delivers a real storage event.
      const writer = await page.context().newPage();
      try {
        await writer.goto(page.url());
        await writer.evaluate(() => {
          localStorage.setItem('omarchy-game:excessive-measures:procurement', JSON.stringify({ credits: 0, owned: [] }));
        });
        await bench.getByRole('button', { name: /(?=.*Test Gamma)(?=.*part unavailable)/i }).waitFor({ state: 'visible' });
      } finally {
        await writer.close();
      }

      await confirm.click();
      const status = bench.locator('#bench-status');
      assert.ok(await status.isVisible(), 'The failed edit reports the changed availability');
      assert.match(await status.innerText(), /unavailable|(?:no longer|not) (?:owned|available)/i);
      assert.equal(await name.inputValue(), draft, 'Confirming the stale request does not discard the draft');
      assert.equal(await payload.inputValue(), 'trail', 'The unavailable recipe was not loaded');
      assert.equal(await read('custom-kits'), originalRack);
    });

    await checkBench('a stock draft with a full rack needs a destination and names the replacement before review', {
      slots: [alpha, beta, gamma], selected: 0,
    }, async ({ page, bench, open, read, press }) => {
      const titleKit = page.locator('#kit-name');
      const preset = await titleKit.innerText();
      const originalRack = await read('custom-kits');
      const destination = bench.locator('#bench-destination');
      const name = bench.locator('#bench-name');
      const save = bench.locator('#bench-save');
      const confirmation = bench.locator('#bench-confirm');
      const replacement = 'Test replacement';

      await open();
      await name.fill(replacement);
      assert.ok(!['0', '1', '2'].includes(await destination.inputValue()), 'No occupied destination is preselected');
      await press('Enter');
      assert.ok(await bench.isVisible(), 'An implicit save without a destination cannot close the Bench');
      assert.equal(await confirmation.isVisible(), false, 'An implicit save cannot even propose a replacement');
      assert.equal(await read('custom-kits'), originalRack);

      await destination.selectOption('1');
      assert.match(await save.innerText(), /\bTest Beta\b/i, 'The save action itself names the occupied destination');
      assert.equal(await confirmation.isVisible(), false);
      await save.click();
      assert.ok(await confirmation.isVisible(), 'The named replacement still requires confirmation');
      const replacementReview = await bench.locator('#bench-status').innerText();
      assert.match(replacementReview, /\bSlot 0?2\b/i, 'Review identifies the destination slot');
      assert.match(replacementReview, /\bTest Beta\b/i, 'Review identifies the build being replaced');
      assert.match(replacementReview, /\bTest replacement\b/i, 'Review identifies the incoming build');
      assert.equal(await read('custom-kits'), originalRack, 'Review does not write any slot');
      assert.equal(await titleKit.textContent(), preset, 'Review leaves the stock kit selected');

      await confirmation.click();
      assert.equal(await bench.isVisible(), false);
      assert.equal(await titleKit.innerText(), replacement);
      const [first, replaced, third] = JSON.parse(await read('custom-kits'));
      assert.equal(replaced.name, replacement);
      assert.deepEqual([first, third], [alpha, gamma], 'Confirmation leaves the other slots intact');
    });

    await checkBench('compact catalog filters affordability and reports permanent purchase separately from fitting a draft', {
      slots: [alpha, beta, null],
      wallet: catalog => ({ credits: catalog.find(part => part.id === 'cryo-fan').price, owned: ['bank-shot'] }),
      viewport: compactBench,
    }, async ({ page, bench, open, read, catalog, press }) => {
      const showCatalog = () => bench.locator('#bench-catalog-toggle').click();
      const parts = bench.locator('#bench-catalog');
      const owned = bench.getByRole('button', { name: /^Owned$/i });
      const affordable = bench.getByRole('button', { name: /^Affordable$/i });
      const rows = parts.getByRole('article');
      const cryo = parts.getByRole('article', { name: 'Cryo Fan' });
      const payload = bench.locator('select[name="payload"]');
      const balance = catalog.find(part => part.id === 'cryo-fan').price;
      const affordableNames = catalog.filter(part => part.id !== 'bank-shot' && part.price <= balance)
        .map(part => part.name).sort();
      const originalRack = await read('custom-kits');
      const rowNames = async () => (await rows.getByRole('heading').allTextContents()).sort();

      await open();
      await payload.selectOption('trail'); // Compare against the draft, not the selected build's Fire pools.
      await showCatalog();
      await owned.click();
      assert.deepEqual(await rowNames(), ['Bank Shot'], 'Owned excludes unpurchased parts');
      await affordable.click();
      assert.deepEqual(await rowNames(), affordableNames, 'Affordable excludes owned and over-budget parts');
      const review = cryo.getByRole('button', { name: /Review purchase/i });
      assert.ok(await review.isEnabled(), 'A part priced at the whole balance is affordable');
      await review.click();
      const comparison = `${await cryo.innerText()}\n${await bench.locator('#catalog-confirm-text').innerText()}`;
      assert.match(comparison, /\bFire trail\b/i, 'Cryo Fan shows the currently fitted draft payload before purchase');
      await bench.getByRole('button', { name: /Buy Cryo Fan/i }).click();

      const feedback = bench.getByText(/Cryo Fan.*purchased|purchased.*Cryo Fan/i);
      await feedback.waitFor({ state: 'visible' });
      assert.ok(await feedback.evaluate(element => {
        // Playwright considers offscreen elements visible; check the actual text against its clipping ancestors.
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = [...range.getClientRects()].filter(rect => rect.width && rect.height);
        return lines.length > 0 && lines.every(rect => {
          if (rect.top < -1 || rect.bottom > innerHeight + 1 || rect.left < -1 || rect.right > innerWidth + 1) return false;
          for (let parent = element; parent; parent = parent.parentElement) {
            const { overflowX, overflowY } = getComputedStyle(parent);
            const bounds = parent.getBoundingClientRect();
            const top = bounds.top + parent.clientTop, left = bounds.left + parent.clientLeft;
            if (overflowY !== 'visible' && (rect.top < top - 1 || rect.bottom > top + parent.clientHeight + 1)) return false;
            if (overflowX !== 'visible' && (rect.left < left - 1 || rect.right > left + parent.clientWidth + 1)) return false;
          }
          return true;
        });
      }), 'Purchase feedback is readable immediately, without scrolling');
      const purchased = JSON.parse(await read('procurement'));
      assert.equal(purchased.credits, 0);
      assert.deepEqual(purchased.owned.sort(), ['bank-shot', 'cryo-fan']);
      assert.equal(await payload.inputValue(), 'trail', 'Buying a part does not also fit it');

      if (!(await cryo.isVisible())) await owned.click();
      await cryo.getByRole('button', { name: /^Fit\b/i }).click();
      assert.equal(await payload.inputValue(), 'cryo', 'Fit changes the editor draft');
      assert.equal(await read('custom-kits'), originalRack, 'Fit does not update the saved build');
      assert.doesNotMatch(await page.locator('#kit-detail').textContent(), /Cryo Fan/i, 'Fit does not change next-test equipment');

      await press('Escape');
      await bench.getByRole('button', { name: /^Discard\b/i }).click();
      await page.reload();
      await open();
      assert.equal(await payload.inputValue(), alpha.payload, 'The unsaved fitting was discarded');
      await showCatalog();
      if (!(await cryo.isVisible())) await owned.click();
      assert.ok(await cryo.getByRole('button', { name: /^Fit\b/i }).isVisible(), 'The part remains owned after discarding the draft and reloading');
    });

    await checkBench('held NumpadEnter on Buy cannot activate the newly focused Fit to draft', {
      slots: [alpha, null, null],
      wallet: catalog => ({ credits: catalog.find(part => part.id === 'cryo-fan').price, owned: [] }),
    }, async ({ page, bench, open, read }) => {
      const parts = bench.locator('#bench-catalog');
      const payload = bench.locator('select[name="payload"]');
      const fit = bench.locator('#catalog-fit-purchased');
      await open();
      await bench.locator('#bench-catalog-toggle').click();
      await parts.getByRole('article', { name: 'Cryo Fan' })
        .getByRole('button', { name: /Review purchase/i }).click();
      await bench.getByRole('button', { name: /Buy Cryo Fan/i }).focus();

      const key = 'NumpadEnter';
      try {
        await page.keyboard.down(key);
        await fit.waitFor({ state: 'visible' });
        assert.ok(await fit.evaluate(button => button === document.activeElement), 'A successful purchase focuses Fit');
        assert.deepEqual(JSON.parse(await read('procurement')), { credits: 0, owned: ['cryo-fan'] });
        await page.keyboard.down(key); // Repeated trusted keydown, with native button activation if not suppressed.
        assert.ok(await parts.isVisible(), 'Holding Buy does not switch to the build editor');
        assert.equal(await payload.inputValue(), alpha.payload, 'The repeat must not fit the purchased part');
      } finally {
        await page.keyboard.up(key);
      }
      assert.equal(await payload.inputValue(), alpha.payload, 'Releasing the key does not fit the part either');
      await page.keyboard.press(key);
      assert.equal(await payload.inputValue(), 'cryo', 'A fresh press on Fit still works');
    });

    await checkBench('compact Bench restores independent Build and Catalog scroll positions on tab return', {
      slots: [alpha, beta, null], viewport: compactBench,
    }, async ({ bench, open }) => {
      const work = bench.locator('#bench-work');
      const build = bench.locator('#bench-build-toggle');
      const catalog = bench.locator('#bench-catalog-toggle');
      const scrollToFraction = fraction => work.evaluate((element, fraction) => {
        element.scrollTop = Math.round((element.scrollHeight - element.clientHeight) * fraction);
        return element.scrollTop;
      }, fraction);
      const scrollTop = () => work.evaluate(element => element.scrollTop);

      await open();
      const buildTop = await scrollToFraction(0.5);
      assert.ok(buildTop > 0, 'The compact build has scrollable content');
      await catalog.click();
      const catalogTop = await scrollToFraction(0.75);
      assert.ok(catalogTop > 0 && catalogTop !== buildTop, 'The catalog has its own reachable scroll position');
      await build.click();
      assert.ok(Math.abs(await scrollTop() - buildTop) <= 1, 'Returning to Build restores its scroll position');
      await catalog.click();
      assert.ok(Math.abs(await scrollTop() - catalogTop) <= 1, 'Returning to Catalog restores its scroll position');
    });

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

    async function withResearchSave(page, fixture, behavior, launch = '') {
      // Start on the seeded page, then use a normal run to exercise real saving
      // and report filing. Restore the game's keys in the shared browser profile.
      const prefix = 'omarchy-game:excessive-measures:';
      const before = await page.evaluate(prefix => Object.keys(localStorage)
        .filter(key => key.startsWith(prefix)).map(key => [key, localStorage.getItem(key)]), prefix);
      try {
        await page.evaluate(fixture => window.debriefTest.primeResearchSave(fixture), fixture);
        await page.goto(`${gameUrl}?test=research${launch}`);
        await page.getByLabel('Field', { exact: true }).selectOption('range');
        await behavior();
      } finally {
        await page.evaluate(({ prefix, before }) => {
          for (const key of Object.keys(localStorage)) {
            if (key.startsWith(prefix)) localStorage.removeItem(key);
          }
          for (const [key, value] of before) localStorage.setItem(key, value);
        }, { prefix, before });
      }
    }

    async function assertVisibleMatch(scope, pattern, label) {
      const matches = await scope.getByText(pattern).all();
      const visible = await Promise.all(matches.map(match => match.evaluate(fitsTextInView)));
      assert.ok(visible.some(Boolean), `${label} is readable without scrolling`);
    }

    const compactDebrief = { width: 560, height: 360 };
    for (const outcome of ['loss', 'extraction']) {
      await check(`compact ${outcome} shows result values, earned gains, and recovery actions on entry`,
        async ({ page, deploy, press, lose, debrief, retry }) => {
          await page.emulateMedia({ reducedMotion: 'reduce' });
          const fixture = { unlocked: [], oneAway: ['gravity'], equipped: 'none', cascadeOneAway: true };
          await withResearchSave(page, fixture, async () => {
            const balance = await page.evaluate(() => window.debriefTest.fieldExtractionSave().credits);
            assert.ok(Number.isSafeInteger(balance), 'The test starts with a valid career balance');
            await deploy();
            for (let wave = 1; wave <= 3; wave++) {
              await stageFieldChoice(page);
              if (wave < 3 || outcome === 'loss') await press('c');
            }
            await page.evaluate(() => {
              window.debriefTest.stageDebriefStats({ kills: 127, seconds: 88, chains: 7 });
              window.debriefTest.stageResearchObservations(['gravity']);
            });
            if (outcome === 'loss') await lose();
            else await press('x');
            await debrief('Finishing the staged test opens the report');
            const report = page.locator('#over.show');
            const title = report.locator('#over-title');
            assert.match(await title.innerText(), outcome === 'loss' ? /\b(?:failure|loss)\b/i : /\bextract/i);
            await assertTextInView(title, 'Outcome');
            for (const [id, label, value] of [
              ['wave', 'Wave', outcome === 'loss' ? '4' : '3'],
              ['kills', 'Kills', '127'], ['time', 'Time', '1:28'], ['chains', 'Chain kills', '7'],
            ]) {
              const stat = report.locator(`#result-${id}`);
              assert.equal((await stat.innerText()).trim(), value, `${label} shows its recorded value`);
              await assertTextInView(stat, `${label} value`);
            }
            await assertTextInView(retry, 'Retry');
            await assertTextInView(report.locator('#return-lab'), 'Return to lab');

            // Let real filing finish without scrolling or focusing the report.
            await page.waitForFunction(previous => window.debriefTest.fieldExtractionSave().credits > previous,
              balance, { timeout: 10_000 });
            const after = await page.evaluate(() => window.debriefTest.fieldExtractionSave().credits);
            const gain = after - balance;
            await assertVisibleMatch(report, new RegExp(`\\b${gain}\\s+(?:parts\\s+)?credits?\\b`, 'i'), 'Earned credits');
            await assertVisibleMatch(report, /\b(?:engineer|engineering bench)\b/i, 'Where to spend the credits');
            assert.match(await report.locator('#debrief-research-button').innerText(), /\b(?:new|mail)\b/i,
              'Research mail arrived on the same report');
            await assertVisibleMatch(report, /(?=.*\b(?:new|unlock\w*|cascade)\b)(?=.*\bdash\b[^.!;]{0,30}\bpulse\b)/i,
              'The new Cascade dash pulse, even with lab mail waiting');
          });
        }, '#seed=1', compactDebrief);
    }

    await check('short debrief opens the next result at the top after scrolling the first result to Retry',
      async ({ page, deploy, press, lose, debrief, playing, retry }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const readBalance = () => page.evaluate(() => window.debriefTest.fieldExtractionSave().credits);
        const careerBalance = await readBalance();
        await deploy();
        await lose();
        const report = page.locator('#over.show');
        const sheet = report.locator('.debrief');
        const outcome = report.locator('#over-title');
        await assertTextInView(outcome, 'First result heading');
        await retry.scrollIntoViewIfNeeded();
        assert.ok(await sheet.evaluate(element => element.scrollTop > 0), 'Reaching Retry scrolls the outer sheet');
        assert.equal(await outcome.evaluate(fitsTextInView), false, 'The first result has been scrolled out of view');
        await retry.focus();
        await press('Enter');
        await playing('Retry starts a consecutive test');

        for (let wave = 1; wave <= 3; wave++) {
          await stageFieldChoice(page);
          if (wave < 3) await press('c');
        }
        await press('x');
        await debrief('Extraction opens a new report');
        assert.match(await outcome.innerText(), /\bextract/i);
        await assertTextInView(outcome, 'The new outcome is readable on entry');
        const wave = report.locator('#result-wave');
        assert.equal(Number(await wave.innerText()), 3);
        await assertTextInView(wave, 'The new wave value is readable on entry');
        const summary = report.locator('#parts-earned-summary');
        assert.match(await summary.innerText(), /\b[1-9]\d*\s+(?:parts\s+)?credits\b/i);
        assert.match(await summary.innerText(), /\bsandbox\b/i, 'The seeded award is labeled as sandbox credits');
        await assertTextInView(summary, 'Seeded credit destination');
        assert.equal(await readBalance(), careerBalance, 'Neither seeded result changes the career wallet');
      }, '#seed=1', { width: 560, height: 280 });

    await check('compact debrief does not present rejected career credits as spendable',
      async ({ page, deploy, lose }) => {
        await withResearchSave(page, { unlocked: [], equipped: 'none' }, async () => {
          const readBalance = () => page.evaluate(() => window.debriefTest.fieldExtractionSave().credits);
          const balance = await readBalance();
          await withRejectedWrites(page, ['procurement'], async rejected => {
            await deploy();
            await page.evaluate(() => window.debriefTest.stageDebriefStats({ kills: 30, seconds: 16, chains: 2 }));
            await lose();
            const report = page.locator('#over.show');
            const summary = report.locator('#parts-earned-summary');
            await page.waitForFunction(() => /\bnot credited\b/i.test(document.querySelector('#parts-earned')?.textContent ?? ''),
              undefined, { timeout: 10_000 });
            assert.ok(await rejected() > 0, 'The real credit write hit the storage fault');
            assert.equal(await readBalance(), balance, 'Rejected credits do not change career balance');
            const text = await summary.innerText();
            assert.match(text, /\b[1-9]\d*\s+(?:parts\s+)?credits\b/i, 'Shows the amount earned');
            assert.match(text, /\bnot (?:added|banked|credited|saved)\b/i, 'Shows the award was not credited');
            assert.doesNotMatch(text, /\bspend\b/i, 'Does not direct the player to spend a rejected award');
            await assertTextInView(summary, 'Credit filing failure on entry');
          });
        });
      }, '#seed=1', compactDebrief);

    for (const mode of ['career', 'seeded']) {
      await check(`Wave 3 extraction offers and pays only ${mode} benefits`, async ({ page, deploy, press, debrief }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await withResearchSave(page, { unlocked: ['gravity', 'electrical'], equipped: 'none' }, async () => {
          const readSave = () => page.evaluate(() => window.debriefTest.fieldExtractionSave());
          const before = await readSave();
          assert.equal(before.extracted, false);
          assert.equal(before.fusion, false, 'The career fixture has both base files but still needs an extraction');
          await deploy();
          const offer = authorization(page);
          for (const wave of [1, 2]) {
            await stageFieldChoice(page);
            assert.equal(Number(await offer.locator('#field-completed-wave').innerText()), wave);
            assert.equal(await fieldAction(offer, 'X').count(), 0, 'No extraction action before Wave 3');
            await press('c');
          }
          await stageFieldChoice(page);
          assert.equal(Number(await offer.locator('#field-completed-wave').innerText()), 3);
          await assertInitialEffects(offer);
          await assertNextWave(offer, 4);
          assert.match(await fieldAction(offer, 'X').innerText(), /\bextract\b/i);
          const terms = await offer.innerText();
          assert.match(terms, /\+\s*20\s+(?:(?:sandbox|parts)\s+)*credits\b/i, 'Extract names the 20-credit bonus up front');
          const career = /\b(?:career|research|crossover)\b/i;
          if (mode === 'career') {
            assert.match(terms, career, 'The extraction offer explains the career requirement');
            assert.match(terms, /\b(?:requirement|progress|counts?|files?|records?|unlocks?|qualif\w*|credit)\b/i);
            assert.doesNotMatch(terms, /\bsandbox\b/i);
          } else {
            assert.match(terms, /\bsandbox\b/i, 'Seeded credits are identified as sandbox credits');
            const positiveTerms = terms.split(/[.!;\n·]/).filter(line =>
              !/\b(?:no|not|disabled|unavailable|doesn['’]t|reference only)\b/i.test(line)).join('\n');
            assert.doesNotMatch(positiveTerms, career, 'A seeded run does not promise career filing');
          }
          assert.deepEqual(await readSave(), before, 'Opening an offer does not award credits or file extraction');

          await press('x');
          await debrief('X extracts directly from the pending offer');
          assert.equal(await offer.isVisible(), false, 'Extraction closes authorization');
          assert.match(await page.locator('#over-title').innerText(), /\bextraction\b/i);
          assert.equal(Number(await page.locator('#result-wave').innerText()), 3, 'Extraction does not start Wave 4');
          assert.match(await page.locator('#parts-breakdown').innerText(), /\bextraction\s+\+\s*20\b/i);
          const earned = Number((await page.locator('#parts-earned').innerText()).replace(/[^\d]/g, ''));
          assert.ok(earned >= 20);
          if (mode === 'career') {
            await page.waitForFunction(credits => window.debriefTest.fieldExtractionSave().credits === credits,
              before.credits + earned, { timeout: 10_000 });
            assert.deepEqual(await readSave(), { credits: before.credits + earned, extracted: true, fusion: true });
          } else {
            assert.match(await page.locator('#parts-receipt-status').innerText(), /\bsandbox\b/i);
            assert.deepEqual(await readSave(), before, 'Seeded extraction saves neither credits nor the career requirement');
          }
        }, mode === 'seeded' ? '#seed=1' : '');
      }, '#seed=1', compactAuthorization);
    }

    function researchControls(page, press) {
      const dialog = page.locator('#research-dept[open]');
      const ledger = dialog.locator('#research-ledger');
      const equip = dialog.getByRole('button', { name: 'Equip protocol', exact: true });
      const focused = locator => locator.evaluate(el => el === document.activeElement);
      const ledgerFocused = () => ledger.evaluate(el => el.contains(document.activeElement));
      const preview = async title => assert.equal(await dialog.locator('#research-file-title').innerText(), title);
      const equipped = async title => assert.equal(await dialog.locator('#research-equipped-name').innerText(), title);
      const inView = async (locator, message, { scroll = false } = {}) => {
        if (scroll) await locator.scrollIntoViewIfNeeded();
        const element = await locator.elementHandle();
        try {
          // Unlike isVisible(), viewport intersection accounts for every clipping
          // ancestor, including the ledger or a scrolled report.
          await assert.doesNotReject(async () => {
            const ready = await page.waitForFunction(el => new Promise(resolve => {
              const observer = new IntersectionObserver(([{ boundingClientRect: box, intersectionRect: visible }]) => {
                observer.disconnect();
                resolve(box.width > 1 && box.height > 1 &&
                  visible.width >= box.width - 1 && visible.height >= box.height - 1);
              });
              observer.observe(el);
            }), element, { timeout: 3000 });
            await ready.dispose();
          }, message);
        } finally {
          await element.dispose();
        }
      };
      const tabToEquip = async (limit, from) => {
        let ledgerStops = 0;
        for (let tabs = 0; tabs < limit; tabs++) {
          await press('Tab');
          if (await ledgerFocused()) ledgerStops++;
          if (await equip.isVisible() && await focused(equip)) return ledgerStops;
        }
        assert.fail(`Equip protocol must be reachable within ${limit} forward Tabs from ${from}`);
      };
      return { dialog, equip, focused, ledgerFocused, preview, equipped, inView, tabToEquip };
    }

    await check('Research ledger keys preview files separately from equipping a protocol', async ({ page, press }) => {
      await withResearchSave(page, { unlocked: ['gravity', 'thermal'], equipped: 'gravity' }, async () => {
        const { dialog, equip, ledgerFocused, preview, equipped, tabToEquip } = researchControls(page, press);
        await press('b');
        assert.ok(await dialog.isVisible());
        // Enter the ledger using native Tab, whether it focuses the current row
        // or keeps DOM focus on the list and names its active descendant.
        for (let tabs = 0; tabs < 6 && !await ledgerFocused(); tabs++) await press('Tab');
        assert.ok(await ledgerFocused(), 'The ledger has a reachable tab stop');
        await press('Home');
        await preview('Gravimetric Wake');
        await press('ArrowDown');
        await preview('Contact Combustion');
        assert.match(await dialog.locator('#research-file-type').innerText(), /\bUnlocked\b/i);
        assert.ok(await dialog.locator('#research-memo').isVisible());
        assert.ok(await equip.isEnabled());
        await equipped('Gravimetric Wake');

        await press('ArrowDown');
        await preview('Residual Voltage');
        assert.match(await dialog.locator('#research-file-type').innerText(), /\bLocked\b/i);
        assert.ok(await dialog.locator('#research-file-effect').isVisible());
        assert.ok(await dialog.locator('#research-file-goal').isVisible());
        assert.ok(!await equip.isVisible() || !await equip.isEnabled(), 'A locked preview cannot be equipped');
        await equipped('Gravimetric Wake');
        await press('ArrowUp');
        await preview('Contact Combustion');
        await press('End');
        await preview('Executive Privilege');
        await press('Home');
        await preview('Gravimetric Wake');
        await press('ArrowDown');
        await preview('Contact Combustion');
        assert.ok(await ledgerFocused(), 'Arrow keys keep focus in the ledger');
        await equipped('Gravimetric Wake');

        assert.equal(await tabToEquip(2, 'the focused file'), 0, 'Tab leaves the ledger instead of stopping on another file');
        await press('Enter');
        await equipped('Contact Combustion');
        const labProtocol = page.locator('#lab-protocol');
        assert.equal(await labProtocol.textContent(), 'Contact Combustion');
        await dialog.getByRole('button', { name: 'Equip None', exact: true }).click();
        await equipped('None');
        assert.equal(await labProtocol.textContent(), 'None');
      });
    });

    await check('Research keeps the focused End file visible after a height resize and reveals it on repeated End', async ({ page, press }) => {
      const fixture = { unlocked: ['gravity', 'electrical', 'mobility'], equipped: 'mobility', extracted: true };
      await withResearchSave(page, fixture, async () => {
        await press('b');
        const { dialog, preview } = researchControls(page, press);
        assert.ok(await dialog.isVisible());
        await page.evaluate(() => {
          document.querySelector('#research-ledger [data-research-id="fusion"]').focus({ preventScroll: true });
        });
        await press('Enter');
        await preview('Gravitational Lightning');

        // Read settled geometry directly, without any locator action on the last
        // row that could bring it into view or an early visibility poll that
        // could pass before the resize and scroll-cue updates finish.
        const settledEnd = () => page.evaluate(async () => {
          const dialog = document.querySelector('#research-dept[open]');
          await document.fonts.ready;
          await Promise.allSettled(dialog.getAnimations()
            .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
            .map(animation => animation.finished));
          for (let i = 0; i < 4; i++) await new Promise(resolve => requestAnimationFrame(resolve));

          const ledger = dialog.querySelector('#research-ledger');
          const row = ledger.querySelector('[data-research-id="executive"]');
          const { top, bottom, height, left, width } = row.getBoundingClientRect();
          const clipTop = ledger.getBoundingClientRect().top + ledger.clientTop;
          const clipBottom = clipTop + ledger.clientHeight;
          const visibleHeight = Math.max(0, Math.min(bottom, clipBottom, innerHeight) - Math.max(top, clipTop, 0));
          const centerHit = row.contains(document.elementFromPoint(left + width / 2, top + height / 2));
          return {
            viewport: [innerWidth, innerHeight], view: dialog.querySelector('#research-work').dataset.view,
            focused: document.activeElement === row, selected: row.getAttribute('aria-pressed') === 'true',
            scrollport: ledger.clientHeight, scrollTop: ledger.scrollTop, height, visibleHeight,
            fullyVisible: height > 1 && visibleHeight >= height - 1 && centerHit,
          };
        });

        await page.setViewportSize({ width: 560, height: 440 });
        await settledEnd();
        await page.keyboard.press('End');
        const tall = await settledEnd();
        await preview('Executive Privilege');
        assert.deepEqual(tall.viewport, [560, 440]);
        assert.ok(tall.focused && tall.selected && tall.fullyVisible, `Initial End action: ${JSON.stringify(tall)}`);

        await page.setViewportSize({ width: 560, height: 360 });
        const short = await settledEnd();
        assert.deepEqual(short.viewport, [560, 360]);
        assert.equal(short.view, tall.view, 'The resize does not switch Research views');
        assert.ok(short.scrollport < tall.scrollport, 'The ledger scrollport actually shrinks');

        await page.evaluate(() => {
          document.querySelector('#research-ledger').scrollTo({ top: 0, behavior: 'instant' });
        });
        const away = await settledEnd();
        assert.ok(away.focused && away.selected, 'Scrolling the ledger does not change focus or selection');
        assert.equal(away.visibleHeight, 0, 'Manual scrolling puts the focused row fully offscreen');
        await page.keyboard.press('End');
        const repeated = await settledEnd();
        assert.deepEqual(
          { afterResize: short.focused && short.selected && short.fullyVisible,
            afterRepeatedEnd: repeated.focused && repeated.selected && repeated.fullyVisible },
          { afterResize: true, afterRepeatedEnd: true },
          `Executive Privilege must be focused and visible: resized ${JSON.stringify(short)}; repeated End ${JSON.stringify(repeated)}`,
        );
      });
    }, '#seed=1', { width: 560, height: 360 });

    await check('short debrief reveals the restored focus after closing shortcut-opened dialogs',
      async ({ page, deploy, lose, press, debrief, retry }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await withResearchSave(page, { unlocked: [], oneAway: ['gravity'], equipped: 'none' }, async () => {
          await deploy();
          await page.evaluate(() => window.debriefTest.stageResearchObservations(['gravity']));
          await lose();
          const report = page.locator('#over.show');
          const mail = report.getByRole('button', { name: /\bRead lab mail\b/i });
          for (const [shortcut, dialog, target, label] of [
            ['g', page.locator('#garage[open]'), retry, 'Retry'],
            ['b', page.locator('#research-dept[open]'), mail, 'Read lab mail'],
          ]) {
            // Begin each shortcut path at the summary, not from a focused footer action.
            await report.locator('#debrief-work').evaluate(work => {
              work.focus({ preventScroll: true });
              work.closest('.debrief').scrollTo({ top: 0, behavior: 'instant' });
            });
            await assertTextInView(report.locator('#over-title'), 'Report outcome before opening the dialog');
            assert.equal(await target.evaluate(fitsTextInView), false, `${label} starts below the fold`);
            await press(shortcut);
            assert.ok(await dialog.isVisible(), `${shortcut.toUpperCase()} opens its dialog from the summary`);
            await press('Escape');
            assert.equal(await dialog.isVisible(), false);
            await debrief('Escape returns to the same report');
            // Reading focus and geometry does not scroll the restored button into view.
            assert.ok(await target.evaluate(button => button === document.activeElement), `Focus returns to ${label}`);
            await assertTextInView(target, `${label} after Escape`);
          }
        });
      }, '#seed=1', { width: 400, height: 320 });

    await check('Read lab mail stays readable at 400×320, advances through new files, and restores the report selection', async ({
      page, press, tick, debrief, playing, lose, deploy, retry,
    }) => {
      const newFiles = ['gravity', 'thermal', 'mobility'];
      await withResearchSave(page, { unlocked: ['electrical'], oneAway: newFiles, equipped: 'electrical' }, async () => {
        await deploy();
        await page.evaluate(ids => window.debriefTest.stageResearchObservations(ids), newFiles);
        await lose();
        const mail = page.locator('#debrief-research-button');
        const { dialog, equip, focused, preview, equipped, inView, tabToEquip } = researchControls(page, press);
        const heading = dialog.getByRole('heading', { name: 'Research Dept', exact: true });
        await mail.focus();
        assert.match(await mail.innerText(), /Read lab mail/);
        await press('Enter');
        assert.ok(await dialog.isVisible(), 'Enter on Read lab mail opens Research instead of retrying');
        assert.ok(await focused(heading), 'Research starts at its heading');
        await preview('Gravimetric Wake');
        await equipped('Residual Voltage');
        assert.equal(await tabToEquip(6, 'the opening heading'), 1, 'The ledger contributes exactly one Tab stop');

        await page.setViewportSize({ width: 400, height: 320 });
        const readFile = async title => {
          await preview(title);
          await inView(dialog.locator('#research-file-title'), `${title} heading is readable in the compact report`, { scroll: true });
          await inView(dialog.locator('#research-file-effect'), `${title} effect is readable in the compact report`, { scroll: true });
        };
        await readFile('Gravimetric Wake');
        const next = dialog.getByRole('button', { name: /^Next new file\b/i });
        await inView(next, 'Next new file remains reachable from the compact report', { scroll: true });
        await next.focus();
        await press('Enter');
        await readFile('Contact Combustion');
        await next.focus();
        await press('Enter');
        await readFile('Foot Traffic');
        await equipped('Residual Voltage');

        await press('Escape');
        await debrief('Closing lab mail must not retry');
        assert.ok(await focused(mail), 'Closing Research restores focus to Read lab mail');
        await press('Enter');
        assert.ok(await dialog.isVisible(), 'Enter on restored focus reopens Research instead of retrying');
        assert.ok(await focused(heading), 'Reopening Research focuses its heading');
        await readFile('Foot Traffic');
        await equipped('Residual Voltage');
        await tabToEquip(6, 'the reopened heading');
        await inView(equip, 'Equip remains reachable after reading the compact report', { scroll: true });
        await press('Enter');
        await equipped('Foot Traffic');
        await press('Escape');
        await debrief('Closing Research after Equip must not retry');
        assert.ok(await focused(mail), 'Equipping does not change where closing Research returns focus');

        const nextProtocol = page.locator('#over-next-protocol');
        assert.ok(await nextProtocol.isVisible());
        assert.equal(await nextProtocol.innerText(), 'Foot Traffic');
        assert.equal(await page.locator('#over-protocol').innerText(), 'Residual Voltage', 'The finished test keeps its tested protocol');
        await retry.click();
        await tick();
        await playing('Explicit Retry starts the next test');
        await lose();
        assert.equal(await page.locator('#over-protocol').innerText(), 'Foot Traffic', 'The next test uses the explicitly equipped protocol');
      });
    });

    await check('compact Retry shows the next Field, kit, and equipped protocol without advertising Enter on another button',
      async ({ page, deploy, press, lose, debrief, playing, retry, focusRetry }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const fixture = { unlocked: ['electrical'], oneAway: ['gravity'], equipped: 'electrical' };
        await withResearchSave(page, fixture, async () => {
          await page.getByLabel('Field', { exact: true }).selectOption('narrows');
          await deploy();
          const field = await page.evaluate(() => window.debriefTest.siteName());
          await page.evaluate(() => window.debriefTest.stageResearchObservations(['gravity']));
          await lose();
          const report = page.locator('#over.show');
          const testedKit = (await report.locator('#over-kit-name').textContent()).trim();
          await press('d');
          const nextKit = (await page.locator('#kit-name').textContent()).trim();
          assert.notEqual(nextKit, testedKit, 'The staged next kit differs from the tested kit');

          const mail = report.locator('#debrief-research-button');
          const { dialog, equip } = researchControls(page, press);
          await mail.focus();
          await press('Enter');
          assert.ok(await dialog.isVisible(), 'Native Enter activates focused Research');
          await equip.focus();
          await press('Enter');
          await press('Escape');
          await debrief('Equipping and closing Research returns to the same report');

          const footer = report.locator('.debrief-footer');
          await assertTextInView(footer.locator('#retry'), 'Retry after equipping');
          await assertVisibleMatch(footer, field, 'Next Field beside Retry');
          await assertVisibleMatch(footer, nextKit, 'Selected next kit beside Retry');
          await assertVisibleMatch(footer, 'Gravimetric Wake', 'Newly equipped protocol beside Retry');
          assert.equal(await report.locator('#over-protocol').innerText(), 'Residual Voltage',
            'The report keeps the protocol that was used for the finished test');

          await mail.focus();
          assert.doesNotMatch(await retry.innerText(), /\bEnter\b/i, 'Retry does not advertise Enter while Research has focus');
          assert.doesNotMatch(await retry.getAttribute('aria-keyshortcuts') ?? '', /\bEnter\b/i);
          await press('Enter');
          assert.ok(await dialog.isVisible(), 'Enter still opens the focused Research button, not Retry');
          await press('Escape');
          await focusRetry();
          await press('Space');
          await debrief('Space on focused Retry is still guarded');
          await press('Enter');
          await playing('Enter on focused Retry deploys the next test');
          assert.equal(await page.evaluate(() => window.debriefTest.siteName()), field);
          await lose();
          assert.equal(await report.locator('#over-kit-name').innerText(), nextKit);
          assert.equal(await report.locator('#over-protocol').innerText(), 'Gravimetric Wake');
        });
      }, '#seed=1', compactDebrief);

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

    await check('compact HUD labels and the double-digit hostile count fit on one line each', async ({ page, deploy }) => {
      await page.setViewportSize({ width: 390, height: 700 });
      await deploy();
      await page.evaluate(() => window.debriefTest.stageHudHostiles(10));
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      const readouts = await page.locator('#hud .label, #hud-hostiles').evaluateAll(elements => elements.map(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = [...range.getClientRects()].filter(rect => rect.width > 0);
        const bounds = element.getBoundingClientRect();
        return {
          text: element.textContent.trim(),
          lines: new Set(lines.map(rect => rect.top)).size,
          fits: lines.every(rect => rect.left >= bounds.left - .5 && rect.right <= bounds.right + .5),
        };
      }));
      assert.ok(readouts.some(({ text }) => text === '10 hostiles'), 'The HUD renders the staged hostile count');
      for (const { text, lines, fits } of readouts) {
        assert.equal(lines, 1, `${text} must be visible on one line`);
        assert.ok(fits, `${text} must fit within its readout`);
      }
    });

    await check('the live rig articulates while walking and swaps visible delivery equipment', async ({ page, deploy, tick }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const rig = weapon => page.evaluate(weapon => window.debriefTest.combatRigSample(weapon), weapon);
      const stock = await rig(1);
      assert.ok(stock.body && stock.stock && stock.rail && !stock.mortar, 'The rail build draws its dedicated fitting');
      assert.equal(stock.exhaust, false, 'The idle rig does not draw exhaust');

      const mortar = await rig(3);
      assert.ok(mortar.body && mortar.mortar && !mortar.rail && !mortar.stock, 'The mortar replaces the rail and its fitting');
      await page.keyboard.down('ArrowDown');
      try {
        for (let i = 0; i < 6; i++) await tick();
      } finally {
        await page.keyboard.up('ArrowDown');
      }
      const moving = await rig();
      assert.ok(moving.feet.length > 0 && moving.feet.every(Boolean), 'The articulated legs are drawn');
      assert.ok(moving.limbs.some(({ pitch, pistonDrawn, extension }, i) =>
        pistonDrawn && Math.abs(pitch - mortar.limbs[i].pitch) > .01 &&
        Math.abs(extension - mortar.limbs[i].extension) > .001),
      'A submitted piston changes length as its corresponding leg swings');
      assert.ok(moving.exhaust, 'Walking submits thruster exhaust');
      await tick();
      const restored = await rig(1);
      assert.ok(restored.stock && restored.rail && !restored.mortar, 'Switching back restores the rail fitting');
      assert.equal(restored.exhaust, false, 'The exhaust stops drawing when movement ends');
    });

    await check('rendered dash exhaust trails committed travel when the rig steers sideways', async ({
      page, deploy, press, tick,
    }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const sample = () => page.evaluate(() => window.debriefTest.combatRigSample());
      await page.keyboard.down('ArrowUp');
      try {
        await press('Space');
      } finally {
        await page.keyboard.up('ArrowUp');
      }
      const before = await sample();
      assert.ok(before.dashing && before.exhaust, 'The north dash is active and draws exhaust');
      await page.keyboard.down('ArrowRight');
      try {
        await tick();
        await tick();
      } finally {
        await page.keyboard.up('ArrowRight');
      }
      const after = await sample();
      const dx = after.position[0] - before.position[0], dz = after.position[1] - before.position[1];
      assert.ok(after.dashing && dz < 0 && Math.abs(dx) < -.2 * dz, 'The committed dash keeps travelling north');
      assert.ok(Math.sin(after.heading) > .9, 'The hull responds to east steering during the dash');
      assert.ok(after.exhaust, 'The steered dash still submits a plume');
      const [x, z] = after.trail;
      const trailing = -(x * dx + z * dz) / (Math.hypot(x, z) * Math.hypot(dx, dz));
      assert.ok(trailing > .85, 'The rendered plume points behind actual travel, not behind the steered hull');
    });

    for (const kind of ['Harpoon', 'Cold Front', 'Mass Transfer']) {
      await check(`${kind} renders its activation from the equipped fitting`, async ({ page, deploy }) => {
        await page.getByLabel('Field', { exact: true }).selectOption('range');
        await deploy();
        const flashes = await page.evaluate(kind => window.debriefTest.fittingFlashes(kind), kind);
        if (kind === 'Harpoon') assert.ok(flashes.some(([,, z]) => z > .65), 'Harpoon flashes out on the gun, not at the rig center');
        else if (kind === 'Cold Front') {
          assert.ok(flashes.some(([,, z]) => z > .25), 'The front fan still flashes at the front port');
          assert.ok(flashes.some(([,, z]) => z < -.25), 'The rear fan flashes behind the core');
        } else assert.ok(flashes.some(([, y]) => y > 2.4), 'Mass Transfer flashes high on its core fitting');
      });
    }

    await check('opening Help after hull failure does not revive the finished volley', async ({ page, deploy, lose, press }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const volume = stage => page.evaluate(stage => window.debriefTest.volleyOutput(stage), stage);
      assert.ok(await volume(true), 'Live fields, mines, and pending strikes draw a volley');
      await lose();
      assert.equal(await volume(false), false, 'The debrief suppresses the finished volley');
      await press('Shift+Slash');
      assert.ok(await page.locator('#help').isVisible(), 'Help opens from the debrief');
      assert.equal(await volume(false), false, 'Help does not make the finished volley draw again');
    });

    await check('a mortar shot draws from the launcher to its remote impact without repeating damage', async ({ page, deploy }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const result = await page.evaluate(() => window.debriefTest.mortarVisualSmoke());
      assert.ok(result.launch, 'Firing changes the rendered area at the launcher');
      assert.ok(result.trail, 'The projectile is drawn between the launcher and the target');
      assert.equal(result.beforeImpact, 30, 'The visible shot has not damaged its target in flight');
      assert.ok(result.impact, 'Resolution draws a new effect at the impact site');
      assert.ok(result.afterImpact < result.beforeImpact, 'The impact deals damage');
      assert.equal(result.finalHull, result.afterImpact, 'The visual aftermath does not repeat the damage');
      assert.ok(result.settled, 'The one-shot effects stop drawing');
    });

    await check('unmarked creature and mechanical boss deaths draw harmless aftermath that clears on reset', async ({ page, deploy }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const probe = (kind, mode) => page.evaluate(
        ({ kind, mode }) => window.debriefTest.deathVisualSmoke(kind, mode), { kind, mode });
      const creature = await probe('normal');
      const boss = await probe('locomotive');
      assert.ok(creature.visible.some(Boolean), 'A creature defeat draws a visible rupture');
      assert.equal(creature.visible.at(-1), false, 'The creature aftermath expires');
      assert.ok(boss.visible.lastIndexOf(true) > creature.visible.lastIndexOf(true),
        'The mechanical boss still draws aftermath after the creature effect expires');
      assert.equal(boss.visible.at(-1), false, 'Boss wreckage naturally stops drawing in the live field');
      assert.ok(creature.harmless && boss.harmless, 'The unmarked aftermath causes no damage or extra defeat credit');
      const retry = await probe('locomotive', 'reset');
      assert.ok(retry.visible.at(-1), 'The reset interrupts live boss aftermath');
      assert.ok(retry.clean.every(Boolean), 'Neither existing debris nor delayed effects reach the reset field');
    });

    await check('the Locomotive wreck opens along its last rendered windup heading', async ({ page, deploy }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const { facing, alignment } = await page.evaluate(() => window.debriefTest.locomotiveWreckHeading());
      assert.ok(Math.abs(facing) < .3, 'The windup visibly turns away from the simulation heading');
      assert.ok(alignment > .8, 'The detached plume opens along the last visible heading, not the simulation heading');
    });

    for (const screen of ['loss', 'pause']) {
      await check(`boss wreckage ${screen === 'loss' ? 'clears after loss' : 'stays frozen during pause'}`, async ({
        page, deploy, press, lose,
      }) => {
        await page.getByLabel('Field', { exact: true }).selectOption('range');
        await deploy();
        const { visible, baseline } = await page.evaluate(() => window.debriefTest.deathVisualSmoke('locomotive', 'stage'));
        assert.ok(visible.at(-1), 'The screen transition interrupts live wreckage');
        if (screen === 'loss') await lose();
        else {
          await press('p');
          assert.ok(await page.locator('#paused.show').isVisible());
        }
        const frames = count => page.evaluate(count => window.debriefTest.deathVisualFrames(count), count);
        const before = await frames(0);
        const after = await frames(30);
        assert.equal(after.time, before.time, 'The combat clock stays frozen');
        if (screen === 'loss') assert.ok(after.load <= baseline, 'Wreckage no longer draws behind the debrief');
        else {
          assert.ok(before.load > baseline, 'Pausing leaves the wreckage visible');
          assert.equal(after.load, before.load, 'Paused frames do not consume the effect');
        }
      });
    }

    await check('every roster boss and Board phase draws its model in Chromium', async ({ page, deploy }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const { roster, boardPhases, armor, freshPhase, freshArmor } =
        await page.evaluate(() => window.debriefTest.bossModelSmoke());
      assert.ok(roster >= 19, 'The smoke check covers the full boss roster');
      assert.deepEqual(boardPhases, [1, 2, 3, 4, 5]);
      assert.deepEqual(armor, [6, 3, 2, 2, 0], 'Only the remaining armor is above ground in each settled phase');
      assert.equal(freshPhase, 1, 'The Board draws its first phase again after reset');
      assert.equal(freshArmor, 6, 'Reset restores all of the Board armor');
    });

    await check('ordinary and elite enemies submit visible body geometry in mixed batches', async ({ page, deploy }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const { ordinary, elites } = await page.evaluate(() => window.debriefTest.ordinaryEnemyModelSmoke());
      assert.ok(ordinary >= 7 && elites >= 6, 'The probe covers the ordinary roster and elite traits');
    });

    await check('Hydra jaws follow their committed strip and active sweep instead of the rig', async ({ page, deploy }) => {
      await page.getByLabel('Field', { exact: true }).selectOption('range');
      await deploy();
      const { strips, sweepSamples } = await page.evaluate(() => window.debriefTest.hydraJawSmoke());
      assert.deepEqual(strips.map(({ side, notches }) => [side, notches]).sort((a, b) => a[0] - b[0]),
        [[-1, 1], [1, 2]], 'Both Hydra identities keep their visible notch patterns');
      for (const [attack, samples] of [['strip', strips], ['sweep', sweepSamples]]) {
        for (const { jaw, facing, strike } of samples) {
          assert.ok(Math.cos(facing - strike) < .9, `The rig is clear of the committed ${attack} heading`);
          assert.ok(Math.cos(jaw - strike) > .995, `The jaw faces the committed ${attack}, not the rig`);
        }
      }
    });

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
        ['foundry', 'The Foundry'],
      ], 'The picker preserves the order of all existing Fields and appends The Foundry');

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

    await check('The Foundry shows field guidance, renders machinery, retries, and persists', async ({
      page, press, tick, playing, lose, retry,
    }) => {
      const sceneErrors = [];
      page.on('console', message => {
        if (message.type() === 'error') sceneErrors.push(message.text());
      });
      const picker = page.getByLabel('Field', { exact: true });
      const detail = page.locator('#site-detail');
      const savedField = () => page.evaluate(() => localStorage.getItem('omarchy-game:excessive-measures:field'));
      const name = 'The Foundry';
      const belts = /\b(?:belts?|conveyors?)\b/i;
      const presses = /\bpress(?:es)?\b/i;
      const assertFoundry = async () => {
        await playing(`${name} must be in play`);
        assert.equal(await page.evaluate(() => window.debriefTest.siteName()), name);
        const { scrolling, rangeVisible, drawCalls } = await page.evaluate(() => window.debriefTest.sceneStatus());
        assert.equal(scrolling, true, 'The Foundry uses the scrolling camera');
        assert.equal(rangeVisible, false, 'The fixed Test Range floor is hidden');
        assert.ok(drawCalls > 0, 'The Foundry submits draw calls');
        const pixels = await page.evaluate(() => window.debriefTest.foundryPressPixels());
        assert.ok(pixels > 16, `The Foundry press must change rendered pixels (${pixels} changed)`);
      };

      const savedBeforeSelection = await savedField();
      await picker.selectOption('scrapyard');
      await picker.focus();
      await press('ArrowDown');
      assert.equal(await picker.inputValue(), 'foundry', 'ArrowDown selects The Foundry from The Scrapyard');
      assert.ok(await page.locator('#title.show').isVisible(), 'Selecting The Foundry must not deploy');
      assert.equal(await savedField(), savedBeforeSelection, 'Selection alone must not save the field');
      const description = await detail.textContent();
      assert.match(description, belts, 'The picker identifies the conveyors');
      assert.match(description, presses, 'The picker identifies the presses');

      await press('Shift+Slash');
      const help = page.locator('#help');
      assert.ok(await help.isVisible(), 'Help opens from the lab');
      const guidance = await help.locator('p').filter({ hasText: /^\s*The Foundry:/i }).textContent();
      assert.match(guidance, belts);
      assert.match(guidance, presses);
      assert.match(guidance, /\b(?:warn\w*|plates?|switch(?:es)?|rout\w*|lur\w*|dodge|clear|avoid)\b/i,
        'Help gives players a cue for how to use or avoid the machinery');
      await press('Escape');
      assert.equal(await help.isVisible(), false);

      const deployFoundry = async () => {
        await page.locator('#deploy').click();
        await tick();
        await assertFoundry();
      };
      await deployFoundry();
      assert.equal(await savedField(), JSON.stringify('foundry'), 'Deploying The Foundry saves its ID');
      await press('p');
      assert.ok(await page.locator('#paused.show').isVisible(), 'P pauses The Foundry');
      assert.equal(await page.locator('#paused-site').textContent(), name);
      assert.doesNotMatch(await page.locator('#paused-trial-status').textContent(), /Stand Your Ground|Golds/i,
        'The pause panel must not show another field’s trials');
      assert.equal(await page.locator('#paused-trial-map').isVisible(), false);
      await press('p');
      assert.equal(await page.locator('#paused.show').isVisible(), false, 'P resumes The Foundry');
      await tick(); // Drain the queued pause input before injecting the loss.

      await lose();
      assert.equal(await page.locator('#over-site').textContent(), name);
      assert.match(await page.locator('#over-trial-status').textContent(), /no field trials/i);
      assert.equal(await page.locator('#over-trial-list li').count(), 0);
      await retry.click();
      await tick();
      await assertFoundry();

      await page.reload();
      assert.equal(await picker.inputValue(), 'foundry', 'Reload restores The Foundry');
      assert.equal(await detail.textContent(), description, 'Reload restores The Foundry description');
      await deployFoundry();

      await lose();
      await page.locator('#return-lab').click();
      await tick();
      await picker.selectOption('range');
      await page.locator('#deploy').click();
      await tick();
      await playing('The Test Range still deploys after leaving The Foundry');
      assert.equal(await page.evaluate(() => window.debriefTest.siteName()), 'Test Range 07');
      const { rangeVisible, foundryVisible } = await page.evaluate(() => window.debriefTest.sceneStatus());
      assert.equal(rangeVisible, true, 'The Test Range floor is restored');
      assert.equal(foundryVisible, false, 'The Foundry machinery is hidden in the Test Range');
      assert.deepEqual(sceneErrors, [], 'Switching to and from The Foundry must not log browser errors');
    }, '');

    for (const [control, name, id] of [['plate', 'PRESS', '01'], ['valve', 'OUTLET', '01A-2']]) {
      await check(`Foundry ${control} shows its target countdown through the warning`, async ({
        page, tick, playing, lose, retry,
      }) => {
        const picker = page.getByLabel('Field', { exact: true });
        const deployField = async field => {
          await picker.selectOption(field);
          await page.locator('#deploy').click();
          await tick();
          await playing(`${field} must be in play`);
        };
        const sample = point => page.evaluate(
          ({ control, point }) => window.debriefTest.foundryTargetSample(control, point), { control, point });
        const cue = page.locator('#foundry-target');
        const countdown = async point => {
          assert.ok(await cue.isVisible(), `${point} must show the Foundry target cue`);
          const box = await cue.boundingBox();
          const viewport = page.viewportSize();
          assert.ok(box && box.x < viewport.width && box.y < viewport.height &&
            box.x + box.width > 0 && box.y + box.height > 0, `${point} must keep the cue onscreen`);
          const text = await cue.innerText();
          assert.match(text, new RegExp(`\\b${name}\\b`, 'i'), point);
          assert.match(text, new RegExp(`\\b${id}\\b`, 'i'), point);
          const time = text.match(/(?:^|[^\w.])(\d+(?:\.\d+)?|\.\d+)\s*(?:s|secs?|seconds?)\b/i);
          assert.ok(time && Number(time[1]) > 0, `${point} needs a positive countdown: ${text}`);
          return Number(time[1]);
        };

        await deployField('foundry');
        assert.equal(await cue.isVisible(), false, 'No target cue before using a control');
        const early = await sample('early hold');
        assert.equal(early.pressing, true, 'The player is holding the control');
        assert.equal(early.phase, 'idle', 'The control has not committed yet');
        if (control === 'valve') assert.equal(early.route, 1, 'The gate selected outlet 2');
        const earlyHold = await countdown('Early hold');
        const hudBottomWithCue = await page.locator('#hud').evaluate(hud => hud.getBoundingClientRect().bottom);
        assert.ok(Math.abs(hudBottomWithCue - early.hudBottomBeforeHold) < 1,
          `Showing the ${control} cue must not move the HUD boundary used for camera fit ` +
          `(${early.hudBottomBeforeHold}px before, ${hudBottomWithCue}px with cue)`);
        const late = await sample('late hold');
        assert.equal(late.phase, 'idle');
        assert.ok(await countdown('Late hold') < earlyHold, 'The hold countdown decreases');
        assert.equal((await sample('commit')).phase, 'warn', 'The game committed the warning while held');

        const warningCountdown = async point => {
          const { phase, pressing, offscreen } = await sample(point);
          assert.equal(phase, 'warn', `${point} must be sampled before impact`);
          assert.equal(pressing, false, `${point} must be sampled after releasing the control`);
          assert.equal(offscreen, true, `${name} ${id} must be offscreen at ${point}`);
          return countdown(point);
        };
        const released = await warningCountdown('release');
        assert.ok(await warningCountdown('late warning') < released, 'The warning countdown decreases off-pad');

        await lose();
        if (control === 'plate') {
          await retry.click();
          await tick();
          await playing('Retry deploys in The Foundry again');
          assert.equal(await page.evaluate(() => window.debriefTest.siteName()), 'The Foundry');
        } else {
          await page.locator('#return-lab').click();
          await tick();
          await deployField('range');
          assert.equal(await page.evaluate(() => window.debriefTest.siteName()), 'Test Range 07');
        }
        assert.equal(await cue.isVisible(), false, 'A new deployment does not inherit the warning cue');
      });
    }

    async function deployFoundryCueProbe(page, tick, playing) {
      await page.getByLabel('Field', { exact: true }).selectOption('foundry');
      await page.locator('#deploy').click();
      await tick();
      await playing('The cue probe needs a live Foundry deployment');
    }
    async function startFoundryCueProbe(page, tick, playing) {
      await deployFoundryCueProbe(page, tick, playing);
      await page.evaluate(() => window.debriefTest.foundryTargetSample('plate', 'early hold'));
    }
    const foundryLabels = /\b(?:PRESS\s+01|OUTLET\s+01A-1)\b/gi;
    async function foundryCueText(page) {
      const cue = page.locator('#foundry-target');
      return await cue.isVisible() ? cue.innerText() : '';
    }
    function assertFoundryClocks(text, expected, holding = '') {
      const labels = [...text.matchAll(foundryLabels)];
      assert.deepEqual(labels.map(([label]) => label.toUpperCase().replace(/\s+/g, ' ')).sort(), expected,
        `Visible Foundry targets: ${text}`);
      for (const [i, label] of labels.entries()) {
        const timing = text.slice(label.index + label[0].length, labels[i + 1]?.index ?? text.length);
        const seconds = timing.match(/(?:^|[^\w.])(\d+(?:\.\d+)?|\.\d+)\s*(?:s|secs?|seconds?)\b/i);
        assert.ok(seconds && Number(seconds[1]) > 0, `${label[0]} needs its own countdown: ${text}`);
        if (label[0].toUpperCase().replace(/\s+/g, ' ') === holding) {
          assert.match(timing, /\b(?:hold(?:ing)?|arm(?:ing)?|charg(?:e|ing))\b/i, 'The valve countdown is still a hold');
        }
      }
    }

    await check('Foundry shows overlapping valve and press countdowns until each warning expires', async ({
      page, tick, playing,
    }) => {
      await startFoundryCueProbe(page, tick, playing);
      const committed = await page.evaluate(() => window.debriefTest.foundryTargetSample('plate', 'commit'));
      assert.equal(committed.phase, 'warn');
      const sample = point => page.evaluate(point => window.debriefTest.foundryOverlapSample(point), point);
      await page.keyboard.down('ArrowRight');
      try {
        assert.deepEqual(await sample('valve hold'), ['warn', 'idle'], 'The rig reaches 01A valve before press impact');
      } finally {
        await page.keyboard.up('ArrowRight');
      }
      assertFoundryClocks(await foundryCueText(page), ['OUTLET 01A-1', 'PRESS 01'], 'OUTLET 01A-1');

      assert.deepEqual(await sample('both warnings'), ['warn', 'warn']);
      assertFoundryClocks(await foundryCueText(page), ['OUTLET 01A-1', 'PRESS 01']);
      assert.deepEqual(await sample('press expiry'), ['active', 'warn']);
      assertFoundryClocks(await foundryCueText(page), ['OUTLET 01A-1']);
      assert.equal((await sample('outlet expiry'))[1], 'active');
      assert.equal(await foundryCueText(page), '', 'Neither warning survives its own expiry');
    });

    await check('Compact Foundry cues leave the visible Press 03 warning readable', async ({ page, tick, playing }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      await deployFoundryCueProbe(page, tick, playing);
      await page.evaluate(() => window.debriefTest.foundryArmCastingPress());
      await page.keyboard.down('ArrowRight');
      try {
        const { dx, dz, elapsed } = await page.evaluate(() => window.debriefTest.foundryWalkFromCastingPlate());
        assert.ok(dx > 3 && Math.abs(dz) < .1 && Math.abs(elapsed - .60) < .01,
          `Expected a 0.60s walk right after arming 03A (dx=${dx}, dz=${dz}, time=${elapsed})`);
      } finally {
        await page.keyboard.up('ArrowRight');
      }
      assert.match(await foundryCueText(page), /\bPRESS\s+03\b/i);
      const { phase, visible, covered } = await page.evaluate(() => window.debriefTest.foundryCastingWarningCoverage());
      assert.equal(phase, 'warn', 'Press 03 is still warning at the sample');
      assert.ok(visible > 100, `Expected a substantial visible warning footprint, got ${visible}px²`);
      assert.ok(covered / visible < .5,
        `Cue covers ${covered}/${visible}px² of the visible Press 03 footprint; most of the warning must remain visible`);
    });

    await check('A second compact Foundry cue does not refit the stationary camera', async ({ page, tick, playing }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      await startFoundryCueProbe(page, tick, playing);
      const committed = await page.evaluate(() => window.debriefTest.foundryTargetSample('plate', 'commit'));
      assert.equal(committed.phase, 'warn');
      // Let layout and ResizeObserver settle without advancing the manually stepped game clock.
      const framing = () => page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return window.debriefTest.foundryCameraFraming();
      });
      await page.evaluate(() => window.debriefTest.foundryStageStationaryValve());
      assertFoundryClocks(await foundryCueText(page), ['PRESS 01']);
      const before = await framing();
      await tick();
      assertFoundryClocks(await foundryCueText(page), ['OUTLET 01A-1', 'PRESS 01'], 'OUTLET 01A-1');
      assert.deepEqual(await framing(), before, 'Adding the valve hold cue must not refit the camera or shift the HUD');
    });

    for (const owner of ['rig', 'enemy']) {
      await check(`Foundry attributes a between-draw plate commitment to the ${owner}`, async ({ page, tick, playing }) => {
        await startFoundryCueProbe(page, tick, playing);
        assertFoundryClocks(await foundryCueText(page), ['PRESS 01']);
        const { ticks, atCommit, phase, pressed } = await page.evaluate(owner => window.debriefTest.foundryHandoff(owner), owner);
        assert.ok(ticks > 0 && ticks < 12, 'The commitment was processed between draws');
        assert.deepEqual(atCommit, { rig: owner === 'rig', enemy: true });
        assert.equal(phase, 'warn', 'The press committed in both handoffs');
        assert.equal(pressed, owner === 'rig', 'Only the enemy can remain on the plate at drawing');
        if (owner === 'rig') assertFoundryClocks(await foundryCueText(page), ['PRESS 01']);
        else assert.equal(await foundryCueText(page), '', 'An enemy-only commitment must not show a rig cue');
      });
    }

    for (const [kind, obstacle] of [['molten', 'the second press'], ['elite-blink', 'its pressure plate']]) {
      await check(`the ${kind} hostile warning remains visible over ${obstacle}`, async ({ page, tick, playing }) => {
        await page.getByLabel('Field', { exact: true }).selectOption('foundry');
        await page.locator('#deploy').click();
        await tick();
        await playing('The warning probe needs a live Foundry deployment');
        const { open, machinery } = await page.evaluate(kind => window.debriefTest.foundryHostileWarning(kind), kind);
        assert.ok(open > 16, `${kind} must render on open floor (${open} changed pixels)`);
        assert.ok(machinery >= Math.max(16, open / 10),
          `${kind} must remain legible over ${obstacle} (${machinery} changed pixels versus ${open} on open floor)`);
      });
    }

    await check('The Locomotive active overlay remains visible on both Foundry charge legs', async ({ page, tick, playing }) => {
      const measure = async id => {
        await page.getByLabel('Field', { exact: true }).selectOption(id);
        await page.locator('#deploy').click();
        await tick();
        await playing('The charge overlay probe needs a live deployment');
        return page.evaluate(() => window.debriefTest.locomotiveOverlayPixels());
      };
      const range = await measure('range');
      await page.reload();
      const foundry = await measure('foundry');
      assert.ok(Math.min(range.outbound, range.return) > 20, `Both Range reference overlays must be visible: ${JSON.stringify(range)}`);
      assert.deepEqual(Object.keys(range).filter(leg => foundry[leg] < Math.max(20, range[leg] / 5)), [],
        `Both Foundry overlays must visibly mark the active hit area: ${JSON.stringify({ range, foundry })}`);
    });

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
