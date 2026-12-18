const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Expected ${start} before ${end}`);
  return source.slice(from, to);
}

const rules = new vm.Script([
  section('const saved =', '// Without WebGL'),
  section('const LAB_KITS', '// Test Range 07:'),
  section('const combatWaves', 'const fieldMaxHP'),
  section('function inventionName', 'function recipeText'),
  section('const researchFileIds', 'function bindResearchDept'),
  section('function fileResearchResults', 'function build()'),
  section('function fieldText(', 'function paintFieldOffer('),
  section('function fieldWave()', 'function paintFieldModRecord'),
  section('let latestPartsReceipt', '// THE FRAME, PART TWO:'),
].join('\n'));

const dt = 1 / 60;
const seconds = 60;
const sites = ['range', 'flats'];
const cap = 100;
const mutationIds = ['armored', 'regenerating', 'explosive', 'electrified', 'teleporting', 'volatile'];
const mutationsOf = enemy => enemy.mutations ?? [];
const isBoss = enemy => Boolean(enemy.bossId);

function harness({ site = 'range', store = new Map(), fixedSeed = false, seed = 37 } = {}) {
  const elements = new Map();
  const node = () => ({
    dataset: {}, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute() {},
    querySelector() { return this; },
  });
  let onscreen = (x, z) => Math.hypot(x, z) < 12;
  let pendingReceipt;
  const context = vm.createContext({
    NAME: 'excessive-measures', score: 0, shake: 0, state: 'playing', dt,
    launchParam: id => id === 'seed' && fixedSeed ? String(seed) : null,
    Date: { now: () => seed },
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    navigator: { locks: { request: (_, operation) => (pendingReceipt = Promise.resolve().then(operation)) } },
    document: { createElement: node },
    $(id) {
      if (!elements.has(id)) elements.set(id, node());
      return elements.get(id);
    },
    flatsSpawnView: () => onscreen,
    isHeld: () => false,
    wasPressed: () => false,
    fx() {},
    sound() {},
    noise() {},
    paintCatalog() {},
    paintFieldModRecord() {},
    recipeText() {},
    formatScore: String,
    fieldClock: String,
    endRound(won) { context.state = won ? 'won' : 'over'; },
  });
  rules.runInContext(context);
  const run = code => vm.runInContext(code, context);
  run('paintProtocolSummary = paintLabResearchSummaries = paintResearchDept = () => {};');
  const reset = run(`(site, seed) => {
    _seed = seed;
    state = 'playing';
    resetCombat(site);
    combat.fire = combat.special = Infinity;
  }`);
  const step = run('() => stepCombat(dt)');
  const enemies = run('() => sim.enemies');
  const replace = run('list => sim.enemies.splice(0, sim.enemies.length, ...list)');
  const clearedOffer = run('() => combatOffer()');
  reset(site, seed);
  return {
    run, step, enemies, replace, store, elements,
    player: run('sim.p'),
    value: code => JSON.parse(run(`JSON.stringify(${code})`)),
    offer: run('() => fieldOffer'),
    resolve: run('action => resolveOffer(action)'),
    damage: run('(enemy, amount) => combatDamage(enemy, amount)'),
    deaths: run('() => combatDeaths()'),
    strikes: run('() => sim.strikes'),
    receipt: () => pendingReceipt,
    setView(view) { onscreen = view; },
    reset() { reset(site, seed); },
    goTo(wave) {
      this.player.inv = Infinity;
      while (run('combat.wave + 1') < wave) {
        replace([]);
        run('sim.strikes.length = 0;');
        // Fast-forward only the unrelated waves. This suite exercises the
        // boss wave through actual deployment and combat.
        clearedOffer();
        const offer = this.offer();
        assert.equal(offer?.wave, run('combat.wave + 1'));
        assert.equal(offer.canExtract, offer.wave >= 3);
        assert.equal(offer.choices.length, 3);
        assert.equal(this.resolve('skip'), true);
      }
      run('combat.spawn = 0;');
    },
  };
}

function until(game, duration, predicate, message) {
  for (let i = 0; i <= Math.ceil(duration / dt); i++) {
    const result = predicate();
    if (result) return result;
    game.step();
  }
  assert.fail(message);
}

function openingBoss(game, wave, maxSeconds = 8) {
  return until(game, maxSeconds, () => {
    const bosses = game.enemies().filter(isBoss);
    assert.ok(bosses.length <= 1, `Wave ${wave} may have only one boss`);
    return bosses[0];
  }, `Wave ${wave} must introduce its boss in the opening seconds`);
}

const early = [
  { charger: .10, chargerHP: 2.65, speed: 3.05, roster: 0 },
  { charger: .13, chargerHP: 2.85, speed: 3.20, roster: 1 },
  { charger: .16, chargerHP: 3.15, speed: 3.38, roster: 2 },
];
const baseHP = { normal: 1.05, artillery: 2.1, shepherd: 1.35, splitter: 1.3, broodmother: 1.95, mite: .44 };

for (const site of sites) {
  test(`${site}: opening tuning is unchanged and Wave 4 buys elites from regular threat budgets`, () => {
    const game = harness({ site });
    const sample = game.run(`second => {
      sim.time = combat.wave * ${seconds} + second;
      combat.deployment.elapsed = second;
      sim.enemies.length = 0;
      combatSpawn(combat.tuning);
      return sim.enemies;
    }`);
    const cost = game.run('enemy => combatKinds[enemy.kind].cost');
    let eliteOnFour = false, sawDouble = false;
    const found = new Set();
    for (let wave = 1; wave <= 18; wave++) {
      game.goTo(wave);
      if (wave <= 3) {
        const keys = Object.keys(early[wave - 1]);
        assert.deepEqual(game.value(`Object.fromEntries(${JSON.stringify(keys)}.map(k => [k, combat.tuning[k]]))`),
          early[wave - 1]);
      }
      if (wave % 5 === 0) continue;
      const budget = game.run('combat.tuning.budget');
      for (let second = 1; second < seconds; second++) {
        const pack = sample(second);
        for (const enemy of pack) {
          const mutations = mutationsOf(enemy);
          assert.equal(isBoss(enemy), false);
          if (wave <= 3) {
            assert.equal(mutations.length, 0);
            assert.equal(enemy.hp, enemy.charger ? early[wave - 1].chargerHP : baseHP[enemy.kind]);
          }
          if (!mutations.length) continue;
          assert.notEqual(enemy.kind, 'mite');
          assert.ok(mutations.length <= 2);
          assert.equal(new Set(mutations).size, mutations.length, 'A double elite uses distinct mutations');
          assert.ok(mutations.every(id => mutationIds.includes(id)));
          if (wave === 4) {
            eliteOnFour = true;
            assert.equal(mutations.length, 1);
          }
          if (mutations.length === 2) sawDouble = true;
          for (const id of mutations) found.add(id);
        }
        const minimumCost = pack.reduce((sum, enemy) =>
          sum + cost(enemy) + Number(mutationsOf(enemy).length > 0), 0);
        assert.ok(minimumCost <= budget, 'Every elite upgrade spends some of the same pack budget');
      }
    }
    assert.ok(eliteOnFour, 'Elites are part of Wave 4 regular reinforcements');
    assert.ok(sawDouble, 'Later overtime can produce a double elite');
    assert.deepEqual([...found].sort(), [...mutationIds].sort());
  });

  test(`${site}: named bosses rotate on 5/10/15 and appear once per milestone`, () => {
    const game = harness({ site });
    const entered = [];
    for (let wave = 1; wave <= 20; wave++) {
      game.goTo(wave);
      if (wave % 5 !== 0) {
        for (let frame = 0; frame < 8 / dt; frame++) {
          game.step();
          assert.equal(game.enemies().some(isBoss), false);
          game.replace([]);
        }
        continue;
      }
      const boss = openingBoss(game, wave);
      assert.ok(boss.bossName?.trim(), 'A boss has a visible name, not just an enemy kind');
      assert.equal(mutationsOf(boss).length, 0);
      assert.ok(Number.isSafeInteger(boss.threat) && boss.threat > 0, 'A boss carries its paid deployment charge');
      // The spawn and its first movement may share a tick.
      if (site === 'flats') assert.ok(Math.hypot(boss.x, boss.z) >= 12 - .25, 'Enter outside the live view');
      entered.push([boss.bossId, boss.bossName]);
      for (let frame = 0; frame < 42 / dt; frame++) {
        game.step();
        const bosses = Array.from(game.enemies()).filter(isBoss);
        assert.equal(bosses.length, 1, 'No duplicate encounter');
        assert.equal(bosses[0], boss, 'No replacement encounter');
        assert.equal(game.run('combat.event'), null, 'The boss replaces the regular wave event');
        assert.ok(game.enemies().length <= cap);
        game.replace([boss]);
      }
    }
    assert.equal(new Set(entered.slice(0, 3).map(([id]) => id)).size, 3);
    assert.equal(new Set(entered.slice(0, 3).map(([, name]) => name)).size, 3);
    assert.deepEqual(entered[3], entered[0]);
  });

  test(`${site}: the boss charge and early escorts draw from one smaller escort budget`, () => {
    const game = harness({ site });
    game.goTo(4);
    const regularTotal = game.run('combat.deployment.total');
    game.goTo(5);
    const boss = openingBoss(game, 5);
    const total = game.run('combat.deployment.total');
    assert.ok(total - boss.threat < regularTotal, 'The milestone has a smaller budget for escorts');
    assert.ok(until(game, 8, () => game.enemies().find(e => !isBoss(e) && e.threat > 0),
      'The opening boss wave should frontload paid escorts'));
    const paid = game.enemies().reduce((sum, enemy) => sum + enemy.threat, 0);
    assert.equal(total - game.run('combat.deployment.remaining'), paid,
      'The boss is charged once and escort spending uses the same finite budget');
  });

  test(`${site}: Wave 100 and 200 bosses deploy only a small opening escort force`, () => {
    function opening(wave) {
      const game = harness({ site });
      game.run(`combatStartWave(${wave - 1}); sim.p.inv = Infinity;`);
      const total = game.run('combat.deployment.total');
      let boss, escortThreat = 0;
      for (let frame = 0; frame < Math.round(15 / dt); frame++) {
        game.step();
        for (const enemy of game.enemies()) {
          if (isBoss(enemy)) {
            boss ??= enemy;
            assert.equal(enemy, boss, `Wave ${wave} cannot deploy another boss`);
            continue;
          }
          escortThreat += enemy.threat;
          assert.equal(game.damage(enemy, 1000), true, 'Clear each escort promptly so capacity cannot delay deployment');
        }
        game.deaths();
      }
      assert.ok(boss?.hp > 0 && escortThreat > 0, `Wave ${wave} deploys one live boss with paid escorts`);
      assert.equal(game.run('combat.deployment.remaining'), 0,
        `Wave ${wave} exhausts its escort budget in the first 15 seconds`);
      assert.equal(boss.threat + escortThreat, total, `Wave ${wave} charges only the boss and successfully deployed escorts`);

      for (let frame = 0; frame < Math.round(15 / dt); frame++) {
        game.step();
        const enemies = game.enemies();
        assert.ok(enemies.length === 1 && enemies[0] === boss, `Wave ${wave} has no late escort trickle`);
      }
      assert.equal(game.offer(), null, 'The live boss still blocks the offer');
      return { total, escortThreat };
    }

    const early = opening(5), late = opening(100), later = opening(200);
    assert.ok(early.total < late.total && late.total < later.total, 'Total paid threat keeps rising in overtime');
    for (const { escortThreat } of [late, later]) {
      assert.ok(escortThreat <= 2 * early.escortThreat, 'Late escorts stay within twice the opening boss escort budget');
    }
  });
}

function isolatedElite(id) {
  const game = harness({ site: 'flats' });
  for (let wave = 4; wave <= 12; wave++) {
    game.goTo(wave);
    if (wave % 5 === 0) continue;
    for (let second = 1; second < seconds - 8; second++) {
      game.run(`sim.time = combat.wave * ${seconds} + ${second}; combat.deployment.elapsed = ${second};`);
      game.replace([]);
      game.run('combatSpawn(combat.tuning);');
      const elite = game.enemies().find(e => mutationsOf(e).length === 1 && mutationsOf(e)[0] === id);
      if (!elite) continue;
      game.replace([elite]);
      game.run('combat.spawn = Infinity;');
      Object.assign(elite, { x: 6, z: 0 });
      game.player.inv = 0;
      return { game, elite };
    }
  }
  assert.fail(`Missing a single ${id} elite in regular reinforcements`);
}

test('Armored reduces hits without immunity; Regenerating restores only missing hull', () => {
  {
    const { game, elite } = isolatedElite('armored');
    const before = elite.hp;
    assert.equal(game.damage(elite, before / 2), false);
    assert.ok(elite.hp < before && elite.hp > before / 2);
    assert.equal(game.damage(elite, before * 100), true);
    game.deaths();
    assert.equal(game.enemies().length, 0);
  }
  {
    const { game, elite } = isolatedElite('regenerating');
    game.player.inv = Infinity;
    const full = elite.hp;
    game.damage(elite, full / 2);
    const wounded = elite.hp;
    until(game, 5, () => elite.hp > wounded, 'An unpressured regenerating elite must recover');
    for (let i = 0; i < 4 / dt && !game.offer(); i++) {
      game.step();
      assert.ok(elite.hp <= full + 1e-9, 'Regeneration never exceeds starting hull');
    }
  }
});

test('Explosive leaves a delayed threat on defeat; Volatile arms while still alive at low hull', () => {
  for (const id of ['explosive', 'volatile']) {
    const { game, elite } = isolatedElite(id);
    const originalHull = game.player.hp;
    Object.assign(elite, { x: 1.7, z: 0 });
    if (id === 'explosive') {
      assert.equal(game.damage(elite, elite.hp * 100), true);
      game.deaths();
      assert.ok(!game.enemies().includes(elite));
    } else {
      assert.equal(game.damage(elite, elite.hp * .8), false);
      game.step();
      assert.ok(game.enemies().includes(elite));
    }
    assert.equal(game.player.hp, originalHull, `${id} must warn before damaging hull`);
    const tell = until(game, 1, () => game.strikes().find(s => s.at > game.run('sim.time')),
      `${id} must schedule an avoidable threat`);
    // Stay inside the danger radius without overlapping a live host.
    Object.assign(game.player, { x: tell.x - Math.min(tell.r * .8, 1.25), z: tell.z });
    until(game, 4, () => {
      if (elite.hp > 0) Object.assign(elite, { x: game.player.x + 1.25, z: game.player.z });
      return game.player.hp < originalHull;
    }, `${id} threat must damage hull when not dodged`);
    assert.ok(game.run('sim.time') >= tell.at - dt, 'The warning cannot hit before it resolves');
  }
});

test('an occupied hostile warning slot does not silently discard an Explosive death', () => {
  const { game, elite } = isolatedElite('explosive');
  const hull = game.player.hp;
  Object.assign(elite, { x: 1.7, z: 0 });
  // A genuine warning that occupies the hostile lane without threatening the rig.
  game.run('combatArtillery(combat.tuning, { x: -12, z: 0 });');
  const shell = game.strikes().find(s => s.kind === 'artillery');
  assert.ok(shell && shell.at > game.run('sim.time'));
  assert.equal(game.damage(elite, elite.hp * 100), true);
  game.deaths();
  assert.ok(!game.enemies().includes(elite));
  assert.ok(game.strikes().includes(shell), 'An explosive defeat does not erase the already-visible warning');

  const tell = until(game, 5, () => {
    assert.equal(game.player.hp, hull, 'A blocked warning may be delayed, but never replaced with instant damage');
    const blasts = game.strikes().filter(s => s.kind === 'elite-burst');
    assert.ok(blasts.length <= 1, 'One defeat creates at most one blast warning');
    return blasts[0];
  }, 'The blast must warn promptly once there is room, or safely coexist with the shell');
  assert.ok(tell.at - game.run('sim.time') >= .5, 'The new warning leaves time to move');
  assert.deepEqual([tell.x, tell.z], [elite.x, elite.z], 'The new warning is fixed at the point of defeat');
  until(game, 3, () => {
    if (game.run('sim.time') < tell.at - 1e-8) assert.equal(game.player.hp, hull);
    return game.player.hp < hull;
  }, 'Standing in the warned area must still cost hull');
  assert.equal(game.player.hp, hull - 1);
});

function isolateBoss(wave, options) {
  const game = harness(options);
  game.goTo(wave);
  const boss = openingBoss(game, wave);
  game.replace([boss]);
  game.run('sim.strikes.length = 0; combat.spawn = Infinity;');
  return { game, boss };
}

function bossWarning(game, boss) {
  const pending = () => {
    game.replace([boss]); // Exclude contact, ordinary artillery and escorts from this probe.
    const shots = Array.from(game.strikes()).filter(s => s.kind !== 'artillery');
    return shots.length && shots;
  };
  const shots = until(game, 12, pending, `Expected a warning from ${boss.bossId}`);
  assert.ok(shots.every(s => s.at > game.run('sim.time')), 'A warning precedes its impact');
  return shots;
}

test('boss tells create distinct, avoidable player damage footprints', () => {
  // Replay production impact resolution on a grid. This compares actual unsafe
  // positions, not the names of effects, without body contact or weapon damage.
  const silhouettes = [];
  for (const wave of [5, 10, 15]) {
    const { game, boss } = isolateBoss(wave, { site: 'flats' });
    const warnings = bossWarning(game, boss);
    const sampleImpact = game.run(`(shots, x, z) => {
      sim.strikes.splice(0, sim.strikes.length, ...shots.map(shot => ({ ...shot })));
      Object.assign(sim.p, { x, z, hp: fieldHull, inv: 0 });
      for (let i = 0; sim.strikes.length && i < 720; i++) {
        combatStepOrdnance();
        sim.time += dt;
      }
      return sim.p.hp < fieldHull;
    }`);
    const now = game.run('sim.time');
    const origin = warnings[0];
    const local = [];
    for (let z = -8; z <= 8; z++) {
      for (let x = -8; x <= 8; x++) {
        game.run(`sim.time = ${now}`);
        local.push(sampleImpact(warnings, origin.x + x, origin.z + z));
      }
    }
    assert.ok(local.includes(true), `${boss.bossId} can hit without contact`);
    assert.ok(local.includes(false), `${boss.bossId} has a safe path`);
    silhouettes.push(local.join());
  }
  assert.equal(new Set(silhouettes).size, 3, 'The three bosses must not merely rename the same damage footprint');
});

test('sustained close-range damage lets the Collector resolve its attack but can still defeat it', () => {
  const { game, boss } = isolateBoss(15, { site: 'range' });
  assert.equal(boss.bossId, 'collector');
  const initialHP = boss.hp;
  const playerHull = game.player.hp;
  game.player.inv = 0;

  const grunt = game.run("combatAddEnemy(combat.tuning, 'normal', 0, -6)");
  const gruntHP = grunt.hp;
  assert.equal(game.damage(grunt, .25), false);
  assert.equal(grunt.hp, gruntHP - .25, 'Normal enemies take the full hit during a boss wave');
  assert.equal(game.damage(grunt, 3), true, 'The same burst can still kill a normal enemy immediately');
  game.deaths();

  let nextHit = game.run('sim.time');
  let tell, resolved, defeated;
  for (let frame = 0; frame < Math.round(12 / dt) && !defeated; frame++) {
    // Hold the boss in range and outside body contact, even after the pull.
    Object.assign(boss, { x: 6, z: 0 });
    const now = game.run('sim.time');
    if (now >= nextHit - 1e-8) {
      defeated = game.damage(boss, 3);
      if (defeated) assert.ok(resolved, 'Sustained fire must not kill the Collector before its first snap');
      game.deaths();
      nextHit += .19;
    }
    game.step();
    tell ??= game.strikes().find(s => s.kind === 'collector' && s.owner === boss);
    if (!resolved && game.player.hp < playerHull) {
      assert.ok(tell && game.run('sim.time') >= tell.at - 1e-8, 'Only a resolved signature attack should cost hull');
      assert.ok(Math.hypot(game.player.x, game.player.z) > .1, 'The signature attack pulls the rig before the snap');
      assert.ok(boss.hp > 0 && boss.hp < initialHP, 'The Collector still takes real damage before the attack resolves');
      resolved = true;
    }
  }
  assert.ok(resolved, 'The Collector must complete a tell, pull and snap under sustained fire');
  assert.ok(defeated && !game.enemies().includes(boss), 'The same sustained damage can win the encounter');
});

test('Final Disposition executes a low-hull boss without weakening an already lethal hit', () => {
  for (const equipped of [false, true]) {
    for (const hp of [.05, .10]) {
      const { game, boss } = isolateBoss(5);
      Object.assign(boss, { hp, damageAllowance: 0, damageTime: game.run('sim.time') });
      if (equipped) {
        game.run(`fieldMods.push({ ...fieldModCatalog.universal.find(mod => mod.id === 'guillotine'), rank: 1 });`);
      }
      // With no allowance, an ordinary 1.5 hit deals .075. At .10 hull
      // only the direct-hit execution should finish the non-charger boss.
      const lethal = hp === .05 || equipped;
      const description = `${hp} hull, Final Disposition ${equipped ? 'equipped' : 'unequipped'}`;
      assert.equal(game.damage(boss, 1.5), lethal, description);
      game.deaths();
      assert.equal(game.enemies().includes(boss), !lethal, description);
    }
  }
});

test('a full Flats roster can recycle ordinary enemies but not its boss', () => {
  const { game, boss } = isolateBoss(5, { site: 'flats' });
  game.setView(() => false);
  game.run(`for (let i = 1; i < ${cap}; i++) combatAddEnemy(combat.tuning, 'normal', 25 + i % 10, i % 13 - 6);
    combat.spawn = 0;
    combat.deployment.available = Math.min(3, combat.deployment.remaining);`);
  boss.x = 300;
  const previous = Array.from(game.enemies());
  for (let i = 0; i < 4 / dt; i++) {
    game.step();
    assert.ok(game.enemies().length <= cap, 'Boss, escorts and ordinary enemies share the cap');
    assert.ok(game.enemies().includes(boss), 'The farthest offscreen boss may not be recycled');
  }
  assert.ok(previous.some(e => e !== boss && !game.enemies().includes(e)), 'Exercise actual recycling');
  assert.equal(game.run('score'), 0);
});

function wallet(game) {
  const raw = game.store.get('omarchy-game:excessive-measures:procurement');
  return raw ? JSON.parse(raw).credits : 0;
}

test('a boss survives past 60 seconds and blocks extraction until defeated', async () => {
  const { game, boss } = isolateBoss(5);
  game.run('combat.deployment.remaining = combat.deployment.available = 0;');
  const warnings = bossWarning(game, boss);
  const strike = game.run(`combatScheduleStrike('mortar', 0, 0, 120, 1, 1)`);
  const full = boss.hp;
  assert.equal(game.damage(boss, full / 10), false);
  assert.ok(boss.hp > 0 && boss.hp < full, 'The live boss accepts nonlethal damage');
  game.run(`const deadline = 5 * ${seconds};
    const shift = deadline - dt / 2 - sim.time;
    for (const pending of sim.strikes) {
      pending.start += shift;
      pending.at += shift;
    }
    sim.time = deadline - dt / 2;
    combat.deployment.elapsed = 60 - dt / 2;`);
  game.step();
  assert.ok(game.run('sim.time') >= 5 * seconds, 'Cross the old absolute Wave 5 deadline');
  assert.ok(game.enemies().includes(boss), 'The old time boundary cannot retire the boss');
  assert.ok(warnings.every(warning => game.strikes().includes(warning)), 'Crossing 60 seconds does not cancel its attack');
  assert.ok(game.strikes().includes(strike), 'Crossing 60 seconds does not clear unrelated player ordnance');
  assert.equal(game.offer(), null);
  assert.equal(game.resolve('extract'), false);
  assert.equal(game.run('score'), 0);

  assert.equal(game.damage(boss, boss.hp * 1000), true);
  game.deaths();
  const offer = until(game, 5, () => game.offer(), 'Defeating the last hostile allows the field offer');
  assert.equal(offer?.wave, 5);
  assert.equal(offer.choices.length, 3);
  assert.equal(offer.canExtract, true);
  assert.ok(!game.enemies().includes(boss));
  assert.ok(warnings.every(warning => !game.strikes().includes(warning)));
  assert.equal(game.run('score'), 1);
  assert.equal(game.resolve('extract'), true);
  await game.receipt();
  assert.equal(wallet(game), game.run('5 * PART_ECONOMY.wave + PART_ECONOMY.extraction') + 15);
  assert.deepEqual(game.value('newlyUnlocked'), [boss.bossId]);
});

test('retry clears a live boss and pending attack, then schedules the same first encounter again', () => {
  const { game, boss } = isolateBoss(5);
  assert.ok(bossWarning(game, boss).length);
  game.reset();
  assert.equal(game.run('sim.time'), 0);
  assert.equal(game.run('combat.wave'), 0);
  assert.equal(game.enemies().length, 0);
  assert.equal(game.strikes().length, 0);
  assert.equal(game.run('score'), 0);
  game.goTo(5);
  const nextBoss = openingBoss(game, 5);
  assert.equal(nextBoss.bossId, boss.bossId);
  assert.notEqual(nextBoss, boss);
});

function defeatAndLose(game, boss) {
  assert.equal(game.damage(boss, boss.hp * 100), true, 'Ordinary combat damage can finish a boss');
  game.deaths();
  game.deaths();
  assert.ok(!game.enemies().includes(boss));
  game.run("combatAddEnemy(combat.tuning, 'normal', -12, -5);");
  game.run('combat.spawn = 0;');
  for (let i = 0; i < 8 / dt; i++) {
    game.step();
    assert.ok(!game.enemies().some(isBoss), 'A defeated boss does not respawn in its wave');
  }
  game.player.hp = 0;
  game.step();
  assert.equal(game.run('state'), 'over', 'File results through the genuine failed-run debrief');
}

test('each boss defeat pays once and unlocks exactly its own research file, even on a loss', async () => {
  const store = new Map();
  const discoveries = new Set();
  for (const wave of [5, 10, 15]) {
    const { game, boss } = isolateBoss(wave, { store });
    const previousWallet = wallet(game);
    assert.deepEqual(game.value('newlyUnlocked'), [], 'An encounter alone grants no research');
    defeatAndLose(game, boss);
    await game.receipt();
    const ordinary = game.run(`Math.floor(score / PART_ECONOMY.killsPerCredit) + combat.wave * PART_ECONOMY.wave`);
    assert.equal(wallet(game) - previousWallet - ordinary, 15, 'A boss defeat adds exactly 15 parts credits');
    const after = wallet(game);
    game.run('finish(false);');
    await game.receipt();
    assert.equal(wallet(game), after, 'Re-entering debrief cannot pay a second time');
    const files = game.value('newlyUnlocked');
    assert.equal(files.length, 1, `Only one file unlocks for ${boss.bossId}`);
    const [file] = files;
    assert.ok(!discoveries.has(file), 'Other encounters have distinct files');
    discoveries.add(file);
    game.run('buildResearchLedger()');
    const ledger = game.elements.get('research-ledger');
    const listed = ledger.children.flatMap(group => group.children.map(node => node.dataset.researchId));
    assert.ok(listed.includes(file), 'The new protocol appears in the Research Dept ledger');

    const reloaded = harness({ store });
    reloaded.run('syncDisciplines()');
    assert.deepEqual(reloaded.value('researchFileIds.filter(id => protocolUnlocked(id, disciplineProgress)).sort()'),
      [...discoveries].sort(), 'Only defeated bosses are unlocked after reload');
    reloaded.run('id => equipResearchProtocol(id)')(file);
    assert.equal(reloaded.run('equippedProtocol'), file, 'The discovery is an equippable protocol');
  }
  assert.equal(discoveries.size, 3);
});

test('seeded boss defeats cannot change career credits or discoveries', async () => {
  const store = new Map([['omarchy-game:excessive-measures:procurement', '{"credits":17,"owned":[]}']]);
  const snapshot = Array.from(store);
  const { game, boss } = isolateBoss(5, { store, fixedSeed: true });
  defeatAndLose(game, boss);
  await game.receipt();
  assert.deepEqual(Array.from(store), snapshot);
  assert.deepEqual(game.value('newlyUnlocked'), []);
});

test('Electrified threatens a living player outside contact range; Teleporting blinks in one tick', () => {
  {
    const { game, elite } = isolatedElite('electrified');
    const hull = game.player.hp;
    until(game, 8, () => {
      // Keep contact from accounting for any hull loss.
      Object.assign(elite, { x: 2.2, z: 0 });
      return game.player.hp < hull;
    }, 'A living electrified elite must damage the rig without body contact');
    assert.ok(elite.hp > 0);
  }
  {
    const { game, elite } = isolatedElite('teleporting');
    game.player.inv = Infinity;
    let blinked = false;
    for (let i = 0; i < 8 / dt && !blinked; i++) {
      // Hold midrange so regular pursuit does not walk the elite through the
      // rig while the ability's initial cooldown ticks down.
      Object.assign(elite, { x: 4.5, z: 0 });
      const { x, z } = elite;
      game.step();
      blinked = Math.hypot(elite.x - x, elite.z - z) > 1;
    }
    assert.ok(blinked, 'A blink is a visible discontinuity, not a fast walk');
    assert.ok(elite.hp > 0);
    assert.ok(Math.hypot(elite.x - game.player.x, elite.z - game.player.z) > .81,
      'Teleporting may flank the rig but must not materialize on top of it');
  }
});
