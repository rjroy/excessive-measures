const assert = require('node:assert/strict');
const test = require('node:test');
const { dt, harness } = require('./ice-shelf-harness.cjs');

function freightGame() {
  const game = harness('freight');
  const site = game.run('combatSites.freight');
  assert.ok(site, 'Freight must be registered in combatSites');
  assert.equal(game.sim.site, site, 'resetCombat selected Freight rather than the Range');
  const { freight } = game.sim;
  assert.ok(freight?.lines?.length > 0, 'Freight reset installs timed rail lines');
  assert.ok(freight.walls?.length > 0, 'Freight reset installs permanent cover');
  return {
    ...game, freight,
    hasShot: game.run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)'),
  };
}

function approachTime(game, line, x) {
  return line.first + (game.sim.site.halfX + line.dir * x) / line.speed;
}

function acrossTrack(game, predicate = () => true) {
  const { halfX, halfZ } = game.sim.site;
  for (const line of game.freight.lines) {
    for (const side of [-1, 1]) {
      const nearZ = line.z + side * (line.halfWidth + 1.4);
      const farZ = line.z - side * (line.halfWidth + 5);
      if ([nearZ, farZ].some(z => Math.abs(z) > halfZ - 1)) continue;
      if (game.freight.lines.some(other => other !== line &&
          other.z + other.halfWidth + 1 >= Math.min(nearZ, farZ) &&
          other.z - other.halfWidth - 1 <= Math.max(nearZ, farZ))) continue;
      // Find an open crossing with room for body clearance and a dash along the rails.
      for (let x = -halfX + 6; x <= halfX - 6; x += 1) {
        const near = { x, z: nearZ }, far = { x, z: farZ }, rail = { x, z: line.z };
        if (!game.hasShot({ x: x - 2, z: line.z }, { x: x + 2, z: line.z })) continue;
        if ([-1.4, 0, 1.4].some(dx =>
          !game.hasShot({ ...near, x: x + dx }, { ...far, x: x + dx }))) continue;
        const front = approachTime(game, line, x);
        const tail = front + line.length / line.speed;
        const crossing = { line, side, near, far, rail, front, tail };
        if (predicate(crossing)) return crossing;
      }
    }
  }
  assert.fail('Expected an unobstructed rail crossing between two safe banks');
}

function restingEnemy(game, point) {
  return Object.assign(game.enemy('normal', point), { phase: 'rest', timer: Infinity });
}

test('the fifth field is registered and creates a fresh timetable on reset', () => {
  const game = freightGame();
  assert.equal(game.freight.time, 0);
  for (const line of game.freight.lines) {
    assert.ok(line.dir === 1 || line.dir === -1);
    for (const key of ['period', 'speed', 'length', 'halfWidth', 'warning']) {
      assert.ok(Number.isFinite(line[key]) && line[key] > 0, `A rail line needs a positive ${key}`);
    }
    assert.ok(Number.isFinite(line.first) && line.first >= 0);
    assert.ok(Number.isFinite(line.z));
  }
  game.step();
  assert.ok(Math.abs(game.freight.time - dt) < 1e-8, 'The rail clock advances with the 120 Hz sim');
  game.reset();
  assert.equal(game.sim.freight.time, 0, 'A new deployment restarts train timing');
});

test('a warned track is safe until the moving body reaches an ordinary enemy', () => {
  const game = freightGame();
  const { line, near, rail, front } = acrossTrack(game, c => c.line.first > 2 * dt);
  const enemy = restingEnemy(game, rail);
  const enemyHP = enemy.hp, hull = game.rig.hp;
  game.place(rail);
  game.rig.inv = Infinity;
  game.freight.time = line.first - Math.min(line.warning / 2, .1);
  game.step();
  assert.equal(game.rig.hp, hull, 'Warning alone does not hurt the rig on the warned rail');
  assert.equal(enemy.hp, enemyHP, 'Warning alone does not hurt an enemy on the warned rail');

  game.place(near);
  game.freight.time = front - .12;
  assert.ok(game.until(.12 + line.length / (2 * line.speed), () => enemy.hp <= 0),
    'The train kills the ordinary enemy once its moving footprint reaches the rail point');
  assert.ok(!game.sim.enemies.includes(enemy), 'Train kills go through normal enemy removal');
  assert.equal(game.rig.hp, hull, 'The bank next to the occupied rail stays safe');
});

test('dashing into the moving footprint is fatal despite active invulnerability', () => {
  const game = freightGame();
  const { line, rail, front } = acrossTrack(game);
  const hull = game.rig.hp;
  game.place(rail);
  game.rig.inv = Infinity;
  game.freight.time = front - Math.max(5 * dt, 1 / line.speed);
  game.dash(line.dir === 1 ? 'left' : 'right');
  assert.ok(game.combat.dash > 0 && game.rig.inv > 0, 'A real dash provides active immunity');
  assert.equal(game.rig.hp, hull, 'The first dash tick is still ahead of the train');
  assert.ok(game.until(.15, () => game.combat.done), 'The rig dies before the dash would finish');
  assert.ok(game.rig.hp <= 0, 'The train does not merely remove a hull point');
});

test('direct line of sight closes under a train and reopens behind its tail', () => {
  const game = freightGame();
  const { line, near, far, front, tail } = acrossTrack(game);
  game.place(near);
  game.freight.time = front - 6 * dt;
  game.step();
  assert.equal(game.hasShot(near, far), true, 'An approaching train does not seal the entire rail');
  game.freight.time = (front + tail) / 2 - dt;
  game.step();
  assert.equal(game.hasShot(near, far), false, 'The occupied crossing interrupts a direct shot');
  game.freight.time = tail + 6 * dt;
  game.step();
  assert.equal(game.hasShot(near, far), true, 'The same ray is clear once the tail passes');
  game.freight.time = (front + tail) / 2 + line.period - dt;
  game.step();
  assert.equal(game.hasShot(near, far), false, 'The next scheduled train closes the same ray again');
});

test('permanent cover blocks direct shots even when no train is on the ray', () => {
  const game = freightGame();
  const { halfX, halfZ } = game.sim.site;
  function coveredRay() {
    // Search the field before its first arrival without depending on wall names or order.
    for (let z = -halfZ + 1; z < halfZ - 1; z++) {
      if (game.freight.lines.some(line => Math.abs(line.z - z) <= line.halfWidth + 1)) continue;
      for (const [left, top, right, bottom] of game.freight.walls) {
        if (z <= top || z >= bottom || left - 1 <= -halfX || right + 1 >= halfX) continue;
        const from = { x: left - 1, z }, to = { x: right + 1, z };
        if (game.hasShot(from, from) && game.hasShot(to, to) && !game.hasShot(from, to)) {
          return { from, to };
        }
      }
    }
    assert.fail('Expected an off-track shot between open points blocked by permanent cover');
  }
  const { from, to } = coveredRay();
  const line = game.freight.lines[0];
  game.freight.time = line.first + line.period;
  game.step();
  assert.equal(game.hasShot(from, to), false, 'Permanent cover outlasts the train cycle');
});

test('a slow boss waits at an unsafe crossing but advances through the same opening after the tail', () => {
  const game = freightGame();
  const { line, side, near, far, front, tail } = acrossTrack(game, c =>
    c.line.warning > .3 && c.line.period - (c.tail - c.front) > 2);
  game.place(far);
  const boss = game.boss(near);
  const hp = boss.hp;
  boss.chill = 4;
  game.freight.time = front - .26;
  game.wait(.25);
  assert.ok(side * (boss.z - line.z) >= line.halfWidth,
    'The boss stays on its starting bank when it cannot beat the train');
  assert.ok(Math.abs(boss.z - near.z) < .4, 'The boss waits instead of making its usual advance');
  assert.equal(boss.hp, hp);

  game.freight.time = tail + .25;
  assert.ok(game.until(1.5, () => side * (boss.z - line.z) < line.halfWidth - .15),
    'The same boss uses the opening once it has enough time to cross');
  assert.equal(boss.hp, hp);
});

test('the same approaching train leaves time for a normal boss but not a chilled boss', () => {
  const normalGame = freightGame();
  const { line, side, near, far, front } = acrossTrack(normalGame);
  function measure(game, chill) {
    game.place(far);
    const boss = game.boss(near);
    boss.chill = chill;
    game.step();
    const speed = -side * boss.vz;
    assert.ok(speed > 0, 'The boss advances toward the rail with no imminent train');
    Object.assign(boss, near, { vx: 0, vz: 0 });
    return { game, boss, speed };
  }

  const normal = measure(normalGame, 0);
  const chilled = measure(freightGame(), Infinity);
  const distance = Math.abs(near.z - line.z) + line.halfWidth;
  const quick = distance / normal.speed, slow = distance / chilled.speed;
  assert.ok(quick < slow);
  // Give the normal boss room to spare, but put the nose just ahead of a chilled crossing.
  const lead = quick + .85 * (slow - quick);
  for (const { game } of [normal, chilled]) game.freight.time = front - lead;
  normal.game.step();
  chilled.game.step();
  assert.ok(side * (near.z - normal.boss.z) > 0, 'The normal boss commits to the crossing');
  assert.equal(chilled.boss.z, near.z, 'The chilled boss waits at the identical approach');

  normal.game.wait(lead);
  chilled.game.wait(lead);
  assert.ok(side * (normal.boss.z - line.z) < -line.halfWidth && normal.boss.hp > 0,
    'The normal boss clears the rail before the nose arrives');
  assert.ok(side * (chilled.boss.z - line.z) > line.halfWidth && chilled.boss.hp > 0,
    'The chilled boss stays safe on the starting bank');
});

test('an exposed boss retreats toward the nearer bank instead of chasing across the track', () => {
  const game = freightGame();
  const { line, side, rail, far, front } = acrossTrack(game, c => c.line.halfWidth > .4);
  game.place(far);
  const start = { x: rail.x, z: line.z + side * line.halfWidth * .8 };
  const boss = game.boss(start);
  const hp = boss.hp;
  game.freight.time = front - .55;
  assert.ok(game.until(.5, () => side * (boss.z - line.z) > line.halfWidth + .05),
    'The boss leaves the rail by the closer bank, away from the rig');
  game.wait(.2);
  assert.equal(boss.hp, hp, 'The boss survives the arrival after leaving the footprint');
});

test('a committed boss tell holds its ground and the train kills through an empty damage budget', () => {
  const game = freightGame();
  const { line, rail, far, front } = acrossTrack(game);
  game.place(far);
  const boss = game.boss(rail);
  const hp = boss.hp;
  game.freight.time = front - Math.max(.25, 1 / line.speed + 4 * dt);
  game.run('combatBossTell(sim.enemies[0])');
  const warning = game.sim.strikes.find(strike => strike.owner === boss);
  assert.ok(warning, 'Shear has committed a real authored tell');
  game.step();
  assert.ok(game.sim.strikes.includes(warning), 'Rail danger does not cancel a committed tell');
  assert.deepEqual({ x: boss.x, z: boss.z }, rail, 'A committed attack takes priority over escaping');
  assert.equal(boss.hp, hp, 'The boss is unharmed just ahead of the train');

  boss.damageAllowance = 0;
  boss.damageTime = game.sim.time + 2;
  const impactWindow = front - game.freight.time + line.length / (2 * line.speed);
  assert.ok(game.until(impactWindow, () => {
    if (boss.hp !== hp) return true;
    assert.ok(game.sim.strikes.includes(warning), 'The warning remains committed until impact');
    return false;
  }), 'The moving train reaches the boss while its tell is still active');
  assert.ok(boss.hp <= 0, 'The first train hit kills instead of consuming the weapon damage allowance');
  assert.ok(!game.sim.enemies.includes(boss), 'The boss defeat resolves on the impact tick');
  assert.equal(game.combat.bossDefeats, 1);
});

test('ordinary enemies pursue in the gap and artillery lobs a shell over a passing train', () => {
  const game = freightGame();
  const { side, near, far, front, tail } = acrossTrack(game);
  game.place(far);
  game.combat.artilleryReady = 0;
  const artillery = game.enemy('artillery', near);
  game.freight.time = (front + tail) / 2 - dt;
  game.step();
  assert.equal(game.hasShot(near, far), false, 'The shell is fired across obstructed direct LOS');
  assert.ok(game.sim.strikes.some(strike => strike.kind === 'artillery'), 'Lofted artillery can still fire');
  assert.deepEqual({ x: artillery.x, z: artillery.z }, near, 'Artillery holds its bank');

  const pursuer = game.enemy('normal', { x: near.x + 1.4, z: near.z });
  game.freight.time = tail + .3;
  assert.ok(game.until(1, () => side * (near.z - pursuer.z) > .65),
    'Ordinary pursuit advances toward the crossing once the train passes');
});

test('a train killing the last enemy lets the finite wave clear and the offer pause its rail clock', () => {
  const game = freightGame();
  const { line, near, rail, front } = acrossTrack(game);
  const enemy = restingEnemy(game, rail);
  game.place(near);
  game.combat.deployment.remaining = game.combat.deployment.available = 0;
  game.freight.time = front - .2;
  assert.ok(game.until(.2 + line.length / (2 * line.speed), () => game.combat.deployment.clear > 0),
    'The train defeat earns a normal wave-clear countdown');
  assert.ok(enemy.hp <= 0 && !game.sim.enemies.includes(enemy));
  const offer = () => game.run('fieldOffer');
  assert.ok(game.until(3, offer), 'The countdown finishes without waiting for freight traffic');
  const stoppedAt = game.freight.time;
  game.hold('right');
  game.wait(.5);
  assert.ok(offer());
  assert.equal(game.freight.time, stoppedAt, 'The offer pause freezes the rail clock');
  assert.deepEqual({ x: game.rig.x, z: game.rig.z }, near);
});

test('a boss pursues a stationary rig along the same bank without waiting for a train', () => {
  const game = freightGame();
  const start = { x: 0, z: -10.5 };
  const target = { x: 20, z: -10.1 };
  const [line] = game.freight.lines;
  game.place(target);
  const boss = game.boss(start);
  assert.equal(game.hasShot(start, target), true, 'The approach is open along the starting bank');

  game.wait(.75);
  assert.ok(boss.x > start.x + 3, 'A shallow turn toward the rig is not a forecast rail crossing');
  assert.ok(boss.z < line.z - line.halfWidth, 'The boss is still on the same bank');
  assert.deepEqual({ x: game.rig.x, z: game.rig.z }, target);
});

test('an artillery unit crosses an open track after the deployment budget is spent', () => {
  const game = freightGame();
  const [line] = game.freight.lines;
  const start = { x: 0, z: -12 };
  const target = { x: 0, z: 4 };
  game.place(target);
  game.combat.deployment.remaining = game.combat.deployment.available = 0;
  const artillery = game.enemy('artillery', start);
  const front = approachTime(game, line, start.x);
  game.freight.time = front + line.length / line.speed + .25;
  assert.equal(game.hasShot(start, target), true, 'The previous tail has cleared the crossing');

  const farBank = line.z + line.halfWidth + .3;
  assert.ok(game.until(5, () => artillery.z > farBank),
    'The pursuing battery crosses in the safe gap instead of reversing at the rail');
  assert.ok(artillery.hp > 0 && game.sim.enemies.includes(artillery));
  assert.ok(game.freight.time < front + line.period, 'The crossing finishes before the next train');
});

test('the train nose kills an enemy beyond the nominal field edge', () => {
  const game = freightGame();
  const enemy = restingEnemy(game, { x: 61, z: -8 });
  assert.ok(enemy.x > game.sim.site.halfX);
  game.freight.time = 12.2 - dt;

  game.step();
  assert.equal(enemy.hp, 0, 'At 12.2 seconds the first train reaches x=64, past the edge at x=60');
  assert.ok(!game.sim.enemies.includes(enemy));
});

test('the train nose blocks a direct shot beyond the nominal field edge', () => {
  const game = freightGame();
  const from = { x: 60, z: -4 }, to = { x: 62, z: -12 };
  assert.equal(game.hasShot(from, to), true, 'The off-edge ray starts unobstructed');
  game.freight.time = 12.2 - dt;
  game.step();
  assert.equal(game.hasShot(from, to), false, 'The ray crosses the train at x=61, past the field edge');
});

test('the eighteenth Quartermaster credit cannot revive a rig killed by the same train', () => {
  const game = freightGame();
  const { near, rail, front, tail } = acrossTrack(game);
  game.run(`
    activeProtocol = 'quartermaster';
    const freightFinishes = [];
    finish = won => freightFinishes.push({ won, hull: sim.p.hp });
  `);
  game.place(near);
  game.rig.hp--;
  game.freight.time = (front + tail) / 2 - dt;
  for (let i = 0; i < 17; i++) restingEnemy(game, rail);
  game.step();
  assert.equal(game.run('score'), 17);
  assert.equal(game.run('protocolField.resupplyDefeats'), 17, 'Resupply is one credited defeat away');

  const last = restingEnemy(game, rail);
  const defeatedBefore = game.combat.deployment.defeated;
  game.place(rail);
  game.step();
  assert.ok(game.combat.done);
  assert.equal(game.run('freightFinishes.length'), 1);
  assert.equal(game.run('freightFinishes[0].won'), false);
  assert.equal(last.hp, 0);
  assert.ok(!game.sim.enemies.includes(last));
  assert.equal(game.run('score'), 18, 'The simultaneous defeat still earns its reward');
  assert.equal(game.combat.deployment.defeated, defeatedBefore + last.threat);
  assert.equal(game.run('freightFinishes[0].hull'), 0, 'Loss reports zero hull after awarding credit');
  game.step();
  assert.equal(game.rig.hp, 0, 'The finished rig stays dead');
});

test('artillery that reaches entrenchment range on the rail continues to a safe firing position', () => {
  const game = freightGame();
  const [line] = game.freight.lines;
  const start = { x: 0, z: -12 }, target = { x: 0, z: -1 };
  game.place(target);
  game.combat.deployment.remaining = game.combat.deployment.available = 0;
  const artillery = game.enemy('artillery', start);
  const front = approachTime(game, line, start.x);
  game.freight.time = front + line.length / line.speed + .25;

  assert.ok(game.until(5, () => artillery.z > line.z + line.halfWidth),
    'The battery crosses to the rig’s bank instead of oscillating at its on-track range threshold');
  assert.ok(Math.hypot(artillery.x - target.x, artillery.z - target.z) < 7.5);
  game.combat.artilleryReady = game.sim.time;
  game.step();
  assert.ok(game.sim.strikes.some(strike => strike.kind === 'artillery'), 'The battery can fire from the bank');
  game.freight.time = approachTime(game, line, artillery.x) + line.period + line.length / (2 * line.speed);
  game.step();
  assert.ok(artillery.hp > 0 && game.sim.enemies.includes(artillery), 'The next train passes without killing it');
});

test('a Cathedral beam cannot hit past the length clipped by an arriving train', () => {
  const source = { x: -6, z: -5.8 }, aim = { x: 2, z: -6.6 };
  const dodge = { x: 2, z: -5.8 };
  for (const blocked of [false, true]) {
    const game = freightGame();
    game.place(aim);
    const boss = game.run(`source => {
      combatEnterBoss(combatBossById.get('cathedral'), () => false, 0);
      return Object.assign(sim.enemies.at(-1), source, { bossCycle: 1, bossReady: Infinity });
    }`)(source);
    game.run('combatBossTell')(boss);
    const beam = game.sim.strikes.find(strike => strike.owner === boss && strike.kind === 'nave-beam');
    assert.ok(beam?.shape === 'strip', 'The Cathedral commits its real nave beam');
    const { x, z, angle, length } = beam;
    const end = { x: x + Math.cos(angle) * length, z: z + Math.sin(angle) * length };
    assert.equal(game.hasShot(source, end), true, 'The beam is unobstructed when committed');
    game.place(dodge);
    const hull = game.rig.hp;
    if (blocked) {
      const [line] = game.freight.lines;
      game.freight.time = approachTime(game, line, 0) - (beam.at - game.sim.time);
    }

    game.wait(beam.at - game.sim.time + 2 * dt);
    assert.equal(game.hasShot(source, end), !blocked, 'The train cuts the centerline only in the blocked case');
    assert.equal(game.hasShot(source, dodge), true, 'The rig is off the rail and the direct ray to it stays open');
    if (blocked) {
      const fraction = game.run('(a, b) => combatShotFraction(a.x, a.z, b.x, b.z)')(source, end);
      const clippedX = source.x + fraction * (end.x - source.x);
      assert.ok(Math.abs(clippedX + 1) < .05, 'The visible centerline stops at x=-1, short of the rig');
    }
    assert.ok(game.until(beam.travel + .1, () => !game.sim.strikes.includes(beam)), 'The beam finishes resolving');
    assert.equal(game.rig.hp, blocked ? hull : hull - 1,
      blocked ? 'No hull damage beyond the clipped strip' : 'The same position takes damage with no train');
  }
});
