const assert = require('node:assert/strict');
const test = require('node:test');
const { harness } = require('./ice-shelf-harness.cjs');

const point = (x, z = 0) => ({ x, z });
const safety = point(-20, -20);

function trial(game, name) {
  const entry = game.run('name => trialCatalog.find(trial => trial.name === name)')(name);
  // Keep the gameplay assertions independent of the trial's save key. On the
  // baseline, zero progress lets the fixture run through to its scoring check.
  return () => entry ? game.run('trialProgress')(entry.id) : 0;
}

function clearYard(game) {
  const { piles, walls } = game.sim.scrapyard;
  piles.length = walls.length = 0;
  game.place(safety);
  game.rig.inv = Infinity;
}

function pile(game, x, z = 0, kind = 'metal') {
  const bounds = [x - .2, z - .2, x + .2, z + .2];
  const result = { kind, bounds, hp: .1, maxHp: .1 };
  game.sim.scrapyard.piles.push(result);
  game.sim.scrapyard.walls.push(bounds);
  return result;
}

function shoot(game, target) {
  const [left, top, , bottom] = target.bounds;
  game.place(point(left - .8, (top + bottom) / 2));
  game.run('combatRail')(1, 0, 1.5, target.maxHp * 10);
  game.place(safety);
  assert.equal(target.hp, 0, 'The rail shot actually destroys the selected pile');
}

function settled(game) {
  const { hazards } = game.sim.scrapyard;
  assert.ok(hazards.length, 'A destroyed pile leaves a real pending warning');
  assert.ok(game.until(16, () => !hazards.length), 'All scheduled warnings and their aftermath resolve');
}

function restingEnemy(game, at, hp = .01, kind = 'normal') {
  return Object.assign(game.enemy(kind, at), { phase: 'rest', timer: Infinity, hp, maxHP: hp });
}

function bossAt(game, at) {
  const boss = game.boss(at);
  assert.equal(boss.bossId, 'shear');
  return Object.assign(boss, { snaredUntil: Infinity });
}

test('Cascade Failure takes the largest connected chain, including the initiating pile and settling links', () => {
  const game = harness('scrapyard');
  clearYard(game);
  const best = trial(game, 'Cascade Failure');
  const row = (length, z) => Array.from({ length }, (_, i) => pile(game, 2 + 4 * i, z));

  const first = row(2, 0), unrelated = row(2, 15);
  shoot(game, first[0]);
  shoot(game, unrelated[0]);
  settled(game);
  assert.ok([...first, ...unrelated].every(p => p.hp === 0));
  assert.equal(best(), 2, 'Two independent roots never pool their chains');

  const larger = row(4, -15);
  shoot(game, larger[0]);
  settled(game);
  assert.ok(larger.every(p => p.hp === 0));
  assert.equal(best(), 4, 'Later hops retain the initiating pile’s chain');

  const final = row(6, 27);
  shoot(game, final[0]);
  assert.ok(final.slice(1).every(p => p.hp > 0));
  game.advance();
  assert.ok(final.every(p => p.hp === 0), 'Wave-clear settlement breaks the rest of the chain');
  assert.equal(best(), 6);
  shoot(game, row(1, 0)[0]);
  settled(game);
  assert.equal(best(), 6, 'A later smaller chain does not replace the record');
});

test('Occupational Hazard takes credited kills from one detonation, not the full chain or deployment', () => {
  const game = harness('scrapyard');
  clearYard(game);
  const best = trial(game, 'Occupational Hazard');
  const root = pile(game, 2), downstream = pile(game, 6);
  shoot(game, root);
  const groups = [
    ...Array.from({ length: 3 }, () => restingEnemy(game, point(-1))),
    ...Array.from({ length: 2 }, () => restingEnemy(game, point(9))),
  ];
  const mite = restingEnemy(game, point(-1), .01, 'mite');
  settled(game);
  assert.equal(downstream.hp, 0);
  assert.ok([...groups, mite].every(e => e.hp <= 0 && !game.sim.enemies.includes(e)));
  assert.equal(game.run('score'), groups.length, 'The mite dies without an enemy kill credit');
  assert.equal(best(), 3, 'The first blast’s three credits and the second’s two are separate');

  const next = pile(game, 2, 15);
  shoot(game, next);
  for (let i = 0; i < 4; i++) restingEnemy(game, point(-1, 15));
  const weaponOnly = restingEnemy(game, point(-1, 15));
  assert.equal(game.run('combatDamage')(weaponOnly, 1), true);
  settled(game);
  assert.equal(game.run('score'), 10);
  assert.equal(best(), 4, 'A weapon kill in the footprint is not a detonation kill');

  const center = point(2, -15);
  shoot(game, pile(game, center.x, center.z, 'munitions'));
  const first = Array.from({ length: 3 }, () => restingEnemy(game, center));
  assert.ok(game.until(4, () => first.every(e => !game.sim.enemies.includes(e))), 'The first munitions burst kills three');
  const second = Array.from({ length: 3 }, () => restingEnemy(game, center));
  settled(game);
  assert.ok(second.every(e => !game.sim.enemies.includes(e)), 'The follow-up burst kills three more');
  assert.equal(game.run('score'), 16);
  assert.equal(best(), 4, 'Separate bursts from even the same pile do not pool their kills');
});

test('Warranty Void credits each boss once per detonation, even if its first damaging contact is lingering fire', () => {
  const game = harness('scrapyard');
  clearYard(game);
  const hits = trial(game, 'Warranty Void');
  shoot(game, pile(game, 2, 0, 'fuel'));
  const [fire] = game.sim.scrapyard.hazards;
  const initial = bossAt(game, point(0));
  const late = bossAt(game, point(2, 12));
  const initialHP = initial.hp;
  assert.ok(game.until(4, () => initial.hp < initialHP), 'The initial detonation hits the first real boss');
  assert.equal(late.hp, late.maxHP);
  assert.equal(hits(), 1);

  Object.assign(late, point(4));
  const afterBlast = initial.hp;
  assert.ok(game.until(.5, () => late.hp < late.maxHP), 'A late entrant takes a damaging fire tick');
  assert.equal(hits(), 2);
  const afterFirstTick = late.hp;
  assert.ok(game.until(4, () => !game.sim.scrapyard.hazards.includes(fire)));
  assert.ok(initial.hp < afterBlast && late.hp < afterFirstTick, 'Both bosses take additional real fire damage');
  assert.equal(hits(), 2, 'Subsequent fire ticks do not count again for either boss');

  game.reset();
  clearYard(game);
  shoot(game, pile(game, 2, 0, 'munitions'));
  const next = bossAt(game, point(0));
  Object.assign(next, { hp: 100, maxHP: 100 });
  settled(game);
  assert.ok(next.hp < next.maxHP);
  assert.equal(hits(), 5, 'The three distinct munitions bursts add to career progress, even from one pile');
});

test('Hostile Takeover inherits an elite trigger through scrap chains but excludes the elite itself', () => {
  const game = harness('scrapyard');
  const kills = trial(game, 'Hostile Takeover');

  for (const [hostile, expected] of [[false, 0], [true, 2], [true, 4]]) {
    game.reset();
    clearYard(game);
    const root = pile(game, 2), relay = pile(game, 6);
    const direct = restingEnemy(game, point(-1));
    const downstream = restingEnemy(game, point(9));
    if (hostile) {
      const instigator = restingEnemy(game, point(0), .1);
      Object.assign(instigator, { maxHP: 2, mutations: ['volatile'] });
      game.step();
      assert.equal(instigator.eliteTell?.kind, 'elite-vent', 'A living elite warns its actual vent');
      assert.ok(game.until(2, () => root.hp === 0), 'The vent itself breaks the root pile');
      assert.ok(relay.hp > 0, 'The vent cannot reach the relay');
      settled(game);
      assert.ok(instigator.hp <= 0 && !game.sim.enemies.includes(instigator), 'The scrap does kill its instigator');
    } else {
      shoot(game, root);
      settled(game);
    }
    assert.equal(relay.hp, 0);
    assert.ok([direct, downstream].every(e => e.hp <= 0 && !game.sim.enemies.includes(e)));
    assert.equal(kills(), expected, 'Only the two other kills in each hostile chain count');
  }
});

for (const source of ['charger', 'boss', 'artillery']) {
  test(`Hostile Takeover recognizes a ${source} trigger`, () => {
    const game = harness('scrapyard');
    clearYard(game);
    const kills = trial(game, 'Hostile Takeover');
    const root = pile(game, 2);
    const victim = restingEnemy(game, point(3));

    let instigator;
    if (source === 'charger') {
      instigator = restingEnemy(game, point(0), .1, 'charger');
      Object.assign(instigator, { phase: 'charge', timer: 1, angle: Math.PI / 2 });
    } else if (source === 'boss') {
      const boss = bossAt(game, point(-4));
      game.place(point(0));
      game.run('combatBossTell')(boss);
      assert.ok(game.sim.strikes.some(s => s.kind === 'shear' && s.owner === boss));
      game.place(safety);
    } else {
      instigator = restingEnemy(game, point(-1), .1, 'artillery');
      game.combat.artilleryReady = 0;
      game.run('combatArtillery')(game.combat.tuning, point(2), instigator);
      assert.ok(game.sim.strikes.some(s => s.kind === 'artillery'));
    }

    assert.ok(game.until(4, () => root.hp === 0), `The ${source} attack breaks the root pile`);
    if (instigator) Object.assign(instigator, { phase: 'rest', timer: Infinity });
    settled(game);
    assert.ok(victim.hp <= 0 && !game.sim.enemies.includes(victim));
    if (instigator) assert.ok(instigator.hp <= 0, 'The instigator is not spared from scrap damage');
    assert.equal(kills(), 1);
  });
}

test('Everything Must Go floors the share destroyed in a single deployment and keeps only the best', () => {
  const game = harness('scrapyard');
  const best = trial(game, 'Everything Must Go');
  const damage = game.run('scrapyardDamage');
  const destroyShare = (fraction, acrossWaves = false) => {
    game.reset();
    const { piles } = game.sim.scrapyard;
    const count = Math.ceil(piles.length * fraction);
    assert.ok(count < piles.length);
    if (acrossWaves) {
      damage(piles[0].bounds, piles[0].hp);
      game.advance();
      assert.equal(piles[0].hp, 0, 'A new wave is still in the same damaged yard');
    }
    const intact = piles.filter(p => p.hp > 0);
    for (const target of intact.slice(0, count - (piles.length - intact.length))) damage(target.bounds, target.hp);
    damage(piles[0].bounds, piles[0].maxHp);
    const partial = piles.find(p => p.hp > 0);
    damage(partial.bounds, partial.hp / 2);
    assert.equal(piles.filter(p => p.hp === 0).length, count);
    game.rig.hp = 0;
    game.step();
    assert.ok(game.combat.done, 'The damaged yard belongs to a finished deployment');
    return Math.floor(100 * count / piles.length);
  };

  const first = destroyShare(.41); // 23 / 55 currently distinguishes flooring from rounding.
  assert.equal(best(), first, 'Repeated damage and partial wear do not inflate the floor');
  assert.ok(destroyShare(.3) < first);
  assert.equal(best(), first, 'Two incomplete runs never combine or dilute the better run');
  const last = destroyShare(.95, true);
  assert.equal(best(), last, 'Destruction from both waves counts within the same deployment');
});
