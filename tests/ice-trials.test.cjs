const assert = require('node:assert/strict');
const test = require('node:test');
const { dt, harness } = require('./ice-shelf-harness.cjs');

const shore = x => ({ x, z: .375 });
const speed = ({ vx, vz }) => Math.hypot(vx, vz);
const progress = (game, id) => game.run('trialProgress')(id);
const wet = (game, point) => Boolean(game.run('iceInWater')(point));
const open = (...columns) => Object.fromEntries(columns.map(column => [column, 0]));

// A square grid gives these tests known crossing lengths without depending on
// map tuning. Only the chosen cells in the central row are finite plates.
function shelf(game, sheets = {}, spacing = .75) {
  const { halfX, halfZ } = game.sim.site;
  const cols = 2 * halfX / spacing, rows = 2 * halfZ / spacing;
  const plates = [], packed = [];
  const cells = Array.from({ length: cols * rows }, (_, i) => {
    const col = i % cols - cols / 2, row = Math.floor(i / cols) - rows / 2;
    const x = col * spacing, z = row * spacing;
    const state = row === 0 ? sheets[col] ?? Infinity : Infinity;
    const remaining = state === 'warning' ? 0 : state;
    const plate = {
      x: x + spacing / 2, z: z + spacing / 2,
      capacity: remaining === Infinity ? Infinity : 1,
      remaining, collapseAt: state === 'warning' ? .75 : null,
      brokenAt: state === 0 ? 0 : null, refreezeAtWave: null,
      points: [[x, z], [x + spacing, z], [x + spacing, z + spacing], [x, z + spacing]],
    };
    (remaining === Infinity ? packed : plates).push(plate);
    return plate;
  });
  Object.assign(game.sim.ice, { cells, plates, packed, cols, rows, spacing, revision: 0 });
}

function defeat(game, position = { x: game.rig.x, z: game.rig.z + 2 }) {
  const victim = game.enemy('normal', position);
  assert.equal(game.run('combatDamage')(victim, 1000), true, 'A production lethal hit defeats the target');
  game.run('combatDeaths')();
  assert.ok(!game.sim.enemies.includes(victim));
}

test('each Ice Shelf Garage reward tier uses the configured cosmetic name and slot', () => {
  const game = harness();
  const catalog = game.run('trialCatalog').filter(trial => trial.site === 'ice');
  const items = game.run('trialItems')().filter(item => item.site === 'ice');
  for (const { id, slot, reward } of catalog) {
    const rewards = items.filter(item => item.trialId === id);
    assert.deepEqual(Array.from(rewards, item => [item.rank, item.slot, item.name]),
      [1, 2, 3].map(rank => [rank, slot, reward]));
  }
});

test('Mind the Gap requires one continuous unit of open shelf water and two dry endpoints', () => {
  for (const [label, sheets, from, to, expected, spacing] of [
    ['dry lane', {}, -.5, 3, 0],
    ['unbroken sheet', { 0: 1, 1: 1 }, -.5, 3, 0],
    ['exhausted sheet still in its warning phase', { 0: 'warning', 1: 'warning' }, -.5, 3, 0],
    ['three-quarter-unit graze', open(0), -.5, 3, 0],
    ['two short stretches separated by ice', open(0, 2), -.5, 3, 0],
    ['rig in water', open(0, 1, 2), .25, 3, 0],
    ['target in water', open(0, 1, 2), -.5, 2, 0],
    ['target in exterior ocean', {}, 58, 61, 0],
    ['exactly one unit', open(0), -.5, 3, 1, 1],
    ['continuous water across two adjacent plates', open(0, 1), -.5, 3, 1],
  ]) {
    const game = harness();
    shelf(game, sheets, spacing);
    game.place(shore(from));
    game.step();
    defeat(game, shore(to));
    game.run('combatDeaths')();
    assert.equal(progress(game, 'gap'), expected, label);
  }
});

test('Mind the Gap excludes a burrowed but damageable Excavator across a qualifying gap', () => {
  for (const burrowed of [false, true]) {
    const game = harness();
    shelf(game, open(0, 1));
    game.place(shore(-.5));
    game.step();
    const excavator = game.run(`position => {
      if (!combatEnterBoss(combatBossById.get('excavator'), () => false, 0)) throw new Error('The Excavator did not enter');
      return Object.assign(sim.enemies.at(-1), position);
    }`)(shore(3));
    if (burrowed) game.run('combatBossTell')(excavator);
    assert.equal(Boolean(excavator.burrowed), burrowed);
    assert.ok(!wet(game, game.rig) && !wet(game, excavator), 'Both positions map to dry ice');
    const damage = game.run('combatDamage');
    const hull = excavator.hp;
    assert.equal(damage(excavator, .25, false, true), false);
    assert.ok(excavator.hp < hull, 'An ongoing hit can still damage the boss');
    assert.equal(damage(excavator, 1e4, false, true), true);
    game.run('combatDeaths')();
    assert.ok(!game.sim.enemies.includes(excavator), 'The defeat resolves in both cases');
    assert.equal(progress(game, 'gap'), Number(!burrowed));
  }
});

test('Skipping Stones requires a real dash that starts and lands dry across at least one water unit', () => {
  for (const [label, sheets, start, startsWet, landsWet, expected] of [
    ['entirely dry', {}, -.3, false, false, 0],
    ['only a short splash', open(0), -.3, false, false, 0],
    ['starts wet', open(0, 1), .1, true, false, 0],
    ['lands wet', open(0, 1, 2, 3, 4), -.3, false, true, 0],
    ['dry to dry across 1.5 water units', open(0, 1), -.3, false, false, 1],
  ]) {
    const game = harness();
    shelf(game, sheets);
    game.place(shore(start));
    game.step();
    assert.equal(wet(game, game.rig), startsWet, label);
    const hull = game.rig.hp;
    game.dash('right');
    assert.ok(game.combat.dash > 0);
    assert.equal(progress(game, 'skipping'), 0, 'An unfinished dash cannot award credit');
    assert.ok(game.until(.3, () => game.combat.dash === 0));
    assert.equal(wet(game, game.rig), landsWet, label);
    assert.equal(game.rig.hp, hull, label);
    assert.equal(progress(game, 'skipping'), expected, label);
    game.hold('right');
    assert.ok(game.until(1.5, () => !wet(game, game.rig)), 'Ordinary steering can reach dry ice');
    game.hold(undefined);
    assert.equal(progress(game, 'skipping'), expected, 'A later dry exit cannot qualify or repeat a dash');
  }
});

function spendWithRig(game, plate) {
  assert.ok(plate.remaining > 0 && plate.collapseAt === null, 'The plate has not already been spent');
  game.place({ x: plate.x - .675, z: plate.z });
  game.step();
  assert.equal(game.rig.dashCD, 0, 'The stock dash is ready');
  game.dash('right');
  assert.ok(game.combat.dash > 0, 'The input started a new dash');
  assert.ok(game.until(.2, () => plate.collapseAt !== null), 'The rig spends the last passage with stock input');
}

function collapse(game, plate) {
  assert.ok(game.until(1, () => plate.brokenAt !== null), 'The production warning resolves into open water');
  assert.ok(wet(game, plate));
}

test('Borrowed Time checks the last-spending rig is on intact ice when the plate collapses', () => {
  for (const destination of ['intact ice', 'the breaking plate', 'another stretch of water']) {
    const game = harness();
    // Keep the water for the negative case beyond the positive run's dash and carry.
    shelf(game, { 0: 1, 24: 0 });
    const [plate, water] = game.sim.ice.plates;
    spendWithRig(game, plate);
    assert.equal(progress(game, 'borrowed'), 0, 'The warning is not a collapse');
    assert.ok(game.until(.4, () => game.combat.dash === 0));
    assert.ok(!wet(game, game.rig) && game.plate(game.rig) !== plate, 'The rig escaped onto intact ice');
    if (destination !== 'intact ice') game.place(destination === 'the breaking plate' ? plate : water);
    collapse(game, plate);
    assert.equal(wet(game, game.rig), destination !== 'intact ice', destination);
    const expected = Number(destination === 'intact ice');
    assert.equal(progress(game, 'borrowed'), expected, destination);
    game.wait(.3);
    assert.equal(progress(game, 'borrowed'), expected, 'The same collapse cannot award twice');
  }
});

test('Borrowed Time also credits walking off the last passage before the warning resolves', () => {
  const game = harness();
  shelf(game, { 0: 1 });
  const [plate] = game.sim.ice.plates;
  game.place(shore(-.3));
  game.hold('right');
  assert.ok(game.until(.5, () => plate.collapseAt !== null), 'Ordinary input spends the last passage');
  assert.equal(game.plate(game.rig), plate);
  assert.equal(progress(game, 'borrowed'), 0);
  assert.ok(game.until(.5, () => game.rig.x > .75), 'The rig walks off the far shore');
  game.hold(undefined);
  collapse(game, plate);
  assert.equal(progress(game, 'borrowed'), 1);
});

test('Borrowed Time counts active spends that collapse during wave clear, but not spends made during the pause', () => {
  for (const quietSpend of [false, true]) {
    const game = harness();
    shelf(game, { 0: 1 });
    const [plate] = game.sim.ice.plates;
    const ledger = game.combat.deployment;
    const startClear = () => {
      ledger.remaining = ledger.available = 0;
      game.step();
      assert.equal(ledger.clear, 1.25, 'The real wave-clear countdown begins');
    };
    game.place(shore(-.3));
    if (quietSpend) startClear();
    game.hold('right');
    assert.ok(game.until(.4, () => plate.collapseAt !== null), 'Steering spends the final passage');
    assert.equal(ledger.clear > 0, quietSpend, 'The spend occurred in the intended phase');
    assert.ok(game.until(.4, () => game.rig.x > .75), 'The rig walks onto intact ice');
    game.hold(undefined);
    if (!quietSpend) startClear();

    assert.equal(plate.brokenAt, null, 'The warning is still pending during wave clear');
    assert.equal(progress(game, 'borrowed'), 0, 'Escaping does not give credit before collapse');
    collapse(game, plate);
    assert.ok(ledger.clear > 0, 'The plate collapsed before the countdown ended');
    assert.ok(!wet(game, game.rig) && game.plate(game.rig) === null, 'The rig is on packed ice at collapse');
    assert.equal(progress(game, 'borrowed'), Number(!quietSpend),
      'Only a last passage spent during active play earns credit');
  }
});

function rest(enemy) {
  // Bosses can still move in the rest phase; pin them to the intended sheet.
  return Object.assign(enemy, { phase: 'rest', timer: Infinity, snaredUntil: Infinity, vx: 0, vz: 0 });
}

test('a boss can spend the last passage and earn Weight Limit, but not Borrowed Time', () => {
  const game = harness();
  shelf(game, { 0: 1 });
  const [plate] = game.sim.ice.plates;
  game.place(shore(6));
  const boss = game.boss(shore(-.3));
  assert.ok(game.until(.75, () => plate.collapseAt !== null), 'The pursuing boss spends the last passage');
  assert.equal(game.plate(boss), plate);
  rest(boss);
  assert.equal(progress(game, 'weight'), 0, 'The warning alone does not count');
  collapse(game, plate);
  assert.ok(boss.hp > 0 && wet(game, boss), 'A living boss is still on the plate');
  assert.equal(progress(game, 'weight'), 1);
  assert.equal(progress(game, 'borrowed'), 0, 'A dry rig did not spend the boss’s last passage');
});

test('Weight Limit counts each living boss only once, even across multiple rig-triggered collapses', () => {
  const game = harness();
  // Leave enough room that escaping one plate cannot spend the next one.
  shelf(game, { 0: 1, 24: 1, 48: 1 });
  const [first, second, third] = game.sim.ice.plates;
  const trap = (plate, boss, expected) => {
    if (game.rig.dashCD > 0) {
      game.place({ x: 0, z: 2 });
      assert.ok(game.until(3, () => game.rig.dashCD === 0), 'The stock dash recharges on packed ice');
    }
    spendWithRig(game, plate);
    Object.assign(rest(boss), { x: plate.x, z: plate.z });
    collapse(game, plate);
    assert.ok(boss.hp > 0 && wet(game, boss));
    assert.equal(progress(game, 'weight'), expected);
  };
  const boss = game.boss(shore(-8));
  trap(first, boss, 1);
  trap(second, boss, 1);
  const distinctBoss = game.boss(shore(-8));
  assert.notEqual(distinctBoss, boss);
  trap(third, distinctBoss, 2);
});

test('Weight Limit ignores a defeated boss on the breaking plate and a living arrival in exterior ocean', () => {
  const game = harness();
  shelf(game, { 0: 1 });
  const [plate] = game.sim.ice.plates;
  game.place(shore(game.sim.site.halfX - 2));
  const arrival = game.run(`() => {
    const { halfX, halfZ } = sim.site;
    combatEnterBoss(combatBossById.get('shear'), (x, z) => Math.abs(x) <= halfX && Math.abs(z) <= halfZ, 0);
    return sim.enemies.at(-1);
  }`)();
  rest(arrival);
  assert.ok(arrival.hp > 0 && wet(game, arrival) && !game.plate(arrival), 'A real arrival is still in the ocean');
  const defeated = rest(game.boss(shore(-8)));
  spendWithRig(game, plate);
  Object.assign(defeated, { x: plate.x, z: plate.z });
  assert.ok(game.until(.8, () => game.sim.time + dt >= plate.collapseAt - 1e-8));
  assert.equal(plate.brokenAt, null);
  assert.equal(game.run('combatDamage')(defeated, 1e4), true, 'Defeat the boss just before the collapse tick');
  assert.ok(game.sim.enemies.includes(defeated), 'Death removal has not run yet');
  collapse(game, plate);
  assert.equal(progress(game, 'weight'), 0);
});

function buildSpeed(game) {
  game.place(shore(-24));
  game.hold('right');
  game.wait(1);
  assert.ok(game.rig.vx > 6.9 && game.rig.vx <= 7.01, 'Stock steering builds near seven units per second');
}

test('Drift Budget counts a dry defeat after more than 1.5 seconds of fast, released steering', () => {
  const game = harness();
  shelf(game);
  buildSpeed(game);
  defeat(game);
  assert.equal(progress(game, 'drift'), 0, 'Held steering disqualifies the defeat');

  game.hold(undefined);
  const releasedAt = game.sim.time;
  assert.ok(game.until(1.7, () => {
    assert.ok(game.rig.vx > 3, 'Unforced coast remains above three units per second');
    assert.equal(game.combat.dash, 0);
    return game.sim.time - releasedAt > 1.55;
  }), 'The fast coast lasts longer than 1.5 seconds');
  defeat(game);
  assert.equal(progress(game, 'drift'), 1);

  assert.ok(game.until(6, () => speed(game.rig) < 2.95));
  assert.ok(speed(game.rig) > .05, 'The rig is still moving, but too slowly');
  defeat(game);
  assert.equal(progress(game, 'drift'), 1, 'Slow residual drift does not count');
});

test('Drift Budget ignores dash motion and fast released motion on water', () => {
  const game = harness();
  shelf(game, open(0, 1));
  game.place(shore(-8));
  game.dash('right');
  assert.ok(game.combat.dash > 0 && speed(game.rig) > 3 && !wet(game, game.rig));
  defeat(game);
  assert.equal(progress(game, 'drift'), 0, 'Dashing with steering released is not coasting');

  game.reset();
  shelf(game, open(0, 1));
  // Seed entry momentum just inside the shore; make the next tick actual
  // released-input water movement, rather than testing a synthetic kill state.
  game.place(shore(.1));
  game.rig.vx = 7;
  game.step();
  assert.ok(wet(game, game.rig) && speed(game.rig) > 3 && game.combat.dash === 0);
  defeat(game);
  assert.equal(progress(game, 'drift'), 0, 'A fast coast must be on dry ice');
});

test('the longer natural coast still settles, and opposite input brakes quickly', () => {
  const game = harness();
  shelf(game);
  buildSpeed(game);
  game.hold(undefined);
  game.wait(.25);
  const released = speed(game.rig);
  assert.ok(game.until(14, () => speed(game.rig) < .05), 'Released momentum naturally approaches zero');
  assert.ok(Math.abs(game.rig.x) < game.sim.site.halfX - 1, 'The boundary did not stop the slide');
  const settled = game.rig.x;
  game.wait(.25);
  assert.equal(game.rig.x, settled, 'The settled rig does not creep');

  buildSpeed(game);
  game.hold('left');
  game.wait(.25);
  assert.ok(game.rig.vx < 0, 'Countersteering reverses briskly instead of following the long coast');
  assert.ok(speed(game.rig) > 1 && released > 3, 'This is purposeful reverse motion, not stiction');
});
