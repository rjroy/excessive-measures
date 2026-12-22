const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { dt, harness } = require('./ice-shelf-harness.cjs');

const materials = ['metal', 'fuel', 'battery', 'gas', 'munitions'];
const origin = { x: 0, z: 0 };
const distant = { x: -24, z: -24 };
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const offset = ({ x, z }, dx, dz) => ({ x: x + dx, z: z + dz });
const warned = hazard => typeof hazard.kind === 'string' && Number.isFinite(hazard.x) &&
  Number.isFinite(hazard.z) && Number.isFinite(hazard.r) && hazard.r > 0 && hazard.delay > 0;

function yardGame() {
  const game = harness('scrapyard');
  assert.equal(game.sim.site, game.run('combatSites.scrapyard'));
  assert.ok(Array.isArray(game.sim.scrapyard?.hazards), 'Scrapyard reset exposes its armed hazard queue');
  return {
    ...game,
    get yard() { return game.sim.scrapyard; },
    rail: game.run('combatRail'),
    hasShot: game.run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)'),
  };
}

function fixture() {
  const game = yardGame();
  game.yard.piles.length = game.yard.walls.length = 0;
  return game;
}

function scrap(game, kind, { x, z } = { x: 2, z: 0 }, hp = 1) {
  const bounds = [x - .2, z - .2, x + .2, z + .2];
  const pile = { kind, bounds, hp, maxHp: hp };
  game.yard.piles.push(pile);
  game.yard.walls.push(bounds);
  return pile;
}

function enemy(game, at, hp = 100) {
  return Object.assign(game.enemy('normal', at), { phase: 'rest', timer: Infinity, hp, maxHP: hp });
}

function breakWithRail(game, pile) {
  game.place(origin);
  game.rail(1, 0, 4, pile.maxHp * 10);
  assert.equal(pile.hp, 0, 'The real rail hit breaks the pile');
  assert.equal(game.hasShot(origin, { x: 4, z: 0 }), true, 'Cover opens immediately, before any detonation');
}

function warning(game, matches = () => true) {
  const find = () => game.yard.hazards.find(hazard => warned(hazard) && matches(hazard));
  let next = find();
  if (!next) assert.ok(game.until(4, () => (next = find())),
    'The broken pile produces a delayed, locatable warning');
  return next;
}

test('a fresh yard has more than 36 live piles and all five materials without passive erosion', () => {
  const game = yardGame();
  const { piles, walls, hazards } = game.yard;
  assert.ok(piles.length > 36);
  assert.equal(walls.length, piles.length);
  assert.deepEqual(new Set(Array.from(piles, pile => pile.kind)), new Set(materials));
  const before = piles.map(pile => pile.hp);
  assert.ok(piles.every(pile => pile.hp > 0 && pile.hp === pile.maxHp));
  game.wait(2);
  assert.deepEqual(piles.map(pile => pile.hp), before, 'Intact scrap only wears from gameplay impacts');
  assert.equal(hazards.length, 0);
});

test('metal shrapnel gives a warning, then hurts the rig, kills an enemy for credit, and wears nearby scrap', () => {
  const game = fixture();
  const source = scrap(game, 'metal');
  breakWithRail(game, source);
  const blast = warning(game);
  const pending = game.yard.hazards.length;
  game.rail(1, 0, 4, source.maxHp * 10);
  assert.equal(game.yard.hazards.length, pending, 'A second shot through the gap cannot rearm destroyed scrap');
  game.place(offset(blast, -blast.r * .55, 0));
  const victim = enemy(game, offset(blast, blast.r * .55, 0), .01);
  const neighbor = scrap(game, 'metal', offset(blast, 0, blast.r * .65), 100);
  const hull = game.rig.hp, score = game.run('score'), defeated = game.combat.deployment.defeated;
  game.step();
  assert.equal(game.rig.hp, hull, 'The warned rig has a safe tick');
  assert.equal(victim.hp, victim.maxHP, 'Warning has not yet hurt the enemy');
  assert.equal(neighbor.hp, neighbor.maxHp, 'Warning has not yet eroded its neighbor');
  assert.ok(game.until(5, () => game.rig.hp < hull && !game.sim.enemies.includes(victim) &&
    neighbor.hp < neighbor.maxHp), 'The shrapnel eventually affects all three');
  assert.equal(game.run('score'), score + 1);
  assert.equal(game.combat.deployment.defeated, defeated + victim.threat);
});

test('the rig can steer clear during a fuel warning and the blast leaves damaging fire behind', () => {
  const game = fixture();
  const source = scrap(game, 'fuel');
  breakWithRail(game, source);
  const blast = warning(game);
  const at = { x: blast.x, z: blast.z };
  const probe = enemy(game, at);
  const margin = Math.min(blast.r * .1, blast.delay);
  game.place(offset(at, blast.r - margin, 0));
  const hull = game.rig.hp;
  game.hold('right');
  assert.ok(game.until(blast.delay + .25, () => game.rig.x > at.x + blast.r),
    'Ordinary steering can leave the warned footprint');
  game.hold(undefined);
  assert.ok(game.until(5, () => probe.hp < probe.maxHP), 'The fuel blast hits the enemy that stayed');
  assert.equal(game.rig.hp, hull, 'The rig that stepped out takes no blast damage');

  game.place(distant);
  game.sim.enemies.splice(game.sim.enemies.indexOf(probe), 1);
  const entrant = enemy(game, at);
  assert.ok(game.until(2, () => entrant.hp < entrant.maxHP), 'A fresh entrant is hurt after the initial blast');
});

test('a battery discharge damages and briefly stops a surviving pursuer', () => {
  const game = fixture();
  breakWithRail(game, scrap(game, 'battery'));
  const blast = warning(game);
  game.place(distant);
  const pursuer = enemy(game, blast);
  assert.ok(game.until(5, () => pursuer.hp < pursuer.maxHP), 'The warned battery discharges');
  assert.ok(pursuer.hp > 0);
  pursuer.phase = 'pursue';
  const stunnedAt = { x: pursuer.x, z: pursuer.z };
  game.step(2);
  assert.equal(distance(pursuer, stunnedAt), 0, 'The living enemy cannot pursue during the stun');
  assert.ok(game.until(5, () => distance(pursuer, stunnedAt) > .25), 'Pursuit resumes after the stun');
});

test('gas sends cylinders away from the pile and warns a displaced impact', () => {
  const game = fixture();
  breakWithRail(game, scrap(game, 'gas'));
  game.place(distant);
  const source = { x: 2, z: 0 };
  let impact;
  let last = [];
  assert.ok(game.until(6, () => {
    const warnings = game.yard.hazards.filter(hazard => warned(hazard) && distance(source, hazard) > .4);
    impact = warnings.find(hazard => last.some(at => at.kind === hazard.kind && distance(at, hazard) < 1e-6));
    last = Array.from(warnings, ({ kind, x, z }) => ({ kind, x, z }));
    return impact;
  }), 'A launched cylinder produces a stable warning at a displaced impact site');
  const probe = enemy(game, { x: impact.x, z: impact.z });
  assert.equal(probe.hp, probe.maxHP, 'A warned impact is not an instant hit');
  assert.ok(game.until(6, () => probe.hp < probe.maxHP), 'The cylinder explodes at the displaced impact');
});

test('munitions threaten successive warned bursts rather than one instant detonation', () => {
  const game = fixture();
  breakWithRail(game, scrap(game, 'munitions'));
  const first = warning(game);
  game.place(distant);
  const probe = enemy(game, { x: first.x, z: first.z });
  assert.ok(game.until(5, () => probe.hp < probe.maxHP), 'The first munitions blast resolves');
  const later = warning(game, hazard => hazard !== first);
  const laterProbe = enemy(game, { x: later.x, z: later.z });
  const health = laterProbe.hp;
  game.step();
  assert.equal(laterProbe.hp, health, 'The follow-up still has its own warning tick');
  assert.ok(game.until(5, () => laterProbe.hp < health), 'The follow-up resolves into a distinct damaging burst');
});

test('a blast breaks its neighbor before the neighbor can hurt a second-hop target', () => {
  const game = fixture();
  breakWithRail(game, scrap(game, 'metal'));
  const root = warning(game);
  game.place(distant);
  const neighbor = scrap(game, 'metal', offset(root, 0, root.r * .78), .01);
  const outside = enemy(game, offset(root, 0, root.r * 1.16));
  assert.ok(game.until(5, () => neighbor.hp === 0), 'The first blast breaks scrap in its own radius');
  assert.equal(outside.hp, outside.maxHP, 'The neighboring pile cannot damage the second hop on that same tick');
  const next = warning(game, hazard => hazard !== root);
  assert.ok(distance(next, outside) < next.r, 'The second hop has entered a fresh warning footprint');
  assert.ok(game.until(5, () => outside.hp < outside.maxHP), 'The next hop resolves on its own later tick');
});

test('scrap-caused enemy defeat clears a spent wave, and deployment reset discards pending warnings', () => {
  const game = fixture();
  breakWithRail(game, scrap(game, 'metal'));
  const blast = warning(game);
  game.place(distant);
  const last = enemy(game, { x: blast.x, z: blast.z }, .01);
  game.combat.deployment.remaining = game.combat.deployment.available = 0;
  assert.ok(game.until(7, () => game.run('fieldOffer')), 'The last credited loss leads to a normal wave offer');
  assert.ok(!game.sim.enemies.includes(last));
  assert.equal(game.run('score'), 1);
  const pausedAt = game.sim.time;
  game.wait(.25);
  assert.equal(game.sim.time, pausedAt, 'The actual offer pauses combat');

  const reset = fixture();
  breakWithRail(reset, scrap(reset, 'munitions'));
  warning(reset);
  reset.reset();
  assert.equal(reset.yard.hazards.length, 0, 'A new deployment inherits no pending bursts');
  assert.ok(reset.yard.piles.length > 36 && reset.yard.piles.every(pile => pile.hp === pile.maxHp));
  const hull = reset.rig.hp;
  reset.wait(4);
  assert.equal(reset.rig.hp, hull, 'No delayed burst leaks into the new deployment');
});

test('a warned scrap blast can end the encounter when the rig stays inside at one hull', () => {
  const game = fixture();
  game.run('const scrapResults = []; finish = won => scrapResults.push(won);');
  breakWithRail(game, scrap(game, 'metal'));
  const blast = warning(game);
  game.place(blast);
  game.rig.hp = 1;
  game.step();
  assert.equal(game.rig.hp, 1, 'Even a lethal hazard gives its warning first');
  assert.ok(game.until(5, () => game.combat.done), 'Staying in the footprint causes a real combat loss');
  assert.equal(game.rig.hp, 0);
  assert.deepEqual(Array.from(game.run('scrapResults')), [false]);
  game.wait(.5);
  assert.deepEqual(Array.from(game.run('scrapResults')), [false], 'The remaining queue cannot finish the encounter twice');
});

function hitPileFromLeft(game, pile, damage = pile.maxHp * 10) {
  const [left, top, , bottom] = pile.bounds;
  game.place({ x: left - .8, z: (top + bottom) / 2 });
  game.rail(1, 0, 2, damage);
}

test('a pending chain from the authored fuel bay cannot prolong or hurt the cleared wave', () => {
  const game = yardGame();
  const pileAt = (x, z) => game.yard.piles.find(pile => pile.bounds[0] === x && pile.bounds[1] === z);
  const fuel = pileAt(17, -10), neighbor = pileAt(9, -7);
  const relay = pileAt(23, -5), downstream = pileAt(25, 5);
  assert.ok(fuel?.kind === 'fuel' && neighbor && relay?.kind === 'fuel' && downstream?.kind === 'munitions',
    'The authored fuel bay and downstream chain are present');
  hitPileFromLeft(game, neighbor, 1);
  assert.ok(neighbor.hp > 0 && neighbor.hp < neighbor.maxHp, 'The terrain has preexisting wear');
  hitPileFromLeft(game, fuel);
  assert.equal(fuel.hp, 0);
  const blast = warning(game, hazard => hazard.kind === 'fuel');
  game.place({ x: blast.x, z: blast.z });
  const hull = game.rig.hp;
  const last = enemy(game, distant, .01);
  game.combat.deployment.remaining = game.combat.deployment.available = 0;
  game.run('combatDamage')(last, last.hp);
  game.step();
  assert.ok(!game.sim.enemies.includes(last));
  assert.ok(downstream.bounds[1] - blast.z > blast.r, 'The first blast cannot directly reach the downstream pile');
  for (const pile of [relay, downstream]) {
    assert.equal(pile.hp, pile.maxHp, 'The chain targets are untouched when the last enemy falls');
  }

  assert.ok(game.until(3, () => game.run('fieldOffer')), 'The wave opens a normal offer instead of waiting out the chain');
  assert.equal(game.rig.hp, hull, 'Standing in the former blast footprint after victory costs no hull');
  assert.equal(game.yard.hazards.length, 0, 'Terrain settlement is complete when the offer opens');
  for (const pile of [relay, downstream]) {
    assert.equal(pile.hp, 0, 'The settling chain destroys cover beyond the original fuel pile');
    assert.ok(!game.yard.walls.includes(pile.bounds), 'The settling chain physically opens the new gap');
  }
  assert.ok(game.run("resolveOffer('skip')"));
  assert.equal(game.combat.wave, 1);
  game.combat.spawn = Infinity;
  game.wait(5);
  assert.equal(game.rig.hp, hull, 'No blast from the cleared wave carries over');
  assert.equal(game.yard.hazards.length, 0);
  assert.equal(fuel.hp, 0, 'The destroyed fuel pile stays destroyed through the offer');
  assert.ok(!game.yard.walls.includes(fuel.bounds), 'The gap remains open');
  assert.equal(downstream.hp, 0, 'The downstream destruction survives the transition too');
  assert.ok(neighbor.hp < neighbor.maxHp, 'The next wave does not heal existing terrain wear');
});

test('a mortar that kills the last elite makes its canceled vent irrelevant to fuel fire that tick', () => {
  const game = yardGame();
  const fuel = game.yard.piles.find(pile => pile.bounds[0] === 17 && pile.bounds[1] === -10);
  assert.equal(fuel?.kind, 'fuel');
  hitPileFromLeft(game, fuel);
  const fire = warning(game, hazard => hazard.kind === 'fuel');
  game.place({ x: 8.34, z: -8 });
  assert.ok(distance(game.rig, fire) > fire.r, 'The rig starts outside the fuel footprint');
  assert.ok(game.until(5, () => fire.delay === 0 && fire.life > 0), 'The fuel ignites before the engagement');

  const last = enemy(game, { x: 2, z: -8 }, 2);
  Object.assign(last, { hp: .5, mutations: ['volatile'] });
  game.step();
  const vent = last.eliteTell;
  assert.ok(vent?.kind === 'elite-vent' && game.sim.strikes.includes(vent), 'The surviving elite warns a real vent');
  game.combat.deployment.remaining = game.combat.deployment.available = 0;
  game.rig.hp = 1;
  const score = game.run('score');
  game.run('combatCallStrike')(last, 'proximity', false, 1);
  const mortar = game.sim.strikes.find(strike => strike.kind === 'mortar');
  assert.ok(mortar && mortar.at < vent.at, 'The mortar arrives before the vent can resolve');

  game.hold('right');
  for (let tick = 0; tick < 65 && game.sim.strikes.includes(mortar); tick++) {
    assert.equal(game.rig.hp, 1, 'The rig is unharmed before the mortar impact');
    assert.ok(distance(game.rig, fire) > fire.r, 'The rig is still outside the fire before the mortar impact');
    game.step();
  }
  assert.ok(!game.sim.strikes.includes(mortar), 'The real mortar resolves');
  assert.ok(!game.sim.enemies.includes(last) && game.run('score') === score + 1, 'The mortar kills the last elite for credit');
  assert.ok(!game.sim.strikes.includes(vent), 'The dead elite cannot complete its vent');
  assert.ok(fire.life > 0 && distance(game.rig, fire) < fire.r, 'The rig has just reached the still-burning footprint');
  assert.equal(game.rig.hp, 1, 'A canceled tell must not let lingering fire kill the rig on the mortar tick');
});

test('a battery discharge does not keep an Architect barricade alive past its expiry', () => {
  const game = yardGame();
  const battery = game.yard.piles.find(pile => pile.bounds[0] === 11 && pile.bounds[1] === 6);
  assert.equal(battery?.kind, 'battery');
  hitPileFromLeft(game, battery);
  const blast = warning(game, hazard => hazard.kind === 'battery');
  game.place(distant);
  const barricade = game.run(`life => {
    if (!combatEnterBoss(combatBossById.get('architect'), () => false, 0)) return null;
    const boss = Object.assign(sim.enemies.at(-1), { x: 0, z: 0, bossReady: Infinity });
    return combatBossAux(boss, 'barricade', { x: 9, z: 8 }, life);
  }`)(blast.delay + 4 * dt);
  assert.ok(barricade && distance(barricade, blast) < blast.r, 'The real Architect barricade is inside the warning');
  const expires = barricade.auxEnd;
  assert.ok(game.until(blast.delay + dt, () => blast.delay === 0), 'The battery discharges just before expiry');
  assert.ok(game.sim.enemies.includes(barricade) && barricade.hp > 0 && barricade.hp < barricade.maxHP,
    'The discharge damages the barricade without destroying it');
  assert.ok(game.sim.time < expires, 'The damaged barricade has not reached its deadline yet');
  assert.ok(game.until(expires - game.sim.time + dt, () => game.sim.time >= expires));
  assert.ok(!game.sim.enemies.includes(barricade), 'A battery hit cannot postpone the barricade’s timed removal');
});

test('a spent elite burst cannot keep lingering scrap fire dangerous during its cosmetic tail', () => {
  const game = fixture();
  breakWithRail(game, scrap(game, 'fuel'));
  const fire = warning(game, hazard => hazard.kind === 'fuel');
  game.place(distant);
  assert.ok(game.until(5, () => fire.delay <= 0 && fire.life > 0), 'The fuel has ignited but not expired');
  const burst = game.run('combatHostileTell')('elite-burst', distant.x, distant.z, 2, dt / 2);
  assert.ok(burst.hostile && !burst.spent);
  assert.equal(game.sim.enemies.length, 0);
  assert.equal(game.sim.eliteBursts.length, 0);
  game.combat.deployment.remaining = game.combat.deployment.available = 0;
  game.place(fire);
  assert.equal(game.rig.inv, 0);
  const hull = game.rig.hp;

  game.step();
  assert.ok(burst.spent, 'Real ordnance resolves the final hostile hit before processing fire');
  assert.equal(game.rig.hp, hull, 'The spent strike is no reason to apply post-victory fire damage');
  game.wait(.16);
  assert.equal(game.rig.hp, hull, 'The cosmetic tail never restores danger');
});

test('a fallen Architect’s standing barricade cannot keep lingering fuel fire dangerous', () => {
  const game = fixture();
  breakWithRail(game, scrap(game, 'fuel'));
  const fire = warning(game, hazard => hazard.kind === 'fuel');
  game.place(distant);
  assert.ok(game.until(5, () => fire.delay === 0 && fire.life > 0), 'The fuel has ignited');
  const { boss, barricade } = game.run(`() => {
    if (!combatEnterBoss(combatBossById.get('architect'), () => false, 0)) return {};
    const boss = Object.assign(sim.enemies.at(-1), { x: -12, z: 0, hp: .5 });
    const barricade = combatBossAux(boss, 'barricade', { x: -8, z: 0 });
    return { boss, barricade };
  }`)();
  assert.ok(barricade, 'The Architect erects a real barricade');
  game.combat.deployment.remaining = game.combat.deployment.available = 0;
  game.place(fire);
  assert.equal(game.rig.inv, 0);
  const hull = game.rig.hp, life = fire.life;

  // Ordnance can kill the boss before the fire step, but combatDeaths comes later.
  assert.ok(game.run('combatDamage')(boss, 1), 'The Architect takes a lethal hit');
  assert.ok(barricade.hp > 0 && game.sim.enemies.includes(barricade), 'The barricade is still standing before cleanup');
  assert.equal(game.sim.enemies.filter(unit => unit.hp > 0).length, 1);
  assert.equal(game.run('combatPendingHostileOrdnance(false)'), false);
  game.run('scrapyardStepHazards')(dt);
  assert.ok(fire.life < life, 'The lingering fire gets its real damage tick');
  assert.equal(game.rig.hp, hull, 'A barricade left by a fallen boss cannot keep the rig vulnerable');
});

for (const fuelFirst of [true, false]) {
  test(`nearby fuses leave room for the full fuel burn when ${fuelFirst ? 'fuel' : 'metal'} is armed first`, () => {
    const game = fixture();
    const fuel = scrap(game, 'fuel', { x: 2, z: 0 });
    const metal = scrap(game, 'metal', { x: 2, z: 8 });
    const arm = pile => {
      hitPileFromLeft(game, pile);
      assert.equal(pile.hp, 0);
      const z = (pile.bounds[1] + pile.bounds[3]) / 2;
      return warning(game, hazard => hazard.kind === pile.kind && Math.abs(hazard.z - z) < .1);
    };
    let fire, shrapnel;
    if (fuelFirst) {
      fire = arm(fuel);
      shrapnel = arm(metal);
    } else {
      // Both preliminary warnings overlap the target metal but not the
      // incoming fuel. The target cannot take an earlier slot between them.
      arm(scrap(game, 'metal', { x: 2, z: 18 }));
      arm(scrap(game, 'metal', { x: 2, z: 17 }));
      shrapnel = arm(metal);
      const control = fixture();
      breakWithRail(control, scrap(control, 'fuel'));
      const solo = warning(control);
      const burstOnlyGap = 2 * solo.delay, fullBurn = solo.delay + solo.life;
      const lead = shrapnel.delay - (burstOnlyGap + fullBurn) / 2;
      assert.ok(lead > 0, 'The preliminary warnings leave a testable insertion gap');
      game.place(distant);
      game.wait(lead);
      assert.ok(shrapnel.delay > burstOnlyGap && shrapnel.delay < fullBurn,
        'The incoming burst fits before metal, but its fire would still be burning');
      fire = arm(fuel);
    }
    assert.ok(distance(fire, shrapnel) < fire.r + shrapnel.r, 'The warning footprints overlap');
    game.place(distant);
    const probe = enemy(game, { x: fire.x, z: fire.z });
    let firedAt, burnedUntil, metalAt;
    assert.ok(game.until(12, () => {
      if (fire.delay <= 0) firedAt ??= game.sim.time;
      if (firedAt !== undefined && !game.yard.hazards.includes(fire)) burnedUntil ??= game.sim.time;
      if (shrapnel.delay <= 0) metalAt ??= game.sim.time;
      return burnedUntil !== undefined && metalAt !== undefined;
    }), 'Both fuses resolve and the fire burns out');
    assert.ok(probe.hp < probe.maxHP, 'The fire site was genuinely damaging');
    if (fuelFirst) assert.ok(metalAt >= burnedUntil, 'An armed fuel fire reserves its full damaging interval');
    else assert.ok(metalAt < firedAt || metalAt >= burnedUntil, 'Fuel cannot be inserted into a gap that overlaps its burn');
  });
}

test('the same fixed launch seed repeats multiple gas landings after an unrelated RNG draw and reset', () => {
  // Load the launch seed before the combat slice, as browser startup does.
  const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
  const from = source.indexOf("const FIXED_SEED = launchParam('seed')");
  const to = source.indexOf('// Without WebGL', from);
  const rulesFrom = source.indexOf('const combatWaves', to);
  const rulesTo = source.indexOf('const fieldMaxHP', rulesFrom);
  assert.ok(from >= 0 && to > from && rulesFrom > to && rulesTo > rulesFrom);
  const context = vm.createContext({
    launchParam: key => key === 'seed' ? '42' : null,
    kit: 1, score: 0, shake: 0, dt, activeProtocol: 'none',
    targetingMode: () => 'proximity', payloadMode: () => 'pool', reactionMode: () => 'blast',
    usesCryo: () => false, usesTrail: () => false, usesArc: () => false, usesShards: () => false,
    fx() {}, sound() {}, noise() {},
  });
  const run = code => vm.runInContext(code, context);
  run(source.slice(from, to) + source.slice(rulesFrom, rulesTo));
  const game = {
    get yard() { return run('sim.scrapyard'); },
    rail: run('combatRail'),
    place: run('at => Object.assign(sim.p, at)'),
    hasShot: run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)'),
  };
  function landings() {
    run("resetCombat('scrapyard')");
    game.yard.piles.length = game.yard.walls.length = 0;
    breakWithRail(game, scrap(game, 'gas'));
    return Array.from(game.yard.hazards.filter(hazard => hazard.kind === 'gas' && warned(hazard)),
      ({ x, z }) => [x, z]);
  }

  const first = landings();
  assert.ok(first.length > 1, 'One gas pile launches multiple warned cylinders');
  assert.ok(new Set(first.map(point => point.join(','))).size > 1, 'The cylinders land at distinct sites');
  run('random()');
  assert.deepEqual(landings(), first, 'A fixed launch seed is not the mutable encounter RNG state');
});

test('successive munitions warnings grow and their resolved bursts deal more damage', () => {
  const game = fixture();
  breakWithRail(game, scrap(game, 'munitions'));
  const first = warning(game);
  game.place(distant);
  const probe = enemy(game, { x: first.x, z: first.z });
  const radii = [], hits = [];
  const seen = new Set();
  let health = probe.hp;
  const observe = () => {
    for (const hazard of game.yard.hazards) {
      if (hazard.kind !== 'munitions' || !warned(hazard) || seen.has(hazard)) continue;
      radii.push(hazard.r);
      seen.add(hazard);
    }
    if (probe.hp < health) {
      hits.push(health - probe.hp);
      health = probe.hp;
    }
    return !game.yard.hazards.length;
  };
  observe();
  assert.ok(game.until(12, observe), 'The munitions sequence finishes');
  assert.ok(hits.length > 1 && hits.length === radii.length, 'Each distinct warning precedes a damaging burst');
  for (let i = 1; i < hits.length; i++) {
    assert.ok(radii[i] > radii[i - 1] && hits[i] > hits[i - 1], 'The next burst is larger and stronger');
  }
});
