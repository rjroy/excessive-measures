const assert = require('node:assert/strict');
const test = require('node:test');
const { dt, harness } = require('./ice-shelf-harness.cjs');

const progress = (game, id) => game.run('trialProgress')(id);
const point = (x, z) => ({ x, z });
const position = ({ x, z }) => point(x, z);
const ray = (game, from, to) => game.run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)')(from, to);
const trainOnRay = (game, from, to) =>
  game.run('(a, b) => freightHit(a.x, a.z, b.x, b.z) <= 1')(from, to);
const noseAt = (game, line, x = 0, pass = 0) =>
  line.first + pass * line.period + (game.sim.site.halfX + line.dir * x) / line.speed;

function freightGame() {
  const game = harness('freight');
  const { freight } = game.sim;
  assert.ok(freight?.lines?.length >= 2, 'The Freight timetable supplies two tracks');
  return { ...game, freight };
}

function restingEnemy(game, at, kind = 'normal') {
  return Object.assign(game.enemy(kind, at), { phase: 'rest', timer: Infinity });
}

function bossAt(game, id, at) {
  return game.run(`(id, at) => {
    if (!combatEnterBoss(combatBossById.get(id), () => false, 0)) throw new Error('Boss entry failed');
    return Object.assign(sim.enemies.at(-1), at, { bossReady: Infinity, snaredUntil: Infinity });
  }`)(id, at);
}

function tell(game, boss) {
  game.run('combatBossTell')(boss);
  boss.bossReady = Infinity; // Resolve only the authored attack for this case.
  return game.sim.strikes.filter(strike => strike.owner === boss);
}

function defeat(game, victim) {
  assert.equal(game.run('combatDamage')(victim, 1e4), true, 'The production damage path defeats the target');
  game.run('combatDeaths')();
  assert.ok(!game.sim.enemies.includes(victim));
}

test('Bulk Freight counts five train kills on a single track and pass, once per pass', () => {
  const game = freightGame();
  const [north, south] = game.freight.lines;
  game.place(point(0, 0));

  function batch(line, count, expected, pass) {
    if (pass !== undefined) game.freight.time = noseAt(game, line, 0, pass) - .08;
    const enemies = Array.from({ length: count }, () => restingEnemy(game, point(0, line.z)));
    assert.ok(game.until(.15, () => enemies.every(enemy => !game.sim.enemies.includes(enemy))),
      'The train must actually kill and remove every enemy in the batch');
    assert.ok(enemies.every(enemy => enemy.hp === 0));
    assert.equal(progress(game, 'bulk'), expected);
  }

  batch(north, 4, 0, 0);
  const mite = restingEnemy(game, point(0, north.z), 'mite');
  game.step();
  assert.equal(mite.hp, 0, 'The same train pass kills the mite');
  assert.ok(!game.sim.enemies.includes(mite));
  assert.equal(progress(game, 'bulk'), 0, 'The mite is not the fifth eligible kill');
  defeat(game, restingEnemy(game, point(0, 4)));
  assert.equal(progress(game, 'bulk'), 0, 'An off-track weapon kill is not the fifth kill');
  batch(north, 1, 1);
  batch(north, 5, 1);
  batch(south, 4, 1, 0);
  batch(north, 1, 1, 1);
  batch(north, 4, 2);
  batch(south, 1, 2, 1);
  batch(south, 4, 3);
});

test('Cutting It Fine checks the time at the far bank and ignores retreats and wave-clear movement', () => {
  for (const [label, lead, expected] of [
    ['completed with less than a second left', 1.35, 1],
    ['completed too early', 2.2, 0],
    ['entered and retreated to the starting bank', 1.35, 0],
    ['completed during the wave-clear countdown', 1.35, 0],
  ]) {
    const game = freightGame();
    const [line] = game.freight.lines;
    const nearEdge = line.z - line.halfWidth, farEdge = line.z + line.halfWidth;
    const front = noseAt(game, line);
    game.place(point(0, nearEdge - .9));
    if (label.includes('countdown')) {
      game.combat.deployment.remaining = game.combat.deployment.available = 0;
      game.step();
      assert.ok(game.combat.deployment.clear > 0, 'The real wave-clear countdown started');
    }
    game.freight.time = front - lead;
    const hull = game.rig.hp;
    game.hold('down');
    assert.ok(game.until(.4, () => game.rig.z > nearEdge), 'Steering enters the rail from the first bank');
    assert.ok(front - game.freight.time > 1, 'Even the qualifying crossing entered with time to spare');
    assert.equal(progress(game, 'fine'), 0, 'Entering the rail is not a completed crossing');
    if (label.includes('retreated')) {
      assert.ok(game.until(.5, () => game.rig.z >= line.z), 'The rig reaches the middle of the track');
      game.hold('up');
      assert.ok(game.until(.6, () => game.rig.z < nearEdge - .4), 'The rig exits on the same bank');
    } else {
      assert.ok(game.until(.75, () => game.rig.z > farEdge + .4), 'The rig reaches the opposite bank');
      const left = front - game.freight.time;
      assert.ok(left > 0 && (left < 1) === (lead < 2), `${label}: ${left} seconds left`);
    }
    game.hold(undefined);
    assert.equal(game.rig.hp, hull);
    assert.equal(progress(game, 'fine'), expected, label);
    game.wait(.1);
    assert.equal(progress(game, 'fine'), expected, 'Standing on the bank does not repeat the crossing');
  }
});

test('Cutting It Fine counts a forced exit after steering onto the track only if active and alive', () => {
  for (const mode of ['active', 'countdown', 'fatal']) {
    const game = freightGame();
    const [north, south] = game.freight.lines;
    // At this east-end crossing, the train on the south track arrives first.
    const x = 55, front = noseAt(game, north, x);
    const farEdge = north.z + north.halfWidth;
    game.place(point(x, north.z - north.halfWidth - .9));
    if (mode === 'countdown') {
      game.combat.deployment.remaining = game.combat.deployment.available = 0;
      game.step();
      assert.ok(game.combat.deployment.clear > 0);
    }

    game.freight.time = front - 1.2;
    const hull = game.rig.hp;
    game.hold('down');
    assert.ok(game.until(.6, () => game.rig.z >= north.z), 'Steering reaches the middle of the track');
    game.hold(undefined);
    assert.ok(game.rig.z < farEdge && progress(game, 'fine') === 0, 'The crossing has not finished');
    assert.ok(front - game.freight.time > 0 && front - game.freight.time < 1);
    assert.equal(game.combat.deployment.clear > 0, mode === 'countdown');

    // The force uses the same movement path as an Undertow push. In the
    // fatal case the rig crosses north but is stopped by the train on south.
    const destination = point(x, mode === 'fatal' ? south.z + south.halfWidth + 1 : farEdge + .75);
    assert.equal(trainOnRay(game, game.rig, destination), mode === 'fatal');
    game.run('combatPull')(game.rig, destination.x, destination.z, 30);
    assert.ok(game.rig.z > farEdge, 'Forced movement clears the first track');
    assert.equal(game.rig.hp, mode === 'fatal' ? 0 : hull);
    game.step();
    if (mode === 'fatal') assert.ok(game.combat.done, 'The train death finishes the run');
    assert.equal(progress(game, 'fine'), Number(mode === 'active'), mode);
  }
});

test('Back in Business credits only the target reopened by the tail, within two seconds', () => {
  for (const mode of ['fresh', 'expired', 'permanent cover', 'mite', 'boss barricade']) {
    const game = freightGame();
    const [line] = game.freight.lines;
    const origin = point(0, -4), targetPosition = point(0, -12);
    game.place(origin);
    let target;
    if (mode === 'boss barricade') {
      const architect = bossAt(game, 'architect', point(8, -13));
      target = game.run('combatBossAux')(architect, 'barricade', targetPosition);
      assert.ok(target?.blockRadius > 0, 'The Architect creates a real barricade');
    } else {
      target = restingEnemy(game, targetPosition, mode === 'mite' ? 'mite' : 'normal');
    }
    if (mode === 'permanent cover') game.freight.walls.push([-.6, -6, .6, -5.3]);
    game.freight.time = noseAt(game, line) - .1;
    game.step();
    assert.equal(ray(game, game.rig, target), mode !== 'permanent cover');
    assert.ok(game.until(.3, () => trainOnRay(game, game.rig, target)), 'The nose occludes the target');
    assert.equal(ray(game, game.rig, target), false);
    assert.ok(game.until(line.length / line.speed + .2, () => !trainOnRay(game, game.rig, target)),
      'The actual tail leaves the same ray');
    assert.deepEqual(position(game.rig), origin);
    assert.deepEqual(position(target), targetPosition);
    assert.equal(ray(game, game.rig, target), mode !== 'permanent cover');
    assert.equal(progress(game, 'business'), 0, 'Reopening without a kill does not count');

    const unrelated = restingEnemy(game, point(6, -4));
    game.step();
    assert.equal(ray(game, game.rig, unrelated), true);
    defeat(game, unrelated);
    assert.equal(progress(game, 'business'), 0, 'A different enemy cannot use the reopened target’s window');
    if (mode === 'expired') game.wait(2.05);
    defeat(game, target);
    assert.equal(progress(game, 'business'), Number(mode === 'fresh'), mode);
  }
});

test('Back in Business does not count steering around a train without its tail passing', () => {
  const game = freightGame();
  const [line] = game.freight.lines;
  const origin = point(0, -4), target = restingEnemy(game, point(0, -12));
  // Slow the train so a stock dash can get around its nose on the same bank.
  line.speed = 1;
  line.period = 300;
  game.freight.time = noseAt(game, line, 1);
  game.place(origin);
  game.step();
  assert.ok(trainOnRay(game, game.rig, target));
  game.dash('right');
  assert.ok(game.until(.24, () => ray(game, game.rig, target)), 'Rig movement opens the new ray');
  assert.ok(trainOnRay(game, origin, target), 'The original ray is still blocked by the same train');
  defeat(game, target);
  assert.equal(progress(game, 'business'), 0);
});

test('End of the Line distinguishes a live, uncommitted boss killed by a train from a weapon defeat', () => {
  const game = freightGame();
  const [line] = game.freight.lines;
  game.place(point(0, -4));
  defeat(game, bossAt(game, 'shear', point(0, -13)));
  assert.equal(progress(game, 'terminal'), 0);

  const victim = bossAt(game, 'shear', point(0, line.z));
  victim.damageAllowance = 0;
  victim.damageTime = game.sim.time + 2;
  game.freight.time = noseAt(game, line) - .08;
  game.step();
  assert.equal(victim.hp, victim.maxHP, 'The boss starts at full health, ahead of the train');
  assert.ok(!game.sim.strikes.some(strike => strike.owner === victim), 'The boss has no committed attack');
  assert.ok(game.until(.15, () => !game.sim.enemies.includes(victim)), 'The train defeats the boss');
  assert.equal(victim.hp, 0);
  assert.equal(game.combat.bossDefeats, 2);
  game.wait(.1);
  assert.equal(progress(game, 'terminal'), 1);
});

function resolve(game, strike) {
  const duration = strike.at - game.sim.time + (strike.travel ?? 0) + .25;
  assert.ok(game.until(duration, () => !game.sim.strikes.includes(strike)),
    `${strike.kind} resolves through normal combat ticks`);
}

test('Railway Insurance credits legacy Shear cuts only when the train prevents a hit', () => {
  for (const [mode, blocked, damage, credit] of [
    ['clear hit', false, 1, 0],
    ['intercepted hit', true, 0, 1],
    ['miss', true, 0, 0],
    ['immune', true, 0, 0],
    ['cover and train', true, 0, 0],
  ]) {
    const game = freightGame();
    const [line] = game.freight.lines;
    const aim = point(0, -5), target = point(mode === 'miss' ? 2.7 : .95, -11);
    // This wall blocks the ray to the rig, not the cut's authored centerline.
    if (mode === 'cover and train') game.freight.walls.push([.32, -8.35, .7, -7.65]);
    game.place(aim);
    const boss = bossAt(game, 'shear', point(0, -1));
    const [cut] = tell(game, boss);
    assert.ok(cut?.kind === 'shear' && !cut.shape);
    game.place(target);
    if (mode === 'immune') game.rig.inv = Infinity;
    assert.equal(ray(game, cut, target), mode !== 'cover and train');
    const hull = game.rig.hp;
    if (blocked) game.freight.time = noseAt(game, line) + .5 - (cut.at - game.sim.time);
    resolve(game, cut);
    assert.equal(trainOnRay(game, cut, target), blocked);
    assert.equal(game.rig.hp, hull - damage, mode);
    assert.equal(progress(game, 'insurance'), credit, mode);
  }
});

test('Railway Insurance counts an intercepted traveling Flywheel ring only once', () => {
  for (const blocked of [false, true]) {
    const game = freightGame();
    const [line] = game.freight.lines;
    game.place(point(0, -10.6));
    const boss = bossAt(game, 'flywheel', point(-5, -10.6));
    const [ring] = tell(game, boss);
    assert.ok(ring?.kind === 'flywheel' && !ring.shape && ring.travel > .5);
    const hull = game.rig.hp;
    if (blocked) game.freight.time = noseAt(game, line) + .5 - (ring.at - game.sim.time);
    resolve(game, ring);
    assert.equal(trainOnRay(game, ring, game.rig), blocked);
    assert.equal(game.rig.hp, hull - Number(!blocked));
    assert.equal(progress(game, 'insurance'), Number(blocked));
  }
});

test('Railway Insurance does not cover an otherwise damaging elite death burst', () => {
  for (const blocked of [false, true]) {
    const game = freightGame();
    const [line] = game.freight.lines;
    game.place(point(0, -10.6));
    const elite = restingEnemy(game, point(0, line.z));
    elite.mutations = ['explosive'];
    defeat(game, elite);
    const burst = game.sim.strikes.find(strike => strike.kind === 'elite-burst');
    assert.ok(burst?.hostile && !burst.owner?.bossId);
    const hull = game.rig.hp;
    if (blocked) game.freight.time = noseAt(game, line) + .5 - (burst.at - game.sim.time);
    resolve(game, burst);
    assert.equal(trainOnRay(game, burst, game.rig), blocked);
    assert.equal(game.rig.hp, hull - Number(!blocked));
    assert.equal(progress(game, 'insurance'), 0);
  }
});

test('Railway Insurance uses the Cathedral beam’s live span, damage geometry and immunity', () => {
  for (const [mode, blocked, damage, credit] of [
    ['clear hit', false, 1, 0],
    ['clipped hit', true, 0, 1],
    ['miss', true, 0, 0],
    ['immune', true, 0, 0],
    ['cover alone', false, 0, 0],
    ['cover and train', true, 0, 0],
  ]) {
    const game = freightGame();
    const [line] = game.freight.lines;
    const source = point(-6, -5.8), aim = point(2, -6.6);
    const target = mode === 'miss' ? point(2, -3.5) : point(2, -5.8);
    const cover = mode.startsWith('cover');
    if (cover) game.freight.walls.push([-1.3, -5.95, -.8, -5.65]);
    const boss = bossAt(game, 'cathedral', source);
    boss.bossCycle = 1; // Select the beam without the opening turret deployment.
    const hull = game.rig.hp;

    for (let pass = 0; pass < (credit ? 2 : 1); pass++) {
      game.place(aim);
      const [beam] = tell(game, boss);
      assert.ok(beam?.kind === 'nave-beam' && beam.shape === 'strip');
      const end = point(beam.x + Math.cos(beam.angle) * beam.length,
        beam.z + Math.sin(beam.angle) * beam.length);
      assert.equal(ray(game, source, end), true, 'The complete beam starts unobstructed');
      game.place(target);
      if (mode === 'immune') game.rig.inv = Infinity;
      if (blocked) game.freight.time = noseAt(game, line, 0, pass) - (beam.at - game.sim.time);

      assert.equal(progress(game, 'insurance'), pass, 'A windup is not an interception');
      resolve(game, beam);
      assert.equal(trainOnRay(game, source, end), blocked, 'The train clips the beam centerline');
      assert.equal(ray(game, source, target), !cover, 'The direct ray is only blocked by permanent cover');
      assert.equal(game.rig.hp, hull - damage, mode);
      assert.equal(progress(game, 'insurance'), pass + credit, mode);
      if (credit && pass === 0) {
        assert.ok(game.until(4, () => ray(game, source, end)), 'The first train clears before the next tell');
      }
    }
  }
});
