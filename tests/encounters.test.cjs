const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
const from = source.indexOf('const combatWaves');
const to = source.indexOf('const fieldMaxHP', from);
assert.ok(from >= 0 && to > from, 'Expected the standalone combat rules in index.html');
const rules = new vm.Script(source.slice(from, to));
const dt = 1 / 60;
const sampleSeconds = 60;
const cap = 100;
const sites = ['range', 'flats'];
const specials = ['artillery', 'shepherd', 'splitter', 'broodmother'];
const knownKinds = new Set(['normal', 'charger', 'mite', ...specials]);
const kindOf = e => e.kind ?? (e.charger ? 'charger' : 'normal');

function harness(site, seed = 37, {
  stock = false, isOnscreen = () => false, wasPressed = () => false, fx = () => {},
} = {}) {
  let held, entropy = seed;
  const context = vm.createContext({
    kit: stock ? 0 : 1, score: 0, shake: 0, activeProtocol: 'none', dt,
    random() {
      entropy = (Math.imul(entropy, 1664525) + 1013904223) >>> 0;
      return entropy / 2 ** 32;
    },
    isHeld: action => Array.isArray(held) ? held.includes(action) : action === held,
    flatsSpawnView: () => isOnscreen,
    wasPressed,
    targetingMode: () => 'proximity',
    payloadMode: () => 'pool',
    reactionMode: () => 'blast',
    usesCryo: () => false,
    usesTrail: () => false,
    usesArc: () => false,
    usesShards: () => false,
    fx,
    sound() {},
    noise() {},
    finish() {},
  });
  rules.runInContext(context);
  const run = (code, options) => vm.runInContext(code, context, options);
  const step = run('() => stepCombat(dt)');
  const enemies = run('() => sim.enemies');
  const replace = run('list => sim.enemies.splice(0, sim.enemies.length, ...list)');
  const damage = run('(enemy, amount, continuous = false) => combatDamage(enemy, amount, false, continuous)');
  const deaths = run('() => combatDeaths()');
  const skip = run("() => resolveOffer('skip')");
  const offer = run('() => fieldOffer');
  const stopSpawns = run('() => { combat.spawn = Infinity; }');
  const reset = run(stock ? 'site => resetCombat(site)' :
    'site => { resetCombat(site); combat.fire = combat.special = Infinity; }');
  const clearedOffer = run(`() => {
    sim.strikes.length = 0;
    combat.spawn = Infinity;
    combatOffer();
  }`);
  const sample = run(`second => {
    combat.spawn = Infinity;
    combat.deployment.remaining = combat.deployment.total;
    sim.enemies.length = sim.strikes.length = 0;
    combat.deployment.elapsed = second - dt;
    sim.time = combat.wave * ${sampleSeconds} + second - dt;
    stepCombat(dt);
    // Sample the regular pack at this event/time, independently of the wave
    // ledger and independent boss deployment.
    if ((combat.wave + 1) % 5 !== 0) combatSpawn(combat.tuning);
    return sim.enemies;
  }`);
  reset(site);
  return {
    run, step, enemies, replace, damage, deaths, offer, skip, stopSpawns, sample,
    reset() {
      entropy = seed;
      held = undefined;
      reset(site);
    },
    hold(direction) { held = direction; },
    advance() {
      replace([]);
      clearedOffer();
      assert.equal(offer()?.wave, run('combat.wave + 1'));
      assert.equal(skip(), true);
    },
  };
}

// Get real spawn-initialized enemies without assuming spawn weights, cooldown fields,
// or the exact wave when a later archetype unlocks.
function findEnemy(game, kind, waveLimit = 8) {
  for (let wave = 0; wave < waveLimit; wave++) {
    for (let second = 1; second < sampleSeconds; second++) {
      const match = game.sample(second).find(e => kindOf(e) === kind);
      if (match) {
        game.stopSpawns();
        game.replace([match]);
        return match;
      }
    }
    game.advance();
  }
  assert.fail(`No ${kind} spawned in the first ${waveLimit} waves`);
}

function stepUntil(game, frames, condition) {
  for (let i = 0; i < frames; i++) {
    game.step();
    const result = condition();
    if (result) return result;
  }
}

function ledger(game) {
  return game.run('({ ...combat.deployment })');
}

function nextDeployment(game) {
  let before = game.run('combat.spawn');
  const ticked = stepUntil(game, 2 / dt, () => {
    const after = game.run('combat.spawn');
    const tick = after > before + dt;
    before = after;
    return tick;
  });
  assert.ok(ticked, 'Expected the next one-second deployment tick');
}

function assertNear(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-7, `${message}: expected ${expected}, got ${actual}`);
}

const released = (before, after) => before.remaining - after.remaining + after.available - before.available;

test('Wave 1 does not open an offer at the old 60-second deadline with a living hostile', () => {
  for (const site of sites) {
    const game = harness(site);
    game.stopSpawns();
    const straggler = game.run(`sim.p.inv = Infinity;
      sim.time = 60 - dt / 2;
      combatAddEnemy(combat.tuning, 'normal', -12, -5);`);
    game.step();
    assert.ok(game.run('sim.time') >= 60, `${site}: cross the old deadline`);
    assert.ok(game.enemies().includes(straggler) && straggler.hp > 0, `${site}: keep the hostile alive`);
    assert.equal(game.offer(), null, `${site}: the clock alone cannot open an offer`);
  }
});

for (const site of sites) {
  test(`${site}: release budget/60 each tick and add half paid defeats to only the next tick`, () => {
    const game = harness(site);
    game.run('sim.p.inv = Infinity;');
    const spawned = new Set();
    const observe = () => game.enemies().forEach(e => spawned.add(e));
    // Ignore any initial field seed; compare consecutive complete deployment ticks.
    nextDeployment(game);
    observe();
    const { total } = ledger(game);
    assert.ok(Number.isSafeInteger(total) && total > 0);
    for (let index = 0; index < 3; index++) {
      const before = ledger(game);
      nextDeployment(game);
      observe();
      assertNear(released(before, ledger(game)), total / 60, 'The base release carries fractional threat');
    }
    const target = game.enemies().find(e => e.threat > 0);
    assert.ok(target, 'A real deployment must have produced paid threat');
    const beforeDefeat = ledger(game);
    assert.equal(game.damage(target, 1000), true);
    game.deaths();
    game.deaths();
    const afterDefeat = ledger(game);
    assert.equal(afterDefeat.defeated, target.threat, 'A paid defeat enters the next-tick accumulator once');
    assert.equal(afterDefeat.remaining, beforeDefeat.remaining);
    assert.equal(afterDefeat.available, beforeDefeat.available, 'Kills do not release threat immediately');

    nextDeployment(game);
    observe();
    const afterBonus = ledger(game);
    assertNear(released(afterDefeat, afterBonus), total / 60 + target.threat / 2, 'Release the 50% acceleration');
    assert.equal(afterBonus.defeated, 0);
    nextDeployment(game);
    observe();
    assertNear(released(afterBonus, ledger(game)), total / 60, 'The kill credit is not added again');

    // Clear each new pack using the real damage/death path. Accelerating the
    // whole wave must not create extra paid enemies beyond the original budget.
    const offer = stepUntil(game, 70 / dt, () => {
      observe();
      for (const e of game.enemies()) game.damage(e, 1000);
      game.deaths();
      const { remaining, available } = ledger(game);
      assert.ok(remaining >= -1e-7 && available >= -1e-7 && available <= remaining + 1e-7);
      return game.offer();
    });
    assert.equal(offer?.wave, 1);
    assertNear([...spawned].reduce((sum, e) => sum + e.threat, 0), total, 'Paid deployments exactly exhaust the budget');
    assert.equal(offer.canExtract, false);
    assert.equal(game.skip(), true);
    let previous = total;
    for (let wave = 2; wave <= 4; wave++) {
      const start = ledger(game);
      assert.ok(Number.isSafeInteger(start.total) && start.total > previous,
        `Wave ${wave} starts with a larger finite budget`);
      assert.equal(start.remaining, start.total);
      assert.deepEqual([start.elapsed, start.clear, start.defeated], [0, 0, 0], 'Do not carry a cleared ledger into the next wave');
      previous = start.total;
      if (wave < 4) game.advance();
    }
  });

  test(`${site}: undispatched threat and surviving stragglers gate a short clear pause`, () => {
    const game = harness(site);
    game.run(`sim.p.inv = Infinity;
      combat.spawn = Infinity;
      Object.assign(combat.deployment, { remaining: 1, available: 1, elapsed: 60 - dt });`);
    game.step();
    assert.equal(game.offer(), null, 'An empty field does not clear while threat is still undispatched');
    assert.equal(ledger(game).clear, 0);
    game.run('combat.spawn = 0;');
    const straggler = stepUntil(game, 2 / dt, () => game.enemies().find(e => e.threat > 0));
    assert.ok(straggler, 'The final single threat point is deployable');
    assertNear(ledger(game).remaining, 0, 'The last purchase exhausts the budget');
    Object.assign(straggler, { x: site === 'flats' ? 42 : 12, z: -5 });
    for (let i = 0; i < 2 / dt; i++) game.step();
    assert.ok(ledger(game).elapsed > 60 && game.enemies().includes(straggler));
    assert.equal(ledger(game).clear, 0);
    assert.equal(game.offer(), null, 'Even one distant survivor prevents clearing');
    assert.ok(stepUntil(game, 20 / dt, () => Math.hypot(straggler.x, straggler.z) < 3),
      'The last enemy must keep approaching after deployments end');

    assert.equal(game.damage(straggler, 1000), true);
    game.deaths();
    game.step();
    const pause = ledger(game).clear;
    assert.ok(pause > .1 && pause <= 5, 'A short, observable victory pause begins before the offer');
    assert.equal(game.offer(), null);
    assert.equal(game.skip(), false, 'The victory pause is not yet an offer');
    const quietFrames = Math.floor(pause / 2 / dt);
    for (let i = 0; i < quietFrames; i++) {
      game.step();
      assert.equal(game.enemies().length, 0, 'Keep the victory field empty');
      assert.equal(game.offer(), null, 'A pause cannot be skipped by the next simulation tick');
    }
    const offer = stepUntil(game, 5 / dt, () => game.offer());
    assert.equal(offer?.wave, 1);
    assert.equal(offer.choices.length, 3);
  });

  test(`${site}: a blocked deployment at cap spends nothing and retries when a slot opens`, () => {
    const game = harness(site, 37, { isOnscreen: (_, __, enemy) => Boolean(enemy) });
    game.run(`sim.p.inv = Infinity;
      combat.spawn = 0;
      combat.deployment.available = 3;`);
    const crowd = fillers(cap).map((e, index) => ({ ...e, kind: 'normal', threat: 1, x: -10 - (index % 5) * .5 }));
    game.replace(crowd);
    const before = ledger(game);
    game.step();
    assert.equal(ledger(game).remaining, before.remaining, 'A failed deployment leaves the threat available');
    assert.equal(ledger(game).defeated, 0);
    assert.ok(crowd.every(e => game.enemies().includes(e)), 'Visible enemies cannot be replaced to make room');
    assert.equal(game.run('score'), 0);

    assert.equal(game.damage(crowd[0], 1000), true);
    game.deaths();
    const ready = ledger(game);
    const newcomer = stepUntil(game, 2 / dt, () => game.enemies().find(e => !crowd.includes(e)));
    assert.ok(newcomer?.threat > 0, 'Spent threat must correspond to an actual arrival when capacity returns');
    assertNear(ready.remaining - ledger(game).remaining, newcomer.threat, 'Only the successful purchase is charged');
    assert.equal(game.enemies().length, cap);
    assert.equal(game.run('score'), 1);
  });
}

test('Flats recycling charges only the new arrival and never credits the removed threat as defeated', () => {
  const crowd = fillers(cap).map(e => ({ ...e, kind: 'normal', threat: 1 }));
  const recyclable = crowd[0];
  const game = harness('flats', 37, { isOnscreen: (_, __, enemy) => Boolean(enemy && enemy !== recyclable) });
  game.replace(crowd);
  game.run('sim.p.inv = Infinity; combat.spawn = 0; combat.deployment.available = 3;');
  const before = ledger(game);
  game.step();
  const newEnemies = game.enemies().filter(e => !crowd.includes(e));
  assert.ok(!game.enemies().includes(recyclable), 'The setup exercises an actual offscreen replacement');
  assert.ok(newEnemies.length > 0 && newEnemies.every(e => e.threat > 0));
  assert.ok(game.enemies().length <= cap);
  const after = ledger(game);
  assertNear(before.remaining - after.remaining, newEnemies.reduce((sum, e) => sum + e.threat, 0),
    'Charge the successfully deployed replacement, once');
  assert.equal(after.defeated, 0, 'Recycling gives no deployment acceleration');
  assert.equal(game.run('score'), 0, 'Recycling gives no kill credit');
});

test('Flats keeps paid offscreen enemies at cap and charges only an arrival after a real defeat', () => {
  const isOnscreen = (x, z) => Math.hypot(x, z) < 8;
  const game = harness('flats', 37, { isOnscreen });
  // Retain the normal Wave 1 roster, but give real deployments enough budget
  // to fill 100 slots while still having threat left to spend.
  game.run('sim.p.inv = Infinity; combat.deployment.total = combat.deployment.remaining = 600;');
  assert.ok(stepUntil(game, 30 / dt, () => game.enemies().length === cap));
  const paid = Array.from(game.enemies());
  assert.ok(paid.every(e => e.threat > 0));
  paid.forEach((e, i) => Object.assign(e, { x: 30 + i % 10, z: i % 17 - 8 }));
  assert.ok(paid.every(e => !isOnscreen(e.x, e.z)));
  const full = ledger(game);
  assert.ok(full.remaining > 0, 'The full roster must actually block a pending purchase');

  nextDeployment(game);
  assert.equal(game.enemies().length, cap);
  assert.ok(paid.every(e => game.enemies().includes(e)), 'A paid enemy cannot be recycled just because it is offscreen');
  assert.equal(ledger(game).remaining, full.remaining);
  assert.equal(ledger(game).defeated, 0);
  assert.equal(game.run('score'), 0);

  const target = paid.find(e => e.kind === 'normal');
  assert.ok(target);
  assert.equal(game.damage(target, 1000), true);
  game.deaths();
  game.deaths();
  assert.equal(ledger(game).defeated, target.threat, 'A genuine defeat is counted once');
  nextDeployment(game);
  const newcomers = game.enemies().filter(e => !paid.includes(e));
  assert.equal(newcomers.length, 1);
  assert.ok(newcomers[0].threat > 0);
  assert.equal(full.remaining - ledger(game).remaining, newcomers[0].threat);
  assert.ok(paid.every(e => e === target || game.enemies().includes(e)));
  assert.equal(ledger(game).defeated, 0);
  assert.equal(game.run('score'), 1);
});

test('Range Wave 1: walking the stock Compactor clears the wave and outperforms standing still', () => {
  function play(walk) {
    const game = harness('range', 37, { stock: true });
    const loop = ['right', 'down', 'left', 'up'];
    const stepsPerLeg = Math.round(1 / dt);
    const maxSteps = Math.ceil(90 / dt);
    const finished = game.run('() => combat.done || fieldOffer !== null');
    for (let frame = 0; frame < maxSteps && !finished(); frame++) {
      // Walk a square on a fixed input schedule, with no dash or combat-state cues.
      if (walk && frame % stepsPerLeg === 0) game.hold(loop[Math.floor(frame / stepsPerLeg) % loop.length]);
      game.step();
    }
    return { hull: game.run('sim.p.hp'), time: game.run('sim.time'), cleared: game.offer()?.wave === 1 };
  }
  const stationary = play(false), walking = play(true);
  assert.ok(stationary.hull < harness('range').run('fieldHull'), 'Standing still must expose the stock rig to damage');
  assert.ok(walking.cleared && walking.hull > 0, `Walking must reach the real Wave 1 offer: ${JSON.stringify(walking)}`);
  assert.ok(!stationary.cleared || walking.hull > stationary.hull,
    'Walking must clear when standing cannot, or reach the offer with more hull');
});

function artilleryTell(game) {
  const initialHP = game.run('sim.p.hp');
  let artillery, sawOpening = false;
  for (let i = 0; i < 59 * 60 && !artillery; i++) {
    game.step();
    if (game.enemies().length === 0) continue;
    if (!sawOpening) {
      assert.ok(game.enemies().every(e => kindOf(e) === 'normal'), 'Keep the opening pack ordinary');
      sawOpening = true;
    }
    artillery = game.enemies().find(e => kindOf(e) === 'artillery');
    if (!artillery) game.replace([]);
  }
  assert.ok(artillery, 'A timed Wave 1 spawn must introduce artillery after the opening');
  game.replace([artillery]);
  game.stopSpawns();
  const tell = () => game.run("sim.strikes.find(s => s.kind === 'artillery')");
  const shot = tell() ?? stepUntil(game, 10 * 60, tell);
  assert.ok(shot, 'An isolated artillery must telegraph a shot');
  assert.equal(game.run('sim.p.hp'), initialHP, 'The warning itself must not hurt the player');
  assert.ok(shot.at > game.run('sim.time') + dt && shot.r > 0, 'A warning needs a future impact and a footprint');
  assert.ok(Math.hypot(shot.x, shot.z) < shot.r, 'The stationary player starts in the warned area');
  return { shot, initialHP, artillery };
}

test('the earned clear pause removes friendly combat effects only after hostile ordnance settles', () => {
  const effects = [];
  let dash = false;
  const game = harness('range', 37, {
    wasPressed: action => dash && action === 'action',
    fx: kind => effects.push(kind),
  });
  const { shot, initialHP, artillery } = artilleryTell(game);
  game.run(`
    combat.deployment.remaining = combat.deployment.available = 0;
    activeProtocol = 'gravity';
    fieldMods.push({ ...fieldModCatalog.universal.find(mod => mod.id === 'anchor'), rank: 2 });
  `);
  const loadout = () => Array.from(game.run("[kit, payloadMode(), reactionMode(), activeProtocol, combatModRank('anchor')]"));
  const equipped = loadout();
  assert.deepEqual(equipped, [1, 'pool', 'blast', 'gravity', 2]);
  const pool = game.run("combatZone('fire', 4, 0, 2, 5)");
  const orbital = game.run("(impactAt) => combatScheduleStrike('orbital', 4, 0, impactAt - sim.time + .45, 2, 1)")(shot.at);
  const strikes = game.run('sim.strikes');
  const zones = game.run('sim.zones');
  assert.ok(pool && orbital, 'Create a long-lived fire pool and a later friendly impact');

  assert.equal(game.damage(artillery, 1000), true);
  game.deaths();
  game.step();
  assert.equal(ledger(game).clear, 0, 'The last hostile shell still blocks the clear after its owner dies');
  assert.equal(game.run('sim.p.hp'), initialHP);
  assert.ok(strikes.includes(shot) && strikes.includes(orbital) && zones.includes(pool),
    'Do not clear pending combat effects before the hostile impact settles');

  assert.ok(stepUntil(game, 4 / dt, () => ledger(game).clear > 0), 'The hostile shell settles before the earned clear pause');
  assert.equal(game.run('sim.p.hp'), initialHP - 1, 'The hostile shell resolves normally instead of being discarded');
  const untilImpact = orbital.at - game.run('sim.time');
  assert.ok(untilImpact > 0, 'The friendly impact was still pending at the clear');
  assert.equal(game.offer(), null);
  const fieldIsQuiet = () => assert.deepEqual(Array.from(game.run('[sim.strikes.length, sim.zones.length]')), [0, 0],
    'The clear pause must have no queued strikes or transient zones');
  fieldIsQuiet();

  dash = true;
  game.step(); // Gravity and Portable Sinkhole would normally leave a zone on dash.
  dash = false;
  fieldIsQuiet();
  let pauseFrames = 1;
  const offer = stepUntil(game, 5 / dt, () => {
    pauseFrames++;
    fieldIsQuiet();
    return game.offer();
  });
  assert.equal(offer?.wave, 1);
  assert.ok(pauseFrames * dt > untilImpact, 'Observe the pause past the original impact time');
  assert.ok(!effects.includes('orbital'), 'The canceled friendly attack must not detonate during the pause');
  assert.deepEqual(loadout(), equipped, 'Clearing transient combat effects must keep equipped parts, protocol, and upgrades');
});

test('the last Flats artillery leaves its firing position once deployment is exhausted', () => {
  const game = harness('flats');
  const { artillery } = artilleryTell(game);
  game.run('sim.p.inv = Infinity; combat.deployment.remaining = combat.deployment.available = 0;');
  Object.assign(artillery, { x: 24, z: 0 });
  assert.ok(stepUntil(game, 20 / dt, () => Math.hypot(artillery.x, artillery.z) < 9),
    'The last artillery must advance even though the rig is already in shell range');
  assert.equal(game.offer(), null, 'Approaching artillery still blocks the clear');
  assert.equal(game.damage(artillery, 1000), true);
  game.deaths();
  const offer = stepUntil(game, 5 / dt, () => game.offer());
  assert.equal(offer?.wave, 1, 'Defeating the approaching artillery allows the clear and offer');
});

for (const site of sites) {
  test(`${site}: Wave 1 artillery hits if you stay and misses if you walk off the tell`, () => {
    const hold = harness(site);
    const dodge = harness(site);
    const staying = artilleryTell(hold);
    const moving = artilleryTell(dodge);
    const { x, z, r, at } = staying.shot;
    assert.deepEqual([moving.shot.x, moving.shot.z, moving.shot.r, moving.shot.at], [x, z, r, at]);

    dodge.hold('right');
    const n = Math.ceil((at - hold.run('sim.time')) / dt) + 1;
    for (let i = 0; i < n && hold.run('sim.time') < at; i++) {
      hold.step();
      dodge.step();
      if (hold.run('sim.time') < at - 1e-8) assert.equal(hold.run('sim.p.hp'), staying.initialHP);
      assert.deepEqual([moving.shot.x, moving.shot.z], [x, z], 'The target must not follow the moving player');
    }

    assert.ok(hold.run('sim.time') >= at, 'Reach the scheduled impact within Wave 1');
    assert.ok(hold.run('sim.p.hp') < staying.initialHP, 'Standing on the target must cost hull');
    assert.ok(Math.hypot(staying.artillery.x, staying.artillery.z) > 1, 'The damage must not be a contact hit');
    assert.ok(Math.hypot(dodge.run('sim.p.x') - x, dodge.run('sim.p.z') - z) > r);
    assert.equal(dodge.run('sim.p.hp'), moving.initialHP, 'Walking away must work without dash immunity');
    assert.equal(hold.run("sim.strikes.some(s => s.kind === 'artillery' && s.at <= sim.time)"), false);
  });
}

test('reset cancels armed enemy ordnance and restores the opening encounter', () => {
  const game = harness('range');
  const { shot } = artilleryTell(game);
  game.reset();
  assert.equal(game.run('sim.time'), 0);
  assert.equal(game.run('combat.wave'), 0);
  assert.equal(game.run('combat.event'), null);
  assert.equal(game.enemies().length, 0);
  assert.equal(game.run('sim.strikes.length'), 0);
  game.stopSpawns();
  for (let i = 0; i < Math.ceil(shot.at / dt) + 1; i++) game.step();
  assert.equal(game.run('sim.p.hp'), game.run('fieldHull'), 'No pre-reset shell may hit the restarted player');
});

test('Shepherd protection reaches five units without stacking or protecting itself', () => {
  const game = harness('range');
  const shepherd = findEnemy(game, 'shepherd');
  Object.assign(shepherd, { x: 4, z: 0, hp: 20, phase: 'rest', timer: Infinity });
  const second = { ...shepherd, z: 1 };
  const ally = { ...fillers(1)[0], x: 8.75, z: 0, hp: 20 };
  const distant = { ...ally, x: 9.25 };
  const hit = (enemy, continuous) => {
    const before = enemy.hp;
    game.damage(enemy, 1, continuous);
    return before - enemy.hp;
  };
  game.replace([shepherd, ally, distant]);
  game.step();
  const protectedHit = hit(ally);
  assert.ok(protectedHit > 0 && protectedHit < hit(distant), 'Nearby allies take reduced but nonzero damage');
  assert.equal(hit(shepherd), 1, 'A lone shepherd does not shield itself');
  game.replace([shepherd, second, ally, distant]);
  game.step();
  assert.ok(Math.abs(hit(ally) - protectedHit) < 1e-9, 'A second aura cannot stack');
  const dot = hit(ally, true);
  assert.ok(dot > 0 && dot <= 1, 'Continuous damage cannot become immunity or amplification');
  game.damage(shepherd, 1000);
  game.damage(second, 1000);
  game.deaths();
  game.step();
  assert.equal(hit(ally), 1, 'Allies lose all protection when both shepherds are gone');
});

test('a fresh charger warns as soon as it is in range, then has to recharge', () => {
  const game = harness('range');
  game.stopSpawns();
  game.run('sim.p.inv = Infinity;');
  const charger = game.run("combatAddEnemy(combat.tuning, 'charger', 5, 0)");
  const tick = () => {
    Object.assign(charger, { x: 5, z: 0 });
    game.step();
  };
  tick();
  assert.equal(charger.phase, 'tell', 'The first in-range tick starts the warning');
  const started = game.run('sim.time');
  for (let i = 0; charger.phase === 'tell' && i < 1 / dt; i++) tick();
  assert.equal(charger.phase, 'charge');
  assert.ok(Math.abs(game.run('sim.time') - started - .68) <= dt + 1e-8, 'Keep the original .68-second tell');
  for (let i = 0; charger.phase !== 'pursue' && i < 2 / dt; i++) tick();
  assert.equal(charger.phase, 'pursue');
  for (let i = 0; i < .5 / dt; i++) {
    tick();
    assert.equal(charger.phase, 'pursue', 'The first-charge readiness must not remove the repeat cooldown');
  }
  for (let i = 0; charger.phase === 'pursue' && i < 2 / dt; i++) tick();
  assert.equal(charger.phase, 'tell', 'A later charge can still wind up normally');
});

test('a Flats charger needs precise warning visibility, not just padded spawn visibility', () => {
  let bodyVisible = false;
  const spawnView = () => true;
  spawnView.bossVisible = () => bodyVisible;
  const game = harness('flats', 37, { isOnscreen: spawnView });
  game.stopSpawns();
  game.run('sim.p.inv = Infinity;');
  const charger = game.run("combatAddEnemy(combat.tuning, 'charger', 5, 0)");

  game.step();
  assert.equal(charger.phase, 'pursue', 'A body outside the precise visible area cannot wind up');
  assert.equal(charger.warning, false);
  bodyVisible = true;
  game.step();
  assert.equal(charger.phase, 'tell', 'The same in-range charger winds up once its body is actually visible');
  assert.equal(charger.warning, true);
});

test('a splitter death makes two smaller mites, and their deaths do not recurse', () => {
  const game = harness('range');
  const splitter = findEnemy(game, 'splitter');
  const parentHP = splitter.hp;
  const score = game.run('score');
  const before = ledger(game);
  assert.ok(splitter.threat > 0, 'A deployed splitter carries its paid threat');
  game.damage(splitter, 1000);
  game.deaths();
  const children = [...game.enemies()];
  assert.equal(children.length, 2);
  assert.equal(game.run('score'), score + 1, 'Only the parent was defeated');
  assert.ok(children.every(e => kindOf(e) === 'mite' && !e.charger && e.hp > 0 && e.hp < parentHP));
  assert.ok(children.every(e => e.threat === 0), 'Summoned children do not spend any wave threat');
  game.deaths();
  assert.deepEqual([...game.enemies()], children, 'Processing deaths again must not reproduce the parent');
  for (const e of children) game.damage(e, 1000);
  game.deaths();
  assert.equal(game.enemies().length, 0, 'Mites must not produce children of their own');
  assert.equal(game.run('score'), score + 1);
  const after = ledger(game);
  assert.equal(after.defeated, before.defeated + splitter.threat,
    'Neither the duplicate death pass nor summoned defeats accelerate deployment');
  assert.deepEqual([after.remaining, after.available], [before.remaining, before.available],
    'A split spends no additional deployment budget');
});

test('defeating mites does not award score or lethal research observations', () => {
  const game = harness('range');
  const [mite, normal] = fillers(2).map(e => ({ ...e, hp: 1, chill: 1, acidUntil: 1 }));
  mite.kind = 'mite';
  game.replace([mite, normal]);
  game.run('combatZone("gravity", -12, -6, 2, 1);');
  const lethalArc = game.run('e => combatDamage(e, e.hp, true)');
  const credit = () => game.run('JSON.stringify({ score, ...observations })');
  const before = credit();
  assert.equal(lethalArc(mite), true, 'A noncredit enemy must still take lethal damage');
  game.deaths();
  assert.equal(credit(), before);
  assert.equal(lethalArc(normal), true);
  game.deaths();
  const observed = JSON.parse(credit());
  assert.equal(observed.score, 1);
  for (const discipline of ['gravity', 'electrical', 'cryo', 'chemical', 'kinetic']) {
    assert.equal(observed[discipline], 1, `${discipline} still credits eligible defeats`);
  }
});

test('Brittle Specimen saves its cast for an eligible nonmite', () => {
  const game = harness('range');
  const [mite, normal] = fillers(2);
  Object.assign(mite, { kind: 'mite', x: 3, z: 0, hp: 1, bornAt: 0 });
  Object.assign(normal, { x: 4, z: 0, hp: mite.hp / 2 });
  game.replace([mite]);
  game.stopSpawns();
  game.run("activeProtocol = 'cryo2';");
  game.step();
  assert.ok(!mite.brittle && !mite.chill, 'A lone mite cannot consume the cast');
  const retry = game.run('protocolField.next - sim.time');
  assert.ok(retry < game.run('PROTOCOL_PERIOD.cryo2'), 'An empty scan must not spend the full cooldown');
  game.replace([mite, normal]);
  assert.ok(stepUntil(game, Math.ceil(retry / dt) + 2, () => normal.brittle && normal.chill > 0),
    'The wounded nonmite must receive the cast on retry, despite the nearer and healthier mite');
  assert.ok(!mite.brittle && !mite.chill);
});

function fillers(count) {
  return Array.from({ length: count }, () => ({
    x: -12, z: -6, hp: 100, charger: false, burn: 0, phase: 'rest',
    timer: Infinity, chargeCD: Infinity, stride: 1,
  }));
}

test('splitter children use only available live slots', () => {
  const game = harness('range');
  const splitter = findEnemy(game, 'splitter');
  const crowd = fillers(cap - 1);
  game.replace([...crowd, splitter]);
  game.damage(splitter, 1000);
  game.deaths();
  assert.ok(game.enemies().length <= cap);
  assert.ok(crowd.every(e => game.enemies().includes(e)), 'Child spawns must not recycle existing enemies');
  assert.ok(game.enemies().filter(e => kindOf(e) === 'mite').length <= 1);
});

function watchMother(game, mother, onFrame) {
  // Isolate the lifetime of this parent from neighbors, offers, death, and weapon fire.
  game.run('sim.p.inv = Infinity;');
  for (let frame = 0; frame < 58 * 60; frame++) {
    game.step();
    if (game.offer()) assert.equal(game.skip(), true);
    assert.ok(game.enemies().includes(mother) && mother.hp > 0, 'The original mother stays alive');
    onFrame(game.enemies(), frame);
  }
}

test('a broodmother breeds at .5 seconds and every 2.5 thereafter without increasing its brood count', () => {
  for (const [event, expected] of [[null, 2], ['breeding-season', 3]]) {
    const game = harness('flats');
    game.stopSpawns();
    const mother = game.run(`event => {
      combat.event = event;
      return combatAddEnemy(combat.tuning, 'broodmother', 8, 0);
    }`)(event);
    const bornAt = game.run('sim.time');
    const births = [];
    watchMother(game, mother, enemies => {
      const mites = enemies.filter(e => e !== mother);
      if (!mites.length) return;
      assert.equal(mites.length, 2);
      assert.ok(mites.every(e => kindOf(e) === 'mite' && e.hp > 0 && e.threat === 0));
      births.push(game.run('sim.time') - bornAt);
      for (const mite of mites) game.damage(mite, 1000);
      game.deaths();
      assert.equal(game.enemies().length, 1, 'Killing a brood must not itself make more mites');
    });
    assert.equal(births.length, expected, 'Even if all mites die, the original brood allowance does not grow');
    births.forEach((time, i) => assert.ok(Math.abs(time - (.5 + i * 2.5)) <= dt + 1e-8,
      `Brood ${i + 1} arrives on its new schedule`));
  }
});

test('a broodmother at the live cap cannot breed by displacing existing enemies', () => {
  const game = harness('flats');
  const mother = findEnemy(game, 'broodmother');
  const crowd = fillers(cap - 1);
  game.replace([mother, ...crowd]);
  watchMother(game, mother, enemies => assert.equal(enemies.length, cap));
  assert.ok(crowd.every(e => game.enemies().includes(e)));
  assert.ok(game.enemies().every(e => kindOf(e) !== 'mite'));
});

const distanceBetween = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function movementFixture(site) {
  const game = harness(site, 37, { isOnscreen: () => true });
  game.stopSpawns();
  const rig = game.run('sim.p');
  rig.inv = Infinity;
  return {
    ...game, rig,
    add: game.run('(kind, x, z = 0, traits = []) => combatAddEnemy(combat.tuning, kind, x, z, false, 0, 0, traits)'),
    assertNoRangedAttack() {
      assert.equal(game.run('sim.strikes.length'), 0, 'Ordinary pursuit roles do not add ranged attacks');
    },
  };
}

for (const site of sites) {
  test(`${site}: a normal advances directly into contact`, () => {
    const game = movementFixture(site);
    const normal = game.add('normal', 7);
    for (let i = 0; i < 1 / dt; i++) {
      const before = normal.x;
      game.step();
      assert.ok(normal.x < before && Math.abs(normal.z) < .1, 'An isolated normal does not detour');
    }
    assert.ok(stepUntil(game, 4 / dt, () => distanceBetween(normal, game.rig) < .8));
  });

  test(`${site}: a Shepherd follows behind the line and shields a moving ally`, () => {
    const game = movementFixture(site);
    const ally = game.add('normal', 5);
    const shepherd = game.add('shepherd', 5.2, 2);
    const start = { x: shepherd.x, z: shepherd.z };
    assert.ok(stepUntil(game, 2 / dt, () => {
      game.assertNoRangedAttack();
      return ally.x < 2.5;
    }), 'The frontline ally keeps advancing');
    assert.ok(distanceBetween(shepherd, start) > .3, 'The Shepherd moves with the line');
    assert.ok(shepherd.x > ally.x + .25, 'The Shepherd escorts from behind the forward ally');
    assert.ok(distanceBetween(shepherd, ally) <= 5, 'The escort stays within shielding range');
    const hp = ally.hp;
    assert.equal(game.damage(ally, .25), false);
    assert.ok(ally.hp < hp && hp - ally.hp < .25, 'The advancing ally actually takes reduced damage');

    for (let i = 0; i < 1.4 / dt; i++) {
      game.step();
      game.assertNoRangedAttack();
      assert.ok(distanceBetween(shepherd, ally) <= 5 && distanceBetween(shepherd, game.rig) > 1,
        'Keep protecting the line rather than following it straight into the rig');
    }
  });

  test(`${site}: a Broodmother moves laterally at short standoff until its last brood, then closes`, () => {
    const game = movementFixture(site);
    const mother = game.add('broodmother', 6);
    let broods = 0, lateral = 0;
    assert.ok(stepUntil(game, 4 / dt, () => {
      game.assertNoRangedAttack();
      const distance = distanceBetween(mother, game.rig);
      assert.ok(distance > 2 && distance < 10, 'Stay near the rig without making contact while breeding');
      lateral = Math.max(lateral, Math.abs(mother.z));
      if (game.enemies().length > 1) {
        broods++;
        game.replace([mother]); // Keep the movement probe independent of Mite separation.
      }
      return broods === 2;
    }), 'Observe both ordinary broods');
    assert.ok(lateral > .4, 'Standoff includes sideways movement, not just stopping');
    assert.ok(stepUntil(game, 6 / dt, () => distanceBetween(mother, game.rig) < .8),
      'Once the broods are spent, the mother closes even with deployment threat remaining');
  });

  test(`${site}: a Splitter flanks briefly, then commits to contact`, () => {
    const game = movementFixture(site);
    const splitter = game.add('splitter', 7);
    let flanked = false;
    assert.ok(stepUntil(game, 6 / dt, () => {
      game.assertNoRangedAttack();
      const distance = distanceBetween(splitter, game.rig);
      assert.ok(distance < 10, 'Flanking stays local');
      if (distance > 1.5 && Math.abs(splitter.z) > .4) flanked = true;
      return distance < .8;
    }), 'The flank ends in contact, not an orbit');
    assert.ok(flanked, 'The approach visibly leaves the direct pursuit line before contact');
  });

  test(`${site}: both Mites fork beyond their birth offsets and then converge`, () => {
    const game = movementFixture(site);
    const splitter = game.add('splitter', 6);
    game.damage(splitter, 1000);
    game.deaths();
    const [left, right] = [...game.enemies()].sort((a, b) => a.z - b.z);
    assert.ok(left?.kind === 'mite' && right?.kind === 'mite');
    const [leftStart, rightStart] = [left.z, right.z];
    assert.ok(stepUntil(game, 2 / dt, () => left.z < leftStart - .2 && right.z > rightStart + .2),
      'Both Mites move outward on opposite sides after emerging, not merely spawn apart');
    const reached = new Set();
    assert.ok(stepUntil(game, 5 / dt, () => {
      game.assertNoRangedAttack();
      for (const mite of [left, right]) {
        assert.ok(distanceBetween(mite, game.rig) < 10, 'The fork stays close to the rig');
        if (distanceBetween(mite, game.rig) < .55) reached.add(mite);
      }
      return reached.size === 2;
    }), 'Both paths converge all the way to contact');
  });

  test(`${site}: distant specialists give chase and sole specialists close during cleanup`, () => {
    for (const kind of ['shepherd', 'broodmother', 'splitter', 'mite']) {
      const game = movementFixture(site);
      const { halfX, halfZ } = game.run('sim.site');
      Object.assign(game.rig, { x: halfX - .5, z: 5 });
      const start = { x: site === 'flats' ? halfX + 2 : halfX - .5, z: -halfZ + 1 };
      const enemy = game.add(kind, start.x, start.z);
      const initialDistance = distanceBetween(enemy, game.rig);
      assert.ok(stepUntil(game, 4 / dt, () => {
        if (game.enemies().length > 1) game.replace([enemy]);
        return distanceBetween(enemy, game.rig) < initialDistance - 3;
      }), `A distant ${kind} starts gaining ground rather than waiting at the edge`);
      assert.ok(stepUntil(game, 26 / dt, () => {
        assert.ok(Math.abs(enemy.x) <= Math.max(halfX, start.x) + 2 && Math.abs(enemy.z) <= halfZ + 2,
          `${kind} should return from the edge rather than head farther out`);
        if (game.enemies().length > 1) game.replace([enemy]);
        return distanceBetween(enemy, game.rig) < 9;
      }), `A distant ${kind} returns to the rig's neighborhood while deployment is active`);

      // A fresh survivor lets cleanup override standoff even with broods left.
      game.replace([]);
      const survivor = game.add(kind, game.rig.x - 4.5, game.rig.z);
      game.run('combat.deployment.remaining = combat.deployment.available = 0;');
      let broods = 0;
      assert.ok(stepUntil(game, 7 / dt, () => {
        if (game.enemies().length > 1) {
          broods++;
          game.replace([survivor]);
          assert.ok(broods < 2, 'Cleanup must not wait for the mother to spend both broods');
        }
        return distanceBetween(survivor, game.rig) < (kind === 'mite' ? .55 : .8);
      }), `The last ${kind} closes to contact instead of hanging back or circling`);
    }
  });

  test(`${site}: chill still slows a flanking Splitter and a blink warning still holds it in place`, () => {
    const warm = movementFixture(site);
    const cold = movementFixture(site);
    const normal = warm.add('splitter', 7);
    const chilled = cold.add('splitter', 7);
    cold.run('e => combatMark(e, true, 1)')(chilled);
    const start = { x: 7, z: 0 };
    for (let i = 0; i < .5 / dt; i++) {
      warm.step();
      cold.step();
    }
    const chilledTravel = distanceBetween(chilled, start);
    assert.ok(chilledTravel > 0 && chilledTravel < .8 * distanceBetween(normal, start),
      'Chill slows the approach without freezing it');

    const warning = movementFixture(site);
    const elite = warning.add('splitter', 7, 0, ['teleporting']);
    warning.step();
    const tell = warning.run("sim.strikes.find(s => s.kind === 'elite-blink')");
    assert.ok(tell && tell.at > warning.run('sim.time'));
    assert.ok(distanceBetween(elite, start) < .01, 'The warning holds the Splitter on its first tick');
    while (warning.run('sim.time') + dt < tell.at - 1e-8) {
      warning.step();
      assert.ok(distanceBetween(elite, start) < .01, 'The Splitter does not flank during its warning');
    }
  });
}

for (const x of [58.5, 59.5, 60]) {
  test(`Flats: a Shepherd escorts an exterior arrival without touching the rig at x=${x}`, () => {
    const game = movementFixture('flats');
    Object.assign(game.rig, { x, z: 0 });
    const ally = game.add('normal', 68, 0);
    const shepherd = game.add('shepherd', 69, 0);
    assert.ok(ledger(game).remaining > 0, 'Exercise escort behavior before cleanup');

    let contactTicks = 0;
    for (let tick = 0; tick < 480; tick++) {
      game.step();
      if (distanceBetween(shepherd, game.rig) < .81) contactTicks++;
    }
    assert.equal(contactTicks, 0, 'The Shepherd must stay outside body-contact range');
    const { halfX, halfZ } = game.run('sim.site');
    assert.ok(Math.abs(shepherd.x) <= halfX && Math.abs(shepherd.z) <= halfZ,
      'Once the escort settles, the Shepherd is inside the field rather than parked outside');
    assert.ok(distanceBetween(ally, game.rig) < 1.5, 'The frontline ally has reached the rig');
    assert.ok(distanceBetween(shepherd, ally) <= 5, 'The Shepherd stays within aura range of the ally');
    const hp = ally.hp;
    assert.equal(game.damage(ally, .25), false);
    assert.ok(ally.hp < hp && hp - ally.hp < .25, 'The frontline ally still takes reduced damage');
  });
}

const mastCenter = { x: 21, z: -8.2 };
const drumCenter = { x: -3, z: -25.3 };
const eastDrumCenter = { x: 43, z: 19.7 };
const gantryCenter = { x: -24, z: 9.6 };
const eastGantryCenter = { x: 38, z: -32.4 };
const chillerCenter = { x: -40, z: -25.2 };
const rechargeCenter = { x: 7, z: 27.8 };

test('Relay Flats pads connect the six-stop circuit and the alternate gantry without shortcuts', () => {
  // Pads connect the signed stops, not the offset footprints of their structures.
  const stops = new Map([
    ['01', [21, -6]], ['02', [-3, -23]], ['04', [-40, -23]], ['03', [-24, 12]],
    ['05', [7, 30]], ['06', [43, 22]], ['07', [38, -30]],
  ]);
  const legs = [
    ['01', '02'], ['02', '04'], ['04', '03'], ['03', '05'], ['05', '06'], ['06', '01'],
    ['01', '07'], ['07', '02'],
  ];
  const game = harness('flats');
  const pads = [...game.run('sim.site.pads')];
  const starter = pads.findIndex(([x, z, dx, dz]) => x === 6 && z === 0 && dx === 1 && dz === 0);
  assert.ok(starter >= 0, 'Keep the rightward starter pad at (6, 0)');
  pads.splice(starter, 1);
  for (const [from, to] of legs) {
    const [x, z] = stops.get(from);
    const [tx, tz] = stops.get(to);
    const length = Math.hypot(tx - x, tz - z);
    assert.ok(length >= 27 && length <= 45, `${from} → ${to} spans a useful route leg`);
    const dx = (tx - x) / length, dz = (tz - z) / length;
    const pad = pads.findIndex(([px, pz, ax, az]) => {
      const along = (px - x) * dx + (pz - z) * dz;
      const across = (px - x) * dz - (pz - z) * dx;
      return along > 4 && along < length - 4 && Math.abs(across) < 3 && ax * dx + az * dz > .9;
    });
    assert.ok(pad >= 0, `A forward pad links ${from} → ${to} between the landmarks`);
    pads.splice(pad, 1);
  }
  assert.equal(pads.length, 0, 'No unused pads point along old shortcuts through the empty field');
});

function landmarkFixture(site = 'flats') {
  let dash = false;
  const game = harness(site, 37, { wasPressed: action => dash && action === 'action' });
  const rig = game.run('sim.p');
  const add = game.run('(x, z) => combatAddEnemy(combat.tuning, "normal", x, z)');
  return {
    ...game, rig, add,
    wait(seconds) {
      for (let i = 0; i < Math.ceil(seconds / dt); i++) game.step();
    },
    walk(direction, reached) {
      game.hold(direction);
      try {
        assert.ok(stepUntil(game, 2 / dt, reached), 'Walk to the landmark test position');
      } finally {
        game.hold(undefined);
      }
    },
    dashRight() {
      game.hold('right');
      dash = true;
      try {
        game.step();
      } finally {
        dash = false;
        game.hold(undefined);
      }
    },
    target(x, z, hp = 20) {
      return Object.assign(add(x, z), { phase: 'rest', timer: Infinity, hp, maxHP: hp });
    },
    emptyDeployment() {
      game.run('combat.deployment.remaining = combat.deployment.available = 0;');
    },
  };
}

test('the Relay Flats mast pulses only when both the rig and the target are within seven units', () => {
  const { x, z } = mastCenter;
  const game = landmarkFixture();
  game.stopSpawns();
  const local = game.target(x, z - 6.7);
  const outside = game.target(x, z + 7.3);
  Object.assign(game.rig, { x: x - 7.3, z });
  game.wait(12);
  assert.equal(local.hp, local.maxHP, 'A target by the mast is safe while the rig is out of reach');

  Object.assign(game.rig, { x: x - 6.7, z });
  assert.ok(stepUntil(game, 12 / dt, () => local.hp < local.maxHP), 'The live mast damages the local target');
  const afterFirst = local.hp;
  assert.ok(stepUntil(game, 12 / dt, () => local.hp < afterFirst), 'The damage recurs without another entry');
  assert.equal(outside.hp, outside.maxHP, 'A target outside the mast radius is not hit');
  assert.equal(game.rig.hp, game.run('fieldHull'), 'The mast does not damage the rig');
  const beforeLeaving = local.hp;
  Object.assign(game.rig, { x: x - 7.3, z });
  game.wait(12);
  assert.equal(local.hp, beforeLeaving, 'Leaving the mast stops further damage');

  const range = landmarkFixture('range');
  range.stopSpawns();
  Object.assign(range.rig, { x: 15.5, z });
  const offsite = range.target(15.5, z + 2);
  range.wait(12);
  assert.equal(offsite.hp, offsite.maxHP, 'There is no mast effect on Test Range');
});

test('the Relay Flats drums ignore walking and enemies but a deliberate dash blasts only nearby foes', () => {
  const { x, z } = drumCenter;
  const game = landmarkFixture();
  game.stopSpawns();
  Object.assign(game.rig, { x: x - 10, z });
  const local = game.target(x, z - 5.7);
  const outside = game.target(x, z + 6.3);
  const passer = game.add(x + 3, z);
  assert.ok(stepUntil(game, 4 / dt, () => passer.x < x - 1), 'An enemy crosses the rack first');
  assert.equal(passer.hp, passer.maxHP);
  assert.equal(local.hp, local.maxHP, 'Enemy passage cannot detonate the rack');
  game.replace([local, outside]);

  Object.assign(game.rig, { x: x - 2.75, z });
  game.walk('right', () => game.rig.x > x + 2.75);
  assert.equal(local.hp, local.maxHP, 'Walking the rig through the rack does not detonate it');
  const victim = game.target(x, z + 3, .05);
  const score = game.run('score');
  const defeated = ledger(game).defeated;
  const hull = game.rig.hp;
  Object.assign(game.rig, { x: x - 2.75, z });
  game.dashRight();
  game.wait(2);
  assert.ok(game.rig.x > x, 'The real dash crosses the rack');
  assert.ok(local.hp < local.maxHP, 'The blast reaches a foe just inside six units');
  assert.equal(outside.hp, outside.maxHP, 'The blast leaves a foe beyond six units unharmed');
  assert.equal(game.rig.hp, hull, 'The blast is enemy-only');
  assert.ok(!game.enemies().includes(victim));
  assert.equal(game.run('score'), score + 1, 'The environment kill counts as a defeat');
  assert.equal(ledger(game).defeated, defeated + victim.threat, 'A paid foe also returns defeat credit');
});

test('an Architect barricade blocks a dash into the Relay Flats drum rack without spending it', () => {
  const { x, z } = drumCenter;
  const game = landmarkFixture();
  game.stopSpawns();
  Object.assign(game.rig, { x: -8.35, z });
  const wall = game.run(`combatBossAux({ bossId: 'architect', hp: 100 }, 'barricade', { x: -4.35, z: -24.8 })`);
  assert.ok(wall && wall.hp === 13 && wall.blockRadius === 1.4, 'Use a real Architect barricade');
  const witness = game.target(x, z + 3);

  game.dashRight();
  assert.ok(game.rig.x < x - 2.75);
  for (let tick = 1; tick < 15; tick++) {
    game.step();
    assert.ok(game.rig.x < x - 2.75, 'The resolved dash never enters the rack');
  }
  assertNear(game.rig.x, -5.85, 'The barricade stops the rig just short of the rack');
  assert.equal(witness.hp, witness.maxHP, 'Rejected dash movement cannot detonate the rack');
  assert.equal(wall.hp, wall.maxHP);

  game.replace([witness]);
  game.wait(3);
  Object.assign(game.rig, { x: -8.35, z });
  game.dashRight();
  game.wait(1);
  assert.ok(game.rig.x > x, 'The same dash crosses the rack with the barricade removed');
  assert.ok(witness.hp < witness.maxHP, 'The rejected crossing left the rack available');
});

test('walking into the Relay Flats drum rack on the final dash tick does not detonate it', () => {
  const { x, z } = drumCenter;
  const edge = x - 2.75;
  for (const keepWalking of [false, true]) {
    const game = landmarkFixture();
    game.stopSpawns();
    Object.assign(game.rig, { x: edge - 5.77, z });
    const witness = game.target(x, z + 3);
    game.dashRight();
    if (keepWalking) game.hold('right');
    for (let tick = 1; tick < 14; tick++) game.step(); // Dash ends partway through tick 14.
    game.hold(undefined);
    assert.equal(game.rig.x > edge, keepWalking, 'Only the walking tail reaches the rack');
    assert.equal(witness.hp, witness.maxHP, 'The walking tail is not a dash crossing');
  }
});

test('both Relay Flats drum racks spend independently and rearm after the Wave 5 and Wave 10 clears', () => {
  const game = landmarkFixture();
  game.stopSpawns();
  const tryRack = ({ x, z }, ready, label) => {
    assert.equal(game.rig.dashCD, 0, 'This crossing can start a real dash');
    Object.assign(game.rig, { x: x - 3.25, z });
    const witness = game.target(x, z + 3);
    game.dashRight();
    game.wait(4); // Allow the rig's ordinary dash cooldown, not a rack recharge.
    assert.ok(game.rig.x > x, `${label}: the dash crossed the rack`);
    assert.equal(witness.hp < witness.maxHP, ready, `${label}: rack availability`);
    game.replace([]);
  };
  const racks = [drumCenter, eastDrumCenter];
  for (let wave = 1; wave <= 11; wave++) {
    assert.equal(game.run('combat.wave') + 1, wave);
    const rearmed = [1, 6, 11].includes(wave);
    const order = wave === 6 ? [...racks].reverse() : racks;
    for (const rack of order) tryRack(rack, rearmed, `Rack at x=${rack.x} in Wave ${wave}`);
    if (rearmed) {
      for (const rack of order) tryRack(rack, false, `Second crossing at x=${rack.x} in Wave ${wave}`);
    }
    if (wave === 11) break;

    // Isolate the transition from wave composition, but earn the real clear and offer.
    game.emptyDeployment();
    game.step();
    assert.ok(ledger(game).clear > 0 && game.offer() === null, 'The quiet clear precedes the offer');
    const offer = stepUntil(game, 5 / dt, () => game.offer());
    assert.equal(offer?.wave, wave);
    assert.equal(game.skip(), true);
    game.stopSpawns();
  }
  game.reset();
  game.stopSpawns();
  assert.equal(game.run('combat.wave') + 1, 1);
  for (const rack of racks) tryRack(rack, true, `New run at x=${rack.x}`);
});

function gantryFixture() {
  const game = landmarkFixture();
  game.stopSpawns();
  let center = gantryCenter;
  const approach = (at) => {
    center = at;
    // Approach the crossbar from the side opposite its painted label.
    Object.assign(game.rig, { x: center.x, z: center.z - 3 });
  };
  approach(gantryCenter);
  return {
    ...game, approach,
    enter() { game.walk('down', () => game.rig.z >= center.z); },
    leave() { game.walk('up', () => game.rig.z <= center.z - 3); },
    contact() {
      assert.equal(game.rig.inv, 0, 'Ordinary hit immunity must have expired');
      const { x, z } = game.rig;
      const hull = game.rig.hp;
      game.target(x, z);
      game.step();
      game.replace([]);
      return hull - game.rig.hp;
    },
  };
}

test('both Relay Flats gantries grant the same one-hit shield and share its cooldown', () => {
  for (const [first, second] of [[gantryCenter, eastGantryCenter], [eastGantryCenter, gantryCenter]]) {
    const game = gantryFixture();
    game.approach(first);
    game.enter();
    assert.equal(game.contact(), 0, `The gantry at x=${first.x} blocks the hit`);
    game.wait(1.25);
    game.approach(second);
    game.enter();
    assert.equal(game.contact(), 1, `The gantry at x=${second.x} cannot bypass the shared cooldown`);
    game.wait(15);
    game.leave();
    game.enter();
    assert.equal(game.contact(), 0, 'The other gantry grants cover once the shared cooldown ends');
  }
});

test('walking under the Relay Flats gantry grants one hit of cover before ordinary defensive equipment', () => {
  const game = gantryFixture();
  game.run(`fieldMods.push({ ...fieldModCatalog.universal.find(mod => mod.id === 'barrier'), rank: 1 });`);
  const warrantyReady = game.run('experiments.barrier');
  game.enter();
  game.wait(4);
  assert.equal(game.contact(), 0, 'Gantry cover is still available late in its window');
  assert.equal(game.run('experiments.barrier'), warrantyReady, 'The gantry blocks before Single-Use Warranty');
  game.wait(1.25);
  assert.equal(game.contact(), 0, 'The next contact consumes the still-ready Warranty');
  assert.ok(game.run('experiments.barrier') > game.run('sim.time'));
  game.wait(1.25);
  assert.equal(game.contact(), 1, 'Neither one-hit defense blocks a third contact');
});

test('Relay Flats gantry cover expires and only a fresh entry after cooldown restores it', () => {
  const game = gantryFixture();
  game.enter();
  game.wait(5.5);
  assert.equal(game.contact(), 1, 'Unused cover expires after five seconds without a hit');
  game.wait(5);
  game.leave();
  game.enter();
  assert.equal(game.contact(), 1, 'Leaving and reentering before the fifteen-second cooldown is too early');
  game.wait(5);
  assert.equal(game.contact(), 1, 'Camping through the cooldown does not regrant cover');
  game.wait(1.25);
  game.leave();
  game.enter();
  assert.equal(game.contact(), 0, 'Walking out and back in after cooldown restores the one-hit shield');
});

test('walking under the Relay Flats gantry during a quiet clear does not bank cover', () => {
  const game = gantryFixture();
  game.emptyDeployment();
  game.step();
  assert.ok(ledger(game).clear > 0);
  game.enter();
  game.leave();
  const offer = stepUntil(game, 5 / dt, () => game.offer());
  assert.equal(offer?.wave, 1);
  assert.equal(game.skip(), true);
  game.stopSpawns();
  assert.equal(game.contact(), 1, 'A quiet-clear crossing leaves no shield to spend in the next wave');
});

test('the Relay Flats chiller periodically slows only nearby regular enemies while the rig is in range', () => {
  const { x, z } = chillerCenter;
  const game = landmarkFixture();
  game.stopSpawns();
  Object.assign(game.rig, { x: x - 7.3, z });
  const inside = { x, z: z - 6.7 }, outside = { x, z: z + 7.3 };
  let local = game.add(inside.x, inside.z);
  const distant = game.add(outside.x, outside.z);
  const wall = game.run(`({ x, z }) =>
    combatBossAux({ bossId: 'architect', hp: 100 }, 'barricade', { x, z })`)(chillerCenter);
  assert.ok(wall, 'Keep a real boss support inside the radius as an exclusion control');
  const tick = () => {
    // Sample actual movement without letting a probe cross the radius during the observation.
    Object.assign(local, inside);
    Object.assign(distant, outside);
    game.step();
    return distanceBetween(local, inside);
  };
  const fullSpeed = tick();
  const distantSpeed = distanceBetween(distant, outside);
  assert.ok(fullSpeed > 0 && distantSpeed > 0);
  for (let i = 0; i < 8 / dt; i++) assertNear(tick(), fullSpeed, 'A distant rig does not activate the chiller');

  const waitForSlow = speed => {
    for (let i = 0; i < 8 / dt; i++) {
      const travel = tick();
      const now = game.run('sim.time');
      assertNear(distanceBetween(distant, outside), distantSpeed, 'Enemies beyond seven units are unaffected');
      assert.ok((wall.cooledUntil ?? -Infinity) <= now, 'Boss support units are not cooled by the chiller');
      if (travel < speed * .8) {
        assert.ok(game.enemies().includes(wall) && wall.hp > 0 && distanceBetween(wall, chillerCenter) < 7,
          'The boss support is present inside the radius when the pulse lands');
        assert.ok(local.cooledUntil > now, 'The slowing enemy is under active environmental cooling');
        assert.ok(!(local.chill > 0), 'Environmental cooling does not apply Cryo');
        assert.ok(travel > 0, 'Chilling slows rather than immobilizing the enemy');
        return;
      }
    }
    assert.fail('An active chiller must eventually slow the nearby regular enemy');
  };
  Object.assign(game.rig, { x: x - 6.7, z });
  waitForSlow(fullSpeed);
  assert.equal(local.hp, local.maxHP, 'The chiller does not damage the slowed enemy');

  game.replace([distant, wall]);
  local = game.add(inside.x, inside.z);
  const freshSpeed = tick();
  assert.ok((local.cooledUntil ?? -Infinity) <= game.run('sim.time'), 'A fresh enemy is not cooled between pulses');
  waitForSlow(freshSpeed);
  assert.equal(local.hp, local.maxHP, 'Later pulses do not deal damage either');

  game.replace([distant, wall]);
  Object.assign(game.rig, { x: x - 7.3, z });
  local = game.add(inside.x, inside.z);
  const afterLeaving = tick();
  for (let i = 0; i < 8 / dt; i++) assertNear(tick(), afterLeaving, 'Leaving range stops further pulses');
  assert.equal(distant.hp, distant.maxHP);
  assert.equal(wall.hp, wall.maxHP);
  assert.equal(game.rig.hp, game.run('fieldHull'));
});

function rechargeFixture() {
  const { x, z } = rechargeCenter;
  const game = landmarkFixture();
  game.stopSpawns();
  const approach = () => Object.assign(game.rig, { x, z: z - 3 });
  return {
    ...game,
    spendDash() {
      assert.equal(game.rig.dashCD, 0);
      approach();
      game.dashRight();
      game.wait(.3);
      assert.ok(game.rig.dashCD > 0, 'A real dash spends the cooldown outside the station');
      approach();
    },
    enter() { game.walk('down', () => game.rig.z >= z); },
    leave() { game.walk('up', () => game.rig.z <= z - 3); },
  };
}

test('the Relay Flats recharge station restores a spent dash only on entry after its cooldown', () => {
  const game = rechargeFixture();
  game.spendDash();
  game.enter();
  assert.equal(game.rig.dashCD, 0, 'Crossing the live station refreshes a spent dash');

  game.wait(12);
  game.spendDash();
  game.enter();
  assert.ok(game.rig.dashCD > 0, 'Leaving and crossing again before fifteen seconds does not refresh it');
  game.wait(4);
  // Model a spent dash without moving the rig out of the station.
  game.rig.dashCD = 3;
  game.step();
  assert.ok(game.rig.dashCD > 0, 'Camping through the station cooldown does not refresh a dash');
  game.leave();
  game.enter();
  assert.equal(game.rig.dashCD, 0, 'A fresh crossing after the cooldown refreshes the dash');
});

test('the Relay Flats recharge station accepts the walking tail of a dash tick, not the dash itself', () => {
  const { z } = rechargeCenter;
  const cases = [
    { name: 'dash stops short', startX: -.07, walkTail: false, spentRacks: false },
    { name: 'dash crosses the station', startX: 3, walkTail: false, spentRacks: false },
    { name: 'walk crosses after the dash ends', startX: -.07, walkTail: true, spentRacks: false },
    { name: 'walk crosses with both racks spent', startX: -.07, walkTail: true, spentRacks: true },
  ];
  for (const { name, startX, walkTail, spentRacks } of cases) {
    const game = landmarkFixture();
    game.stopSpawns();
    if (spentRacks) {
      for (const rack of [drumCenter, eastDrumCenter]) {
        const witness = game.target(rack.x, rack.z + 3);
        Object.assign(game.rig, { x: rack.x - 3.25, z: rack.z });
        game.dashRight();
        game.wait(4);
        assert.ok(witness.hp < witness.maxHP, `Spend the rack at x=${rack.x} by dashing through it`);
        game.replace([]);
      }
    }

    Object.assign(game.rig, { x: startX, z });
    game.dashRight();
    if (walkTail) game.hold('right'); // dashRight releases the input after its first step.
    for (let tick = 1; tick < 13; tick++) game.step();
    assert.ok(game.rig.dashCD > 0, `${name}: dash movement alone must not recharge`);
    if (startX < 0) assert.ok(game.rig.x < 5.7, `${name}: still outside on tick 13`);
    game.step();
    game.hold(undefined);

    if (walkTail) {
      assert.ok(game.rig.x > 5.7, `${name}: walking enters on the final dash tick`);
      assert.equal(game.rig.dashCD, 0, `${name}: walking resets the cooldown on that tick`);
    } else {
      assertNear(game.rig.x, startX + 5.75, `${name}: dash-only endpoint`);
      assert.ok(game.rig.dashCD > 0, `${name}: no recharge without walking entry`);
    }
  }
});

test('the Relay Flats recharge station does not restore a dash during the quiet clear', () => {
  const game = rechargeFixture();
  game.spendDash();
  game.emptyDeployment();
  game.step();
  assert.ok(ledger(game).clear > 0 && game.offer() === null);
  game.enter();
  assert.ok(ledger(game).clear > 0, 'The crossing happens before the next-wave offer');
  assert.ok(game.rig.dashCD > 0, 'Quiet movement through the station does not refresh the dash');
});

// Only the first ridge and its two openings are part of this fixture's map contract.
const inFirstRidge = ({ x, z }) => x > 7 && x < 12 && Math.abs(z) < 10;

test('Narrows: dash RAM hits an exposed enemy but not one screened by a ridge corner', () => {
  const game = landmarkFixture('narrows');
  game.stopSpawns();
  game.run(`fieldMods.push({ ...fieldModCatalog.universal.find(mod => mod.id === 'ram'), rank: 10 });`);
  Object.assign(game.rig, { x: 6.05, z: 9.3 });
  // Both enemies stand on open ground. Only the line to the one beyond the
  // corner crosses the rock at x=7, just before its end at z=10.
  const screened = game.target(7.5, 10.42);
  const exposed = game.target(6, 10.51);
  game.dashRight();

  const range = game.run("combatModStats('ram').radius");
  assert.ok([screened, exposed].every(enemy => distanceBetween(enemy, game.rig) < range),
    'Both enemies are close enough for the same dash hit');
  assert.ok(exposed.hp < exposed.maxHP, 'The dash really deals RAM damage in the open');
  assert.equal(screened.hp, screened.maxHP, 'Rock blocks RAM damage even inside its range');
});

test('Narrows: a drifting gravity well stays outside the ridge and can turn away from its face', () => {
  const game = landmarkFixture('narrows');
  game.stopSpawns();
  Object.assign(game.rig, { x: 6.45, z: -1.5 });
  game.target(6.1, 0);
  game.run("kit = 0; fieldMods.push({ ...fieldModCatalog.gravity, rank: 10 }); combat.special = 0;");
  game.step(); // Fire one real Rolling Blackout cast, with the fire payload still disabled.
  const zones = game.run('sim.zones');
  const well = zones.find(zone => zone.kind === 'gravity');
  assert.ok(well && well.x < 7, 'The gravity cast begins on the open side');
  const startX = well.x;
  let furthest = startX, movedAway = false;
  for (let tick = 0; tick < 2.4 / dt && zones.includes(well); tick++) {
    game.step();
    assert.ok(well.x <= 7 && !inFirstRidge(well), 'The well center cannot drift through the ridge face');
    furthest = Math.max(furthest, well.x);
    if (furthest - well.x > .3) movedAway = true;
  }
  assert.ok(furthest - startX > .35, 'The well drifts toward the ridge instead of freezing on cast');
  assert.ok(movedAway, 'The well can move away after reaching the face');
});

test('Narrows: walking stops at the ridge, slides along its face, and passes either open end', () => {
  const game = landmarkFixture('narrows');
  game.stopSpawns();
  const site = game.run('sim.site');
  assert.deepEqual([site.halfX, site.halfZ], [60, 42], 'Use the full 120 × 84 field');
  assert.ok(!site.pads?.length && !game.run('sim.landmarks'), 'Narrows does not inherit Flats buffs');

  game.hold('right');
  for (let i = 0; i < 2 / dt; i++) {
    game.step();
    assert.ok(game.rig.x <= 7, 'Walking must not pass through the ridge face');
  }
  assert.ok(game.rig.x >= 5, 'The rig can reach the face from the open approach');
  game.hold(['right', 'up']);
  for (let i = 0; i < 1 / dt; i++) {
    game.step();
    assert.ok(game.rig.x <= 7, 'Diagonal movement must stay outside the face');
  }
  assert.ok(game.rig.z < -3, 'The unobstructed component slides along the face');

  for (const z of [-13, 13]) {
    Object.assign(game.rig, { x: 5, z });
    game.walk('right', () => game.rig.x >= 17);
    assertNear(game.rig.z, z, 'The open end permits a straight crossing');
  }
});

test('Narrows: a player dash hits the ridge instead of crossing its face', () => {
  const game = landmarkFixture('narrows');
  game.stopSpawns();
  Object.assign(game.rig, { x: 4, z: 0 });
  game.dashRight();
  for (let i = 0; i < 15; i++) {
    assert.ok(game.rig.x <= 7 && !inFirstRidge(game.rig), 'Every dash tick stays on the approach side');
    game.step();
  }
  assert.ok(game.rig.x > 5, 'The dash advanced before being blocked');
  assertNear(game.rig.z, 0, 'A head-on dash does not slip through an end of the ridge');
});

for (const { kind, cleanup, reach } of [
  { kind: 'normal', cleanup: false, reach: .81 },
  { kind: 'splitter', cleanup: false, reach: .81 },
  { kind: 'shepherd', cleanup: true, reach: .81 },
  { kind: 'broodmother', cleanup: true, reach: .81 },
  { kind: 'artillery', cleanup: true, reach: 8 },
]) {
  test(`Narrows: ${kind} rounds the ridge ${cleanup ? 'during cleanup' : 'while pursuing'}`, () => {
    const game = movementFixture('narrows');
    Object.assign(game.rig, { x: 3, z: 0 });
    if (cleanup) game.run('combat.deployment.remaining = combat.deployment.available = 0;');
    const enemy = game.add(kind, 15, 0);
    let rounded = false;
    assert.ok(stepUntil(game, 30 / dt, () => {
      assert.ok(!inFirstRidge(enemy), `${kind} must not cut through rock`);
      if (enemy.x > 7 && enemy.x < 12 && Math.abs(enemy.z) >= 10) rounded = true;
      if (kind === 'broodmother' && game.enemies().length > 1) game.replace([enemy]);
      return enemy.x < 7 && distanceBetween(enemy, game.rig) < reach;
    }), `${kind} reaches the rig's side and closes instead of stalling behind the ridge`);
    assert.ok(rounded, 'The enemy crossed the ridge span by an open end');
  });
}

test('Narrows: a pursuer replans after the rig switches sides of the ridge', () => {
  const game = movementFixture('narrows');
  Object.assign(game.rig, { x: 3, z: 0 });
  const enemy = game.add('normal', 15, 0);
  const staysOutOfRock = () => assert.ok(!inFirstRidge(enemy), 'Both routes must stay out of rock');
  assert.ok(stepUntil(game, 24 / dt, () => {
    staysOutOfRock();
    return enemy.x < 6.9;
  }), 'The enemy commits to the original side before the rig changes sides');

  Object.assign(game.rig, { x: 15, z: 0 });
  assert.ok(stepUntil(game, 24 / dt, () => {
    staysOutOfRock();
    return enemy.x > 12 && distanceBetween(enemy, game.rig) < .81;
  }), 'The enemy reaches the new side rather than following a stale path');
});

test('Narrows: a Charger waits behind a ridge face or clipped corner but warns in an open lane', () => {
  const cases = [
    { name: 'face', rig: [6, 0], charger: [13, 0], visible: false },
    { name: 'corner', rig: [6, 8.5], charger: [8, 11.25], visible: false },
    { name: 'open lane', rig: [6, 13], charger: [11, 13], visible: true },
  ];
  for (const { name, rig: [x, z], charger: [cx, cz], visible } of cases) {
    const game = movementFixture('narrows');
    Object.assign(game.rig, { x, z });
    const charger = game.add('charger', cx, cz);
    game.step();
    assert.equal(charger.phase === 'tell', visible, `${name}: a ready Charger needs an unobstructed lane`);
  }
});

test('Narrows: a live Charger stops and rests early when its charge hits the ridge', () => {
  const game = movementFixture('narrows');
  Object.assign(game.rig, { x: 5.5, z: 0 });
  const charger = game.add('charger', 1.5, 0);
  game.step();
  assert.equal(charger.phase, 'tell', 'The charge starts with a clear warning lane');
  assert.ok(stepUntil(game, 1 / dt, () => charger.phase === 'charge'));
  Object.assign(game.rig, { x: 5.5, z: 4 });
  assert.ok(stepUntil(game, 28, () => {
    assert.ok(charger.x <= 7 && !inFirstRidge(charger), 'The live charge cannot enter the rock');
    return charger.phase === 'rest';
  }), 'Impact ends the charge before its ordinary half-second duration');
  assert.ok(charger.x >= 5, 'The Charger advanced to the wall before resting');
});

test('Narrows: Mites born beside the ridge emerge out of rock and reach the rig', () => {
  const game = movementFixture('narrows');
  Object.assign(game.rig, { x: 6.4, z: 4 });
  const splitter = game.add('splitter', 6.4, 0);
  assert.equal(game.damage(splitter, 1000), true);
  game.deaths();
  const mites = [...game.enemies()];
  assert.equal(mites.length, 2);
  assert.ok(mites.every(mite => kindOf(mite) === 'mite' && !inFirstRidge(mite)),
    'Even the child whose birth offset points toward the wall must emerge outside rock');
  const reached = new Set();
  assert.ok(stepUntil(game, 12 / dt, () => {
    for (const mite of mites) {
      assert.ok(!inFirstRidge(mite), 'The initial fork must not enter rock');
      if (distanceBetween(mite, game.rig) < .57) reached.add(mite);
    }
    return reached.size === mites.length;
  }), 'Both children emerge and find a route to the rig');
});

test('Narrows: paid reinforcements stay out of the ridge and deployment does not stall', () => {
  let obstructedLanes = true;
  const game = harness('narrows', 37, {
    // Initially offer no hidden entry except rock. Deferring a purchase is fine.
    isOnscreen: (x, z) => obstructedLanes && !inFirstRidge({ x, z }),
  });
  Object.assign(game.run('sim.p'), { x: 3, z: 0, inv: Infinity });
  const tick = () => {
    game.step();
    assert.ok(game.enemies().every(e => !inFirstRidge(e)), 'A reinforcement cannot appear or move inside the ridge');
  };
  for (let i = 0; i < 5 / dt; i++) tick();
  obstructedLanes = false;
  const before = ledger(game).remaining;
  for (let i = 0; i < 8 / dt && ledger(game).remaining === before; i++) tick();
  assert.ok(ledger(game).remaining < before && game.enemies().some(e => e.threat > 0),
    'Real paid arrivals resume when open lanes are available');
});

test('Narrows: every ridge end and perimeter sector can send a cleanup pursuer to a rig basin', () => {
  const game = movementFixture('narrows');
  const walls = game.run('narrowsWalls');
  const { halfX, halfZ } = game.run('sim.site');
  assert.ok(walls.length, 'Sample the real Narrows ridge geometry');

  const clearOfRock = ({ x, z }, clearance) => walls.every(({ x1, z1, x2, z2 }) => {
    const dx = Math.max(x1 - x, 0, x - x2), dz = Math.max(z1 - z, 0, z - z2);
    return dx * dx + dz * dz >= clearance * clearance;
  });
  const nearest = (anchor, radius, accepts, label) => {
    let best, distance = radius * radius;
    for (let dx = -radius; dx <= radius; dx += .5) {
      for (let dz = -radius; dz <= radius; dz += .5) {
        const d2 = dx * dx + dz * dz;
        if (d2 >= distance) continue;
        const point = { x: anchor.x + dx, z: anchor.z + dz };
        if (!accepts(point)) continue;
        [best, distance] = [point, d2];
      }
    }
    assert.ok(best, `Find open space for ${label} near (${anchor.x}, ${anchor.z})`);
    return best;
  };
  const origin = { x: 0, z: 0 };
  const probes = [];
  const addProbe = (anchor, label, inSector) => {
    const point = nearest(anchor, 6, p => inSector(p) &&
      Math.abs(p.x) <= halfX - 1 && Math.abs(p.z) <= halfZ - 1 &&
      clearOfRock(p, .65) && distanceBetween(p, origin) > 2 &&
      probes.every(other => distanceBetween(p, other) > 1.5), label);
    probes.push({ ...point, label });
  };

  for (const sx of [-1, 0, 1]) {
    for (const sz of [-1, 0, 1]) {
      if (!sx && !sz) continue;
      addProbe({ x: sx * (halfX - 6), z: sz * (halfZ - 6) }, `perimeter ${sx},${sz}`,
        p => Math.abs(p.x) <= halfX - 6 && Math.abs(p.z) <= halfZ - 6);
    }
  }
  for (const [i, { x1, z1, x2, z2 }] of walls.entries()) {
    const horizontal = x2 - x1 >= z2 - z1;
    const axis = horizontal ? 'x' : 'z';
    for (const side of [-1, 1]) {
      const end = horizontal ? (side < 0 ? x1 : x2) : (side < 0 ? z1 : z2);
      const anchor = { x: (x1 + x2) / 2, z: (z1 + z2) / 2, [axis]: end + side * 1.5 };
      addProbe(anchor, `ridge ${i + 1} ${axis}${side < 0 ? '-' : '+'} end`,
        p => (p[axis] - end) * side >= .65);
    }
  }

  assert.ok(clearOfRock(origin, .51));
  const basins = [origin, ...[-1, 1].map(side =>
    nearest({ x: side * halfX * .5, z: side * halfZ * .45 }, 9,
      p => clearOfRock(p, .65) && probes.every(probe => distanceBetween(p, probe) > 3),
      `rig basin ${side}`))];
  for (const [i, basin] of basins.entries()) {
    Object.assign(game.rig, basin);
    game.run('combat.deployment.remaining = combat.deployment.available = 0;');
    const starts = probes.filter((_, j) => j % basins.length === i);
    if (i !== 0) starts.push({ ...origin, label: 'origin' }); // Link the outer basins to the center too.
    let pending = starts.map(start => ({ start, enemy: game.add('normal', start.x, start.z) }));
    for (let tick = 0; pending.length && tick < 100 / dt; tick++) {
      game.step();
      const stillChasing = pending.filter(({ start, enemy }) => {
        assert.ok(clearOfRock(enemy, .359), `${start.label} clipped rock on the way to basin ${i + 1}`);
        return distanceBetween(enemy, basin) >= .81;
      });
      if (stillChasing.length !== pending.length) {
        // Arrived units cannot pile up at the rig and block the remaining probes.
        game.replace(stillChasing.map(({ enemy }) => enemy));
        pending = stillChasing;
      }
    }
    assert.deepEqual(pending.map(({ start }) => start.label), [], `No cleanup stragglers at basin ${i + 1}`);
  }
});

test('Range artillery escorts use more than one perimeter lane across seeds', () => {
  const lanes = new Set();
  let mixedPacks = 0;
  for (let i = 1; i <= 16; i++) {
    const game = harness('range', Math.imul(i, 0x9e3779b9) >>> 0);
    const [halfX, halfZ] = game.run('[sim.site.halfX, sim.site.halfZ]');
    let escorts = [];
    for (let wave = 0; wave < 4 && !escorts.length; wave++) {
      for (let second = 1; second < sampleSeconds && !escorts.length; second++) {
        const pack = game.sample(second);
        if (game.run('combat.event') === 'encirclement' || !pack.some(e => kindOf(e) === 'artillery')) continue;
        escorts = pack.filter(e => kindOf(e) === 'normal');
      }
      if (!escorts.length) game.advance();
    }
    if (escorts.length) mixedPacks++;
    for (const { x, z } of escorts) lanes.add(Math.abs(x / halfX) > Math.abs(z / halfZ)
      ? `x${Math.sign(x)}` : `z${Math.sign(z)}`);
  }
  assert.ok(mixedPacks > 1, 'Sample several artillery packs with ordinary escorts');
  assert.ok(lanes.size > 1, 'An artillery entry must not leave its escorts using a default edge');
});

for (const site of sites) {
  test(`${site}: a tighter threat budget buys fewer opening reinforcements`, () => {
    function spawn(budget = 'combat.tuning.budget') {
      const game = harness(site);
      const available = game.run(budget);
      assert.ok(Number.isFinite(available) && available >= 1);
      game.run(`combatSpawn({ ...combat.tuning, budget: ${available} }, () => false)`);
      return game.enemies().length;
    }
    const small = spawn('1');
    assert.ok(small >= 1, 'The smallest positive budget can buy a basic enemy');
    assert.ok(spawn() > small, 'The ordinary budget can buy more than a one-unit budget');
  });

  test(`${site}: a favored artillery unit must spend its full threat cost`, () => {
    const game = harness(site);
    const cost = game.run('combatKinds.artillery.cost');
    assert.ok(cost > game.run('combatKinds.normal.cost'), 'An artillery costs more than an ordinary enemy');
    const spawn = game.run(`budget => {
      sim.enemies.length = 0;
      combat.event = 'barrage';
      combatSpawn({ ...combat.tuning, budget }, () => false);
      return sim.enemies;
    }`);
    const short = spawn(cost - 1);
    assert.ok(short.length && short.every(e => kindOf(e) !== 'artillery'), 'A short budget cannot buy the favorite');
    assert.deepEqual(Array.from(spawn(cost), kindOf), ['artillery'], 'One battery spends the entire exact-cost budget');
  });

  test(`${site}: overtime changes composition without unbounded tuning or live pressure`, () => {
    const game = harness(site);
    const opening = new Set(), later = new Set();
    for (let wave = 0; wave < 8; wave++) {
      for (let second = 1; second < sampleSeconds; second++) {
        for (const e of game.sample(second)) {
          assert.ok(knownKinds.has(kindOf(e)), `Unexpected enemy kind ${kindOf(e)}`);
          assert.equal(typeof e.charger, 'boolean', 'Keep the legacy charger flag');
          (wave === 0 ? opening : later).add(kindOf(e));
        }
      }
      game.advance();
    }
    assert.ok(opening.has('normal') && opening.has('charger') && opening.has('artillery'));
    assert.ok(specials.every(kind => later.has(kind) || opening.has(kind)), 'All four archetypes must join regular play');
    assert.ok(specials.some(kind => later.has(kind) && !opening.has(kind)), 'Later waves must introduce different composition');

    function ceilingAt(wave) {
      while (game.run('combat.wave') < wave) game.advance();
      const profile = [];
      for (let i = 0; i < 12; i++) {
        profile.push(game.run('combat.tuning'));
        game.advance();
      }
      for (const { speed, chargerHP } of profile) {
        assert.ok([speed, chargerHP].every(n => Number.isFinite(n) && n > 0));
      }
      return [
        Math.max(...profile.map(p => p.speed)),
        Math.max(...profile.map(p => p.chargerHP)),
      ];
    }
    const settled = ceilingAt(60);
    assert.deepEqual(ceilingAt(600), settled, 'Overtime must eventually stop escalating the tuning ceiling');
    game.run(`for (let i = 0; i < 2 * ${cap}; i++) {
      combatSpawn(combat.tuning, () => false);
      if (sim.enemies.length > ${cap}) throw new Error('Live cap exceeded');
    }`, { timeout: 2000 });
    assert.ok(game.enemies().length > 0, 'Late-wave reinforcements still arrive');
  });
}

test('wave event windows are deterministic, temporary, and change the spawn mix', () => {
  function oppositeLanes(pack) {
    return pack.some((a, i) => pack.slice(i + 1).some(b => a.x * b.x + a.z * b.z < 0));
  }
  function sampleEvents(site, seed) {
    const game = harness(site, seed);
    const windows = new Map();
    const counts = new Map();
    const approaches = new Map();
    const cost = game.run('kind => combatKinds[kind]?.cost');
    for (let wave = 0; wave < 12; wave++) {
      if ((wave + 1) % 5 === 0) {
        game.advance();
        continue;
      }
      for (let second = 1; second < sampleSeconds; second++) {
        const enemies = game.sample(second);
        const event = game.run('combat.event');
        const budget = game.run('combat.tuning.budget');
        const spent = enemies.reduce((total, e) => total + cost(kindOf(e)), 0);
        assert.ok(spent <= budget, `${event ?? 'ordinary'} spawns must fit the wave's weighted threat budget`);
        if (!windows.has(event)) windows.set(event, []);
        windows.get(event).push(wave * sampleSeconds + second);
        if (!counts.has(wave)) counts.set(wave, new Map());
        const byEvent = counts.get(wave);
        if (!byEvent.has(event)) byEvent.set(event, []);
        byEvent.get(event).push(...enemies.map(kindOf));
        if (!approaches.has(wave)) approaches.set(wave, new Map());
        const lanes = approaches.get(wave);
        if (!lanes.has(event)) lanes.set(event, []);
        lanes.get(event).push(oppositeLanes(enemies));
      }
      game.advance();
    }
    return { windows, counts, approaches };
  }
  const range = sampleEvents('range', 37);
  const flats = sampleEvents('flats', 91);
  const { windows, counts } = range;
  assert.deepEqual(windows, flats.windows, 'Windows follow the clock, not geography or the RNG');
  for (const id of ['stampede', 'encirclement', 'barrage', 'breeding-season']) {
    const starts = windows.get(id);
    assert.ok(starts?.length > 1, `${id} should last long enough to affect several spawns`);
    assert.ok(starts.some(time => time % sampleSeconds < sampleSeconds - 1 && !starts.includes(time + 1)),
      `${id} must leave its active window before a wave ends`);
  }
  assert.ok(windows.has(null), 'Leave ordinary combat between events');
  function proportion(kinds, eligible) {
    assert.ok(kinds.length, 'A spawn sample cannot be empty');
    return kinds.filter(kind => eligible.includes(kind)).length / kinds.length;
  }
  for (const [site, { approaches }] of [['range', range], ['flats', flats]]) {
    const comparable = [...approaches.values()].filter(events => events.has('encirclement') && events.has(null));
    assert.ok(comparable.length > 0, `${site}: observe ordinary and Encirclement approaches in the same wave`);
    const combine = event => comparable.flatMap(events => events.get(event));
    assert.ok(proportion(combine('encirclement'), [true]) > proportion(combine(null), [true]),
      `${site}: Encirclement should send more packs from opposing directions against the centered player`);
  }
  for (const [id, favored] of [
    ['barrage', ['artillery']],
    ['stampede', ['charger']],
    ['breeding-season', ['broodmother', 'splitter', 'mite']],
  ]) {
    const comparable = [...counts.values()].filter(events => events.has(id) && events.has(null));
    assert.ok(comparable.length > 0, `Observe ordinary and ${id} spawns in the same wave`);
    const combine = event => comparable.flatMap(events => events.get(event));
    assert.ok(proportion(combine(id), favored) > proportion(combine(null), favored),
      `${id} should favor ${favored.join('/')} instead of just increasing volume`);
  }

  const restarted = harness('range');
  const duringEvent = windows.get('barrage')[0];
  while (restarted.run('combat.wave') < Math.floor(duringEvent / sampleSeconds)) restarted.advance();
  restarted.sample(duringEvent % sampleSeconds);
  assert.equal(restarted.run('combat.event'), 'barrage');
  restarted.reset();
  assert.equal(restarted.run('combat.event'), null, 'Reset must clear an active event');
});
