const assert = require('node:assert/strict');
const test = require('node:test');
const { dt, harness } = require('./ice-shelf-harness.cjs');

const axes = [
  ['right', 1, 0], ['left', -1, 0], ['down', 0, 1], ['up', 0, -1],
];
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const along = ({ x, z }, [, dx, dz], d) => ({ x: x + dx * d, z: z + dz * d });
const isWater = plate => plate?.remaining === 0 && plate.collapseAt === null;

function iceGame() {
  const game = harness();
  assert.equal(game.sim.site, game.run('combatSites.ice'), 'Selecting ice must not fall back to the Range');
  assert.ok(game.sim.ice?.plates?.length > 0, 'The Ice Shelf has finite plates');
  return game;
}

function snapshot(game) {
  return Array.from(game.sim.ice.plates, ({ x, z, capacity, remaining, collapseAt, points }) =>
    [x, z, capacity, remaining, collapseAt, Array.from(points, point => Array.from(point))]);
}

function edgeFrom(game, plate, axis) {
  const limit = 2 * Math.max(game.sim.site.halfX, game.sim.site.halfZ);
  for (let d = .04; d < limit; d += .04) {
    if (game.plate(along(plate, axis, d)) !== plate) return d;
  }
  assert.fail('The test plate must have a finite edge');
}

function lane(game, capacity, directions = [[axes[0], axes[1]], [axes[2], axes[3]]]) {
  for (const plate of game.sim.ice.plates.filter(plate => plate.capacity === capacity)) {
    for (const [ahead, back] of directions) {
      const forwardEdge = edgeFrom(game, plate, ahead);
      const backEdge = edgeFrom(game, plate, back);
      const start = along(plate, back, backEdge + .22);
      const end = along(plate, ahead, forwardEdge + .22);
      const interior = p => Math.abs(p.x) < game.sim.site.halfX - .8 &&
        Math.abs(p.z) < game.sim.site.halfZ - .8;
      if (forwardEdge > .75 && backEdge > .75 && interior(start) && interior(end)) {
        return { plate, ahead, back, start, end, forwardEdge, backEdge };
      }
    }
  }
  assert.fail(`Expected an interior two-sided crossing on a ${capacity}-pass plate`);
}

function walkOnto(game, { plate, ahead, start }) {
  game.hold(undefined);
  game.place(start);
  game.step();
  game.hold(ahead[0]);
  assert.ok(game.until(2, () => game.plate(game.rig) === plate), 'Steered onto the selected plate');
  game.hold(undefined);
}

function finishCrossing(game, { plate, ahead }) {
  game.hold(ahead[0]);
  assert.ok(game.until(8, () => game.plate(game.rig) !== plate), 'Steered off the far side of the plate');
  game.hold(undefined);
}

function startWaveClear(game) {
  const ledger = game.combat.deployment;
  game.hold(undefined);
  ledger.remaining = ledger.available = 0;
  game.step();
  assert.ok(ledger.clear > 0, 'The empty wave entered the clear countdown');
  assert.equal(game.run('fieldOffer'), null, 'The offer has not opened yet');
}

function breakThinPlate(game) {
  const crossing = lane(game, 1);
  assert.equal(isWater(crossing.plate), false);
  walkOnto(game, crossing);
  assert.equal(crossing.plate.remaining, 0);
  assert.ok(game.until(1, () => isWater(crossing.plate)), 'Exhausted plate collapsed after warning');
  return crossing;
}

function packedStart(game) {
  const { halfX, halfZ } = game.sim.site;
  // Find room for a short pace and release without relying on one particular packed route.
  for (let z = -halfZ + 1; z < halfZ - 1; z += 1) {
    for (let x = -halfX + 1; x < halfX - 5; x += 1) {
      const point = { x, z };
      if (Array.from({ length: 17 }, (_, k) => along(point, axes[0], k / 4))
        .every(sample => game.plate(sample) === null)) return point;
    }
  }
  assert.fail('Expected an interior run of packed ice');
}

function launchLongSlide(game) {
  const { halfX, halfZ } = game.sim.site;
  // Leave room for a full second of walking and the whole coast, without
  // hitting the perimeter or opening a thin plate beneath the rig.
  const runway = 30;
  for (let z = -halfZ + 2; z < halfZ - 2; z += 2) {
    for (let x = -halfX + 2; x <= halfX - runway - 1; x++) {
      const start = { x, z };
      if (Array.from({ length: runway * 4 + 1 }, (_, i) => game.plate(along(start, axes[0], i / 4)))
        .some(plate => plate?.capacity === 1)) continue;
      game.place(start);
      game.hold('right');
      game.wait(1);
      game.hold(undefined);
      assert.ok(game.rig.x > x + 5, 'A full second of right input builds speed');
      return;
    }
  }
  assert.fail('Expected a clear lane for a long rightward slide');
}

test('the Ice Shelf selects its own site and has fixed packed and one-, two-, and four-pass terrain', () => {
  const game = iceGame();
  const before = snapshot(game);
  assert.deepEqual([...new Set(before.map(entry => entry[2]))].sort(), [1, 2, 4]);
  for (const plate of game.sim.ice.plates) {
    assert.equal(game.plate(plate), plate, 'Plate centers identify their own plates');
    assert.equal(plate.remaining, plate.capacity);
  }
  const { halfX, halfZ } = game.sim.site;
  let packed = 0;
  const samplesPerAxis = 32;
  for (let row = 0; row < samplesPerAxis; row++) {
    for (let col = 0; col < samplesPerAxis; col++) {
      if (game.plate({
        x: halfX * ((2 * col + 1) / samplesPerAxis - 1),
        z: halfZ * ((2 * row + 1) / samplesPerAxis - 1),
      }) === null) packed++;
    }
  }
  const packedShare = packed / samplesPerAxis ** 2;
  assert.ok(packedShare > .15 && packedShare < .40, `Expected roughly one-quarter packed ice, found ${packedShare}`);
  game.reset();
  assert.deepEqual(snapshot(game), before, 'Geography and thickness do not depend on deployment entropy');
});

test('the stock rig coasts on packed ice, brakes with countersteer, and retains a redirected dash slide', () => {
  const game = iceGame();
  const start = packedStart(game);
  const before = snapshot(game);
  const launch = () => {
    game.reset();
    game.place(start);
    game.hold('right');
    game.wait(1 / 3);
    assert.ok(game.rig.x > start.x + .25, 'Ordinary input accelerates the rig');
    assert.equal(game.plate(game.rig), null);
    return game.rig.x;
  };
  const releasedAt = launch();
  game.hold(undefined);
  game.wait(2 / 15);
  const coast = game.rig.x - releasedAt;
  assert.ok(coast > .15, `Released stock rig still drifts: ${coast}`);
  assert.equal(game.plate(game.rig), null);
  assert.deepEqual(snapshot(game), before, 'Packed ice does not spend finite passes');

  const brakedAt = launch();
  game.hold('left');
  game.wait(2 / 15);
  assert.ok(game.rig.x - brakedAt < coast - .03, 'Countersteer slows the slide more than release');
  game.wait(.5);
  assert.ok(game.rig.x < brakedAt, 'Sustained countersteering reverses direction');

  launch();
  const dashStart = { ...game.rig };
  game.dash(dashStart.z < 0 ? 'down' : 'up');
  game.wait(1 / 15);
  assert.ok(Math.abs(game.rig.z - dashStart.z) > 2 * Math.abs(game.rig.x - dashStart.x),
    'A perpendicular dash redirects the slide');
  assert.ok(game.until(.5, () => game.combat.dash === 0), 'The stock dash ended');
  const dashEnd = { ...game.rig };
  game.wait(1 / 12);
  assert.ok(Math.sign(dashEnd.z - dashStart.z) * (game.rig.z - dashEnd.z) > .05,
    'With input released, momentum continues in the dash direction');
});

test('Brace Position does not block contact half a second after releasing input while still sliding', () => {
  const game = iceGame();
  game.run("activeProtocol = 'architect'");
  launchLongSlide(game);
  game.wait(.51);
  assert.ok(game.rig.vx > 2.5, 'The rig is still moving too fast to brace');
  assert.equal(game.rig.hp, 6);
  const enemy = game.enemy('normal', game.rig);
  Object.assign(enemy, { phase: 'rest', timer: Infinity });
  game.step();
  assert.equal(game.rig.hp, 5, 'Releasing steering while sliding has not braced the rig');
});

test('Right to Remain Still activates after unforced residual drift becomes negligible', () => {
  const game = iceGame();
  game.run("fieldMods.push({ ...fieldExperiments.find(mod => mod.id === 'bunker'), rank: 1 })");
  launchLongSlide(game);
  assert.ok(game.until(14, () => Math.hypot(game.rig.vx, game.rig.vz) < .05), 'The slide settles naturally');
  assert.ok(Math.abs(game.rig.x) < game.sim.site.halfX - 1, 'The perimeter did not stop the slide');
  const start = { x: game.rig.x, z: game.rig.z + 1.5 };
  const enemy = game.enemy('normal', start);
  Object.assign(enemy, { phase: 'rest', timer: Infinity });
  assert.ok(game.until(4, () => distance(enemy, start) > .5),
    'The installed experiment pushes an otherwise stationary enemy once the drift settles');
});

for (const capacity of [1, 2, 4]) {
  test(`an ordinary rig crossing spends exactly one of ${capacity} passes`, () => {
    const game = iceGame();
    const crossing = lane(game, capacity);
    for (let pass = 1; pass <= capacity; pass++) {
      const traverse = pass % 2 === 1 ? crossing : {
        ...crossing, ahead: crossing.back, start: crossing.end,
      };
      walkOnto(game, traverse);
      game.wait(2 / 15);
      assert.equal(crossing.plate.remaining, capacity - pass, `Pass ${pass} is charged once, not every tick`);
      finishCrossing(game, traverse);
      assert.equal(crossing.plate.remaining, capacity - pass);
    }
  });
}

test('entering a fresh sheet during the wave-clear countdown spends one pass, just like active play', () => {
  const game = iceGame();
  const active = lane(game, 2);
  walkOnto(game, active);
  assert.equal(active.plate.remaining, 1, 'Active steering spends one pass from a fresh sheet');

  game.reset();
  const clear = lane(game, 2);
  game.place(clear.start);
  startWaveClear(game);
  assert.notEqual(game.plate(game.rig), clear.plate);
  assert.equal(clear.plate.remaining, 2, 'The sheet is fresh at the start of the countdown');
  game.hold(clear.ahead[0]);
  assert.ok(game.until(1, () => game.plate(game.rig) === clear.plate), 'Steering still enters the sheet');
  assert.ok(game.combat.deployment.clear > 0, 'The entry happened during the countdown');
  assert.equal(clear.plate.remaining, active.plate.remaining, 'Quiet steering spends the same one pass');
  game.wait(2 / 15);
  assert.equal(clear.plate.remaining, 1, 'Staying on the sheet does not spend another pass');
});

test('wave clear cancels a final-tick downward dash at normal carry and charges the quiet crossing as walking', () => {
  const game = iceGame();
  const { plate, back, backEdge } = lane(game, 2, [[axes[2], axes[3]]]);
  const start = along(plate, back, backEdge + .32);
  game.place(start);
  const ledger = game.combat.deployment;
  ledger.remaining = ledger.available = 0;
  game.dash('down');

  assert.ok(ledger.clear > 0, 'The final active tick started wave clear after processing the dash');
  assert.equal(game.combat.dash, 0, 'Wave clear cancels the unfinished dash');
  assert.ok(game.rig.z - start.z > .15, 'A real downward dash moved the rig on the final active tick');
  assert.notEqual(game.plate(game.rig), plate, 'The dash tick did not reach the fresh sheet');
  assert.equal(plate.remaining, 2);

  const beforeCoast = game.rig.z;
  game.step();
  const coastSpeed = (game.rig.z - beforeCoast) / dt;
  assert.ok(coastSpeed > 0 && coastSpeed <= 10.01, `Dash cancellation retains capped carry, got ${coastSpeed}`);
  assert.ok(game.until(.5, () => game.plate(game.rig) === plate), 'Quiet carry crosses onto the sheet');
  assert.ok(ledger.clear > 0, 'The crossing happened during the clear countdown');
  assert.equal(plate.remaining, 1, 'The quiet crossing charges once, without dash load');
  assert.equal(game.rig.hp, 6, 'The quiet crossing does not cost hull');
});

test('immersion does not damage hull during the quiet wave-clear countdown', () => {
  const game = iceGame();
  const { plate } = breakThinPlate(game);
  game.place(packedStart(game));
  game.step();
  game.place(plate);
  const enteredAt = game.sim.time;
  game.wait(1);
  assert.equal(game.rig.hp, 6, 'The wave clears before the ordinary grace period ends');

  startWaveClear(game);
  assert.ok(game.until(.9, () => game.sim.time - enteredAt >= 1.7), 'Stepped past ordinary water damage grace');
  assert.ok(game.combat.deployment.clear > 0, 'Time advanced during the quiet countdown, not the offer');
  assert.equal(game.plate(game.rig), plate, 'The rig remained submerged');
  assert.equal(game.rig.hp, 6, 'Quiet immersion does not cost hull');
});

test('held steering cannot move the rig or wear a fresh sheet while the wave offer is paused', () => {
  const game = iceGame();
  const { plate, ahead, start } = lane(game, 2);
  game.place(start);
  startWaveClear(game);
  const offer = () => game.run('fieldOffer');
  assert.ok(game.until(2, offer), 'The clear countdown opens the real wave offer');
  assert.notEqual(game.plate(game.rig), plate);
  assert.equal(plate.remaining, 2);
  const before = { x: game.rig.x, z: game.rig.z, time: game.sim.time };
  game.hold(ahead[0]);
  game.wait(2);
  assert.ok(offer(), 'The offer remains open');
  assert.equal(distance(game.rig, before), 0, 'The paused rig does not move');
  assert.equal(game.sim.time, before.time, 'The simulation clock remains paused');
  assert.equal(plate.remaining, 2, 'The paused offer does not spend any passes');
});

test('the last pass warns immediately, holds for 0.75 seconds, then becomes water', () => {
  const game = iceGame();
  const crossing = lane(game, 1);
  const soundsBefore = game.sounds.length;
  walkOnto(game, crossing);
  const triggeredAt = game.sim.time;
  const { plate } = crossing;
  assert.equal(plate.remaining, 0);
  assert.ok(plate.collapseAt > triggeredAt, 'The exhausted plate is still in the warning phase, not yet water');
  assert.ok(game.sounds.length > soundsBefore, 'Consuming the last pass plays a warning');
  game.wait(.7);
  assert.equal(isWater(plate), false, 'The sheet still supports weight after 0.7 seconds');
  assert.ok(game.until(.12, () => isWater(plate)), 'The sheet gives way after the warning interval');
  assert.ok(Math.abs(game.sim.time - triggeredAt - .75) <= 2 * dt,
    `Observed warning lasted ${(game.sim.time - triggeredAt).toFixed(3)} seconds`);
});

test('a stock dash spends two passes and starts a warning on a fresh two-pass sheet', () => {
  const game = iceGame();
  const { plate, start, ahead } = lane(game, 2);
  game.place(start);
  game.step();
  game.dash(ahead[0]);
  assert.ok(game.until(.2, () => game.plate(game.rig) === plate), 'Dashing enters the sheet');
  assert.equal(plate.remaining, 0);
  assert.ok(plate.collapseAt > game.sim.time);
});

for (const kind of ['boss', 'normal', 'artillery']) {
  test(`${kind} crossing spends ${kind === 'boss' ? 'two passes' : 'no passes'}`, () => {
    const game = iceGame();
    const { plate, ahead, start } = lane(game, 4);
    game.place(along(plate, ahead, 5));
    // Let artillery move rather than entrench; this is a pre-existing enemy crossing.
    if (kind === 'artillery') {
      game.combat.deployment.remaining = 0;
      game.place(along(plate, ahead, 10));
    }
    const enemy = kind === 'boss' ? game.boss(start) : game.enemy(kind, start);
    assert.notEqual(game.plate(enemy), plate, 'Start on the far side of the plate boundary');
    assert.ok(game.until(7, () => game.plate(enemy) === plate), `${kind} moves onto the test plate`);
    game.wait(.1);
    assert.equal(plate.remaining, kind === 'boss' ? 2 : 4);
  });
}

test('a broken plate recovers one pass after ten waves, but a fresh deployment restores all terrain', () => {
  const game = iceGame();
  const before = snapshot(game);
  const { plate: broken } = breakThinPlate(game);
  const thicker = lane(game, 4);
  walkOnto(game, thicker);
  finishCrossing(game, thicker);
  walkOnto(game, { ...thicker, ahead: thicker.back, start: thicker.end });
  finishCrossing(game, { ...thicker, ahead: thicker.back });
  assert.equal(thicker.plate.remaining, 2);
  game.place(packedStart(game));
  for (let cleared = 1; cleared <= 9; cleared++) {
    game.advance();
    assert.equal(isWater(broken), true, `Open water remains after ${cleared} waves`);
    assert.equal(thicker.plate.remaining, 2);
  }
  game.advance();
  assert.equal(broken.remaining, 1, 'The broken shortcut reopens at ten completed waves');
  assert.equal(isWater(broken), false);
  assert.equal(thicker.plate.remaining, 3, 'An intact damaged plate also recovers exactly one pass');
  for (let cleared = 0; cleared < 20; cleared++) game.advance();
  assert.equal(broken.remaining, broken.capacity, 'Refreezing is capped at the original thickness');
  assert.equal(thicker.plate.remaining, thicker.plate.capacity);
  breakThinPlate(game);
  game.reset('range');
  game.reset('ice');
  assert.deepEqual(snapshot(game), before, 'A new deployment never inherits fractures or open water');
});

test('a sheet broken in wave ten must wait its own ten clears to recover', () => {
  const game = iceGame();
  for (let cleared = 0; cleared < 9; cleared++) game.advance();
  assert.equal(game.combat.wave + 1, 10);
  const { plate } = breakThinPlate(game);
  game.place(packedStart(game));

  for (let cleared = 1; cleared <= 9; cleared++) {
    game.advance();
    assert.equal(isWater(plate), true, `Still open after only ${cleared} clears since the break`);
  }
  game.advance();
  assert.equal(game.combat.wave + 1, 20);
  assert.equal(plate.remaining, 1, 'The plate regains one pass on its tenth clear since the break');
  assert.equal(isWater(plate), false);
});

test('open water slows stock steering and allows both a hull-safe escape and a dash', () => {
  const game = iceGame();
  const dry = lane(game, 1);
  const leg = dry.forwardEdge >= dry.backEdge ? dry.ahead : dry.back;
  const travel = plate => {
    game.place(plate);
    game.hold(leg[0]);
    game.wait(.2);
    game.hold(undefined);
    return distance(plate, game.rig);
  };
  const dryDistance = travel(dry.plate);
  assert.ok(dryDistance > .1, 'Stock dry steering moved the rig');
  game.reset();
  const crossing = breakThinPlate(game);
  game.place(packedStart(game));
  game.step();
  const hull = game.rig.hp;
  assert.equal(hull, 6, 'The collapse itself has not spent hull');
  const wetDistance = travel(crossing.plate);
  assert.ok(wetDistance > .02 && wetDistance < dryDistance * .8,
    `Steering remains possible but slower in water: ${wetDistance} wet vs ${dryDistance} dry`);
  assert.equal(game.plate(game.rig), crossing.plate);
  const fromShore = along(crossing.plate, crossing.ahead, crossing.forwardEdge - .2);
  game.place(fromShore);
  game.hold(crossing.ahead[0]);
  assert.ok(game.until(1, () => !isWater(game.plate(game.rig))), 'Walk out of water using ordinary steering');
  assert.equal(game.rig.hp, hull, 'A quick crossing need not cost hull');

  game.place(fromShore);
  game.dash(crossing.ahead[0]);
  assert.ok(game.until(.25, () => !isWater(game.plate(game.rig))), 'Stock dash remains available from water');
});

test('continuous immersion spends one stock hull after 1.5 seconds and again after three more', () => {
  const game = iceGame();
  const { plate } = breakThinPlate(game);
  game.place(packedStart(game));
  game.step();
  game.place(plate);
  const enteredAt = game.sim.time;
  assert.equal(game.rig.hp, 6, 'A short dip has not spent hull');
  game.wait(1.4);
  assert.equal(game.rig.hp, 6, 'The first 1.4 seconds are safe');
  assert.ok(game.until(.25, () => game.rig.hp < 6), 'Prolonged immersion costs hull');
  assert.equal(game.rig.hp, 5);
  const firstHitAt = game.sim.time;
  assert.ok(Math.abs(firstHitAt - enteredAt - 1.5) <= 2 * dt);
  game.wait(2.9);
  assert.equal(game.rig.hp, 5, 'The next hit is not due before three more seconds');
  assert.ok(game.until(.25, () => game.rig.hp < 5));
  assert.equal(game.rig.hp, 4);
  assert.ok(Math.abs(game.sim.time - firstHitAt - 3) <= 2 * dt);
});

function flood(game, plates) {
  for (const plate of plates) {
    plate.remaining = 0;
    plate.collapseAt = null;
  }
  game.sim.ice.revision++;
}

function pursue(game, enemy, seconds, reached, check = () => {}) {
  let previous = { ...enemy };
  return game.until(seconds, () => {
    assert.ok(distance(previous, enemy) < 17 * dt, 'Pursuit advances continuously rather than snapping to a waypoint');
    previous = { ...enemy };
    check();
    return reached();
  });
}

function shortcut(game) {
  const { halfX, halfZ } = game.sim.site;
  for (const plate of game.sim.ice.plates.filter(plate => plate.capacity === 2)) {
    const xMin = Math.min(...plate.points.map(([x]) => x));
    const xMax = Math.max(...plate.points.map(([x]) => x));
    const zMin = Math.min(...plate.points.map(([, z]) => z));
    const zMax = Math.max(...plate.points.map(([, z]) => z));
    for (const axis of [axes[0], axes[2]]) {
      const horizontal = axis === axes[0];
      const low = horizontal ? xMin : zMin;
      const high = horizontal ? xMax : zMax;
      const parallel = horizontal ? 'x' : 'z';
      const perpendicular = horizontal ? 'z' : 'x';
      const sideLimits = horizontal ? [zMin, zMax, halfZ] : [xMin, xMax, halfX];
      const dryDetour = [
        sideLimits[0] - .8 > -sideLimits[2] ? plate[perpendicular] - sideLimits[0] + .8 : Infinity,
        sideLimits[1] + .8 < sideLimits[2] ? sideLimits[1] - plate[perpendicular] + .8 : Infinity,
      ];
      const back = horizontal ? axes[1] : axes[3];
      const width = edgeFrom(game, plate, axis) + edgeFrom(game, plate, back);
      // There is ample room around this polygon, and the all-dry detour around
      // its bounding box is considerably cheaper than paying water cost.
      if (Math.min(...dryDetour) * 2 + high - low > width * 3) continue;
      const start = { ...plate, [parallel]: low - 1.5 };
      const end = { ...plate, [parallel]: high + 1.5 };
      if (Math.abs(start.x) < halfX && Math.abs(start.z) < halfZ &&
          Math.abs(end.x) < halfX && Math.abs(end.z) < halfZ) return { plate, start, end };
    }
  }
  assert.fail('Expected an interior two-pass shortcut with a short dry detour');
}

test('a pursuer reroutes ahead of a lost shortcut when a short dry detour exists', () => {
  const game = iceGame();
  const { plate, start, end } = shortcut(game);
  game.place(end);
  const enemy = game.enemy('normal', start);
  assert.ok(pursue(game, enemy, .25, () => distance(enemy, start) > .2), 'The dry pursuit is underway');
  assert.notEqual(game.plate(enemy), plate, 'The collapse is ahead of the enemy, not under it');
  flood(game, [plate]);
  assert.ok(pursue(game, enemy, 18, () => distance(enemy, game.rig) < 1, () => {
    assert.notEqual(game.plate(enemy), plate, 'A short dry detour is preferable to entering the new water');
  }), 'Weighted pursuit reaches the rig by the dry detour');
});

test('a pursuer already in open water finds its exit and resumes pursuit on dry ice', () => {
  const game = iceGame();
  const { plate, ahead, forwardEdge } = lane(game, 4);
  flood(game, [plate]);
  game.place(along(plate, ahead, forwardEdge + 3));
  const enemy = game.enemy('normal', plate);
  const hp = enemy.hp;
  assert.ok(isWater(game.plate(enemy)));
  assert.ok(pursue(game, enemy, 12, () => !isWater(game.plate(enemy))), 'A swimmer leaves the flooded plate');
  assert.ok(pursue(game, enemy, 7, () => distance(enemy, game.rig) < 1), 'The swimmer resumes pursuit after exiting');
  assert.equal(enemy.hp, hp, 'Ordinary swimming does not cost enemy hull');
});

test('water is traversable even when no dry approach can reach the rig', () => {
  const game = iceGame();
  const { plate, start } = lane(game, 4);
  flood(game, game.sim.ice.plates);
  game.place(plate);
  game.rig.inv = Infinity;
  const enemy = game.enemy('normal', start);
  assert.ok(isWater(game.plate(game.rig)));
  assert.ok(distance(enemy, game.rig) > 1);
  assert.ok(pursue(game, enemy, 12, () => distance(enemy, game.rig) < 1),
    'An unavoidable water crossing is costly, not sealed');
  assert.ok(isWater(game.plate(enemy)));
});

test('Range, Relay Flats and Narrows still stop on release and do not carry ice state or water damage', () => {
  const game = harness('range');
  for (const site of ['range', 'flats', 'narrows']) {
    game.reset(site);
    game.hold('right');
    game.wait(1 / 6);
    const walked = { ...game.rig };
    assert.ok(walked.x > 0, `${site}: normal right input moves the rig`);
    game.hold(undefined);
    game.wait(5);
    assert.equal(distance(walked, game.rig), 0, `${site}: no slide when releasing movement`);
    assert.equal(game.rig.hp, 6, `${site}: no cold-water hull drain`);
  }
  game.reset('narrows');
  game.place({ x: 6, z: 0 });
  game.hold('right');
  game.wait(1);
  assert.ok(game.rig.x < 7, 'Narrows rock is still a sealed obstacle, unlike open water');
});
