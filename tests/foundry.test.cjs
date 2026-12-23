const assert = require('node:assert/strict');
const test = require('node:test');
const { harness } = require('./ice-shelf-harness.cjs');

const cycleLimit = 10;
const remoteGap = 8;
const repositionDistance = 9;
const directions = [
  ['x', 1, 'right', 'left'],
  ['x', -1, 'left', 'right'],
  ['z', 1, 'down', 'up'],
  ['z', -1, 'up', 'down'],
];
const insidePad = (point, pad) => Math.hypot(point.x - pad.x, point.z - pad.z) < pad.r;
const insideBox = (point, box) =>
  Math.abs(point.x - box.x) < box.w / 2 && Math.abs(point.z - box.z) < box.d / 2;
const boxGap = (point, box) => Math.hypot(
  Math.max(0, Math.abs(point.x - box.x) - box.w / 2),
  Math.max(0, Math.abs(point.z - box.z) - box.d / 2),
);
const offset = ({ x, z }, axis, amount) =>
  axis === 'x' ? { x: x + amount, z } : { x, z: z + amount };

function heldTrap(line, key) {
  return key === 'press'
    ? { pad: line.plate, machine: line.press, footprint: line.press }
    : { pad: line.valve, machine: line.pour, footprint: line.channels[line.route] };
}

function foundryGame() {
  const game = harness('foundry');
  const site = game.run('combatSites.foundry');
  assert.ok(site, 'The Foundry is registered as foundry');
  assert.equal(game.sim.site, site, 'Combat reset actually selects The Foundry');
  assert.ok(game.sim.foundry?.lines?.length, 'The Foundry installs live production lines');
  return {
    ...game,
    foundry: game.sim.foundry,
    line: game.sim.foundry.lines[0],
    clearPath: game.run('(a, b) => canyonHit(a.x, a.z, b.x, b.z, .8) === 1'),
  };
}

function approach(game, pad, margin = .25, through = false) {
  for (const [axis, sign, outward, inward] of directions) {
    const from = { x: pad.x, z: pad.z, [axis]: pad[axis] + sign * (pad.r + margin) };
    const beyond = { x: pad.x, z: pad.z, [axis]: pad[axis] - sign * (pad.r + margin + 1.5) };
    const { halfX, halfZ } = game.sim.site;
    if ([from, ...(through ? [beyond] : [])].some(p =>
      Math.abs(p.x) > halfX - 1 || Math.abs(p.z) > halfZ - 1)) continue;
    if (game.clearPath(from, through ? beyond : pad)) return { from, beyond, inward, outward };
  }
  assert.fail('Expected an open approach to the authored floor control');
}

function enter(game, pad, path = approach(game, pad)) {
  game.hold(path.inward);
  const inset = Math.min(.1, pad.r / 5);
  assert.ok(game.until(2, () => Math.hypot(game.rig.x - pad.x, game.rig.z - pad.z) < pad.r - inset),
    'The rig walked onto the control');
  game.hold();
}

function leave(game, pad, path) {
  game.hold(path.outward);
  assert.ok(game.until(2, () => Math.hypot(game.rig.x - pad.x, game.rig.z - pad.z) > pad.r + .2),
    'The rig walked back off the control');
  game.hold();
}

function restingEnemy(game, point, hp) {
  const enemy = Object.assign(game.enemy('normal', point), { phase: 'rest', timer: Infinity });
  if (hp !== undefined) enemy.hp = hp;
  return enemy;
}

function seeWarning(game, machine, unchanged) {
  assert.ok(game.until(cycleLimit, () => {
    unchanged();
    return machine.phase === 'warn';
  }), 'Sustained occupancy starts a visible warning before impact');
  return game.sim.time;
}

function seeImpact(game, machine, warnedAt, unchanged, hit) {
  assert.ok(game.until(cycleLimit, () => {
    if (machine.phase === 'warn') unchanged();
    return hit();
  }), 'The warned footprint eventually hits its occupant');
  assert.ok(game.sim.time - warnedAt >= .1, 'The warning gives more than a few simulation ticks to react');
}

function finishOneCycle(game, machine) {
  assert.ok(game.until(cycleLimit, () => machine.phase === 'cooldown' || machine.phase === 'idle'),
    'The committed cycle ends');
  assert.equal(game.until(cycleLimit, () => machine.phase === 'warn' || machine.phase === 'active'), false,
    'Continuing to hold the same control cannot start a second cycle');
}

function safeParkingSpot(game) {
  const { halfX, halfZ } = game.sim.site;
  const park = [-1, 1].flatMap(x => [-1, 1].map(z => ({
    x: x * (halfX - 2), z: z * (halfZ - 2),
  }))).find(point => game.clearPath(point, point) && game.foundry.lines.every(line =>
    ![line.trip, line.gate, line.plate, line.valve].some(pad => insidePad(point, pad)) &&
    ![line.belt, line.press, ...line.channels].some(box => insideBox(point, box))));
  assert.ok(park, 'The rig can wait safely off the machinery');
  return park;
}

// Isolate the setup from other controls and belt carry, not from normal movement.
function clearLane(game, from, to, allowedPad) {
  const { halfX, halfZ } = game.sim.site;
  if ([from, to].some(p => Math.abs(p.x) > halfX - 1 || Math.abs(p.z) > halfZ - 1) ||
      !game.clearPath(from, to)) return false;
  const { lines } = game.sim.foundry;
  const pads = lines.flatMap(({ trip, gate, plate, valve }) => [trip, gate, plate, valve])
    .filter(pad => pad !== allowedPad);
  const steps = Math.ceil(2 * Math.hypot(to.x - from.x, to.z - from.z));
  for (let i = 0; i <= steps; i++) {
    const point = { x: from.x + (to.x - from.x) * i / steps, z: from.z + (to.z - from.z) * i / steps };
    if (pads.some(pad => insidePad(point, pad)) || lines.some(({ belt }) => insideBox(point, belt))) return false;
  }
  return true;
}

function chargeLane(game, footprint) {
  for (const [axis, sign] of directions) {
    const half = (axis === 'x' ? footprint.w : footprint.d) / 2;
    const from = offset(footprint, axis, sign * (half + 1.5));
    if (clearLane(game, from, footprint, null)) {
      const angle = Math.atan2(footprint.x - from.x, footprint.z - from.z);
      return { from, angle };
    }
  }
}

for (const key of ['press', 'pour']) {
  test(`the stock rig can set up a remote ${key} against a moving enemy using its floor control`, () => {
    const game = foundryGame();
    const setups = game.foundry.lines.map(line => heldTrap(line, key))
      .filter(({ pad, footprint }) => boxGap(pad, footprint) - pad.r >= remoteGap);
    assert.ok(setups.length, `A ${key} control has at least ${remoteGap} units of floor before its footprint`);
    const setup = setups.map(trap => ({ ...trap, lane: chargeLane(game, trap.footprint) }))
      .find(({ lane }) => lane);
    assert.ok(setup, `A remote ${key} has an open approach into its footprint`);
    const { pad, machine, footprint, lane } = setup;
    const path = approach(game, pad);
    game.place(path.from);
    game.step();
    assert.equal(machine.phase, 'idle', 'Neither the empty control nor its target starts a cycle');

    // Hold the target outside until the charge cue. Normal combat ticks move it in.
    const victim = Object.assign(game.enemy('charger', lane.from), { phase: 'rest', timer: Infinity });
    const hp = victim.hp;
    enter(game, pad, path);
    const unchanged = () => assert.equal(victim.hp, hp, 'There is no damage before impact');
    const warnedAt = seeWarning(game, machine, unchanged);
    assert.ok(insidePad(game.rig, pad), 'The rig armed the trap while standing on the remote control');
    assert.ok(!insideBox(victim, footprint), 'The target had not reached the footprint when warned');
    Object.assign(victim, { phase: 'charge', timer: .5, angle: lane.angle });
    assert.ok(game.until(1, () => {
      assert.equal(machine.phase, 'warn', 'The target can enter during the warning');
      unchanged();
      return insideBox(victim, footprint);
    }), 'The charge actually carries the enemy into the footprint');
    // Hold the reached position so the result does not depend on the active-window length.
    Object.assign(victim, { phase: 'rest', timer: Infinity });
    seeImpact(game, machine, warnedAt, unchanged, () => victim.hp < hp);
    assert.ok(insidePad(game.rig, pad), 'The rig landed the hit without approaching the machinery');
  });
}

test('a delayed trap gives the stock rig time to walk to a new position after arming it', () => {
  const game = foundryGame();
  const samples = ['press', 'pour'].flatMap(key => Array.from(game.foundry.lines.keys(), index => {
    game.reset();
    const { pad, machine, footprint } = heldTrap(game.sim.foundry.lines[index], key);
    const retreat = directions.find(([axis, sign]) => {
      const to = offset(pad, axis, sign * (repositionDistance + .25));
      return boxGap(to, footprint) > boxGap(pad, footprint) && clearLane(game, pad, to, pad);
    });
    if (!retreat) return null;
    game.place(pad);
    const hull = game.rig.hp;
    const unharmed = () => assert.equal(game.rig.hp, hull);
    const warnedAt = seeWarning(game, machine, unharmed);
    const start = { x: game.rig.x, z: game.rig.z };
    game.hold(retreat[2]);
    let repositioned = false;
    assert.ok(game.until(cycleLimit, () => {
      unharmed();
      if (machine.phase !== 'warn') return true;
      if (Math.hypot(game.rig.x - start.x, game.rig.z - start.z) >= repositionDistance &&
          !insidePad(game.rig, pad)) {
        repositioned = true;
        game.hold();
      }
      return false;
    }), 'The armed cycle resolves even if the rig leaves its control');
    assert.equal(machine.phase, 'active', 'Walking away does not cancel a committed cycle');
    assert.equal(game.rig.dashCD, 0, 'Repositioning uses stock walking, not a dash');
    return { key, repositioned, duration: game.sim.time - warnedAt, gap: boxGap(pad, footprint) - pad.r };
  })).filter(Boolean);
  const delayed = samples.filter(sample => sample.repositioned && samples.some(other =>
    other.key === sample.key && sample.duration - other.duration >= .35));
  assert.ok(delayed.length,
    `A longer same-kind warning gives time to walk ${repositionDistance} units after arming`);
  assert.ok(delayed.some(({ gap }) => gap >= remoteGap), 'At least one such reposition follows a remote activation');
});

test('The Foundry is a scrolling field larger than 120 by 84 with integrated production lines', () => {
  const game = foundryGame();
  const { name, halfX, halfZ } = game.sim.site;
  assert.equal(name, 'The Foundry');
  assert.equal(game.run('combatScrolling()'), true);
  assert.ok(halfX > 60 && halfZ > 42);
  for (const { belt, trip, press, plate, gate, valve, channels, route, pour } of game.sim.foundry.lines) {
    assert.ok(['x', 'z'].includes(belt.axis));
    assert.ok([1, -1].includes(belt.dir));
    assert.ok(channels.length >= 2, 'Each gate offers a different pour channel');
    assert.ok(Number.isInteger(route) && route >= 0 && route < channels.length);
    assert.equal(press.phase, 'idle');
    assert.equal(pour.phase, 'idle');
    for (const { x, z, w, d } of [belt, press, ...channels]) {
      assert.ok([x, z, w, d].every(Number.isFinite) && w > 0 && d > 0);
    }
    for (const { x, z, r } of [trip, plate, gate, valve]) {
      assert.ok([x, z, r].every(Number.isFinite) && r > 0);
    }
  }
});

test('walking onto the trip delays the reversal and both machine settings persist across waves until retry', () => {
  const game = foundryGame();
  const { belt, trip, gate } = game.line;
  const direction = belt.dir, route = game.line.route;
  const tripPath = approach(game, trip);
  game.place(tripPath.from);
  game.step();
  assert.equal(belt.dir, direction, 'An empty trip leaves the belt alone');
  enter(game, trip, tripPath);
  assert.equal(belt.dir, direction, 'The belt has not reversed on the entry tick');
  assert.ok(game.until(cycleLimit, () => belt.dir === -direction), 'The warned reversal takes effect');
  leave(game, trip, tripPath);

  const gatePath = approach(game, gate);
  game.place(gatePath.from);
  game.step();
  enter(game, gate, gatePath);
  assert.ok(game.until(cycleLimit, () => game.line.route !== route), 'The rig selects a different route');
  const selected = game.line.route;
  leave(game, gate, gatePath);
  game.advance();
  assert.equal(game.sim.foundry.lines[0].belt.dir, -direction);
  assert.equal(game.sim.foundry.lines[0].route, selected);

  game.reset();
  const fresh = game.sim.foundry.lines[0];
  assert.equal(fresh.belt.dir, direction);
  assert.equal(fresh.route, route);
  assert.equal(fresh.press.phase, 'idle');
  assert.equal(fresh.pour.phase, 'idle');
});

test('ordinary pursuers can trip the belt, but a second arrival cannot retrigger an occupied trip', () => {
  const game = foundryGame();
  const { trip, belt } = game.line;
  const { from, beyond } = approach(game, trip, 1, true);
  const direction = belt.dir;
  game.place(beyond);
  const first = game.enemy('normal', from);
  assert.ok(game.until(3, () => Math.hypot(first.x - trip.x, first.z - trip.z) < trip.r * .65),
    'An enemy walked onto the trip');
  Object.assign(first, { phase: 'rest', timer: Infinity });
  assert.ok(game.until(cycleLimit, () => {
    assert.ok(insidePad(first, trip), 'The first enemy stayed on the trip');
    return belt.dir === -direction;
  }), 'An enemy can command reversal');

  const second = game.enemy('normal', from);
  assert.ok(game.until(3, () => {
    assert.ok(insidePad(first, trip) || insidePad(second, trip), 'The trip never became empty');
    assert.equal(belt.dir, -direction);
    return insidePad(second, trip);
  }), 'A second enemy also reached the occupied trip');
  Object.assign(second, { phase: 'rest', timer: Infinity });
  assert.equal(game.until(cycleLimit, () => {
    assert.ok(insidePad(first, trip) || insidePad(second, trip), 'Crowd occupancy never broke');
    return belt.dir !== -direction;
  }), false, 'One continuous crowd occupancy produces only one reversal');
});

test('the running belt carries both bodies, but the rig can walk off and stop drifting', () => {
  const game = foundryGame();
  const { belt } = game.line;
  const { axis, dir } = belt;
  const cross = axis === 'x' ? 'z' : 'x';
  const [, sign, outward] = directions.find(([key, sign]) => key === cross &&
    game.clearPath(belt, { ...belt, [cross]: belt[cross] + sign * ((cross === 'x' ? belt.w : belt.d) / 2 + 1) })) ?? [];
  assert.ok(outward, 'The belt has an open walk-off edge');
  game.place(belt);
  game.rig.inv = Infinity;
  const enemyStart = { x: belt.x, z: belt.z, [axis]: belt[axis] - dir * (axis === 'x' ? belt.w : belt.d) / 4 };
  const enemy = restingEnemy(game, enemyStart);
  assert.ok(game.until(2, () => dir * (game.rig[axis] - belt[axis]) > .15 &&
    dir * (enemy[axis] - enemyStart[axis]) > .15), 'With no input or pursuit, both bodies move with the belt');
  game.hold(outward);
  assert.ok(game.until(3, () => sign * (game.rig[cross] - belt[cross]) >
    (cross === 'x' ? belt.w : belt.d) / 2 + .5), 'Walking can get the rig clear of the belt');
  game.hold();
  game.wait(.25);
  const at = game.rig[axis];
  game.wait(.6);
  assert.ok(Math.abs(game.rig[axis] - at) < .05, 'The belt no longer transports a rig that walked off');
});

for (const actor of ['stock rig', 'ordinary pursuer']) {
  test(`a normal belt carries the ${actor} at least two rig widths during a transverse crossing`, () => {
    const game = foundryGame();
    const { belt, trip } = game.line;
    const { axis, dir } = belt;
    const cross = axis === 'x' ? 'z' : 'x';
    const halfWidth = (cross === 'x' ? belt.w : belt.d) / 2;
    const sign = Math.sign(belt[cross] - trip[cross]);
    const [, , walk] = directions.find(([key, direction]) => key === cross && direction === sign);
    const from = offset(belt, cross, -sign * (halfWidth + .25));
    const target = offset(belt, cross, sign * (halfWidth + 6));
    assert.ok(game.clearPath(from, target), 'The Receiving belt has an open transverse approach');

    let body;
    if (actor === 'stock rig') {
      game.place(from);
      game.hold(walk);
      body = game.rig;
    } else {
      game.place(target);
      body = game.enemy('normal', from);
    }
    assert.ok(game.until(1, () => insideBox(body, belt)), 'The body enters the belt under its own movement');
    assert.ok(game.until(2.5, () => sign * (body[cross] - belt[cross]) >= halfWidth),
      'The body crosses to the opposite side');
    assert.equal(game.foundry.power.phase, 'idle', 'The crossing uses normal power, not overdrive');
    assert.equal(belt.dir, dir, 'The belt keeps its original direction through the crossing');
    const rigWidth = game.run('2 * canyonRadius(sim.p)');
    const carry = dir * (body[axis] - from[axis]);
    assert.ok(carry >= 2 * rigWidth, `Expected two rig widths of downstream carry; got ${carry.toFixed(2)} units`);
  });
}

for (const [control, key] of [['plate', 'press'], ['valve', 'pour']]) {
  test(`walking across the ${control} without staying cancels the pending ${key}`, () => {
    const game = foundryGame();
    const { line } = game;
    const pad = line[control], machine = line[key];
    const victim = restingEnemy(game, key === 'press' ? line.press : line.channels[line.route], .01);
    const path = approach(game, pad);
    game.place(path.from);
    game.step();
    enter(game, pad, path);
    leave(game, pad, path);
    assert.equal(game.until(cycleLimit, () => machine.phase === 'active' || machine.phase === 'cooldown' ||
      victim.hp < .01), false, 'Leaving before the required hold prevents the cycle from firing');
    assert.equal(machine.phase, 'idle');
  });
}

test('the held plate starts a warned press cycle that damages enemies and gives ordinary kill credit', () => {
  const game = foundryGame();
  const { plate, press } = game.line;
  const victim = restingEnemy(game, press, .01);
  const score = game.run('score'), defeated = game.combat.deployment.defeated;
  const path = approach(game, plate);
  game.place(path.from);
  game.step();
  enter(game, plate, path);
  const unchanged = () => assert.equal(victim.hp, .01, 'A pending or warned press is harmless');
  const warnedAt = seeWarning(game, press, unchanged);
  seeImpact(game, press, warnedAt, unchanged, () => !game.sim.enemies.includes(victim));
  assert.equal(game.run('score'), score + 1);
  assert.equal(game.combat.deployment.defeated, defeated + victim.threat);
  finishOneCycle(game, press);
  assert.ok(insidePad(game.rig, plate), 'The rig held the plate through the no-repeat window');
});

test('an active press catches a late entrant without striking a resident twice', () => {
  const game = foundryGame();
  const { plate, press } = game.line;
  const lane = chargeLane(game, press);
  assert.ok(lane, 'The press has a clear charging approach');
  const resident = restingEnemy(game, press, 100);
  const entrant = Object.assign(game.enemy('charger', lane.from), { phase: 'rest', timer: Infinity });
  const residentHP = resident.hp, entrantHP = entrant.hp;

  const path = approach(game, plate);
  game.place(path.from);
  game.step();
  enter(game, plate, path);
  const unchanged = () => {
    assert.equal(resident.hp, residentHP);
    assert.equal(entrant.hp, entrantHP);
  };
  const warnedAt = seeWarning(game, press, unchanged);
  seeImpact(game, press, warnedAt, unchanged, () => resident.hp < residentHP);
  assert.equal(press.phase, 'active');
  assert.ok(resident.hp > 0, 'The resident survives the first stroke');
  const strokedAt = game.sim.time, afterStroke = resident.hp;
  const residentOnce = () => {
    assert.ok(insideBox(resident, press), 'The resident never leaves the footprint');
    assert.equal(resident.hp, afterStroke, 'The same press cycle does not damage the resident again');
  };

  // A short charge from just outside the boundary puts entry about 0.4 seconds after the stroke.
  assert.ok(game.until(.4, () => {
    residentOnce();
    assert.equal(entrant.hp, entrantHP, 'The waiting entrant is outside the strike');
    return game.sim.time - strokedAt >= .3;
  }));
  assert.ok(!insideBox(entrant, press));
  Object.assign(entrant, { phase: 'charge', timer: .5, angle: lane.angle });
  assert.ok(game.until(.4, () => {
    residentOnce();
    return insideBox(entrant, press);
  }), 'The charging enemy crosses the active footprint boundary');
  assert.ok(game.sim.time - strokedAt >= .35, 'The entrant misses the initial stroke');
  Object.assign(entrant, { phase: 'rest', timer: Infinity });
  const entrantHit = () => entrant.hp < entrantHP;
  assert.ok(entrantHit() || game.until(.4, () => {
    residentOnce();
    return entrantHit();
  }), 'The same press cycle damages the late entrant');
  assert.equal(press.phase, 'active', 'The late hit occurs while the footprint is still marked active');
  assert.ok(game.until(cycleLimit, () => {
    residentOnce();
    return press.phase === 'cooldown' || press.phase === 'idle';
  }), 'The resident stays inside through the end of the active window');
});

test('a press triggered by an enemy warns the rig in its footprint before taking hull', () => {
  const game = foundryGame();
  const { plate, press } = game.line;
  restingEnemy(game, plate);
  game.place(press);
  const hull = game.rig.hp;
  const unchanged = () => assert.equal(game.rig.hp, hull, 'The rig is safe during the press warning');
  const warnedAt = seeWarning(game, press, unchanged);
  assert.ok(insideBox(game.rig, press), 'The rig is still in the warned footprint');
  seeImpact(game, press, warnedAt, unchanged, () => game.rig.hp < hull);
});

test('the eighteenth Quartermaster credit cannot revive a rig killed by the same press', () => {
  const game = foundryGame();
  const { plate, press } = game.line;
  game.run(`
    activeProtocol = 'quartermaster';
    protocolField.resupplyDefeats = 17;
    const foundryFinishes = [];
    finish = won => foundryFinishes.push({ won, hull: sim.p.hp });
  `);
  game.rig.hp = 1;
  game.place(safeParkingSpot(game));
  restingEnemy(game, plate);
  seeWarning(game, press, () => assert.equal(game.rig.hp, 1));

  // Leave enough room between the two targets that contact cannot take the last hull.
  const victim = restingEnemy(game, { x: press.x, z: press.z + press.d / 4 }, .01);
  game.place(press);
  const score = game.run('score'), defeated = game.combat.deployment.defeated;
  assert.equal(game.run('protocolField.resupplyDefeats'), 17);
  assert.ok(game.until(cycleLimit, () => {
    if (press.phase === 'warn') {
      assert.equal(game.rig.hp, 1, 'The rig reaches impact with its last hull');
      assert.equal(victim.hp, .01, 'The enemy reaches the same impact alive');
    }
    return !game.sim.enemies.includes(victim);
  }), 'The press kills and removes the ordinary enemy');
  assert.equal(game.run('score'), score + 1, 'The simultaneous kill still earns credit');
  assert.equal(game.combat.deployment.defeated, defeated + victim.threat);
  assert.equal(game.rig.hp, 0, 'Quartermaster does not restore hull after a fatal press hit');
  assert.equal(game.combat.done, true);
  assert.equal(game.run('foundryFinishes.length'), 1);
  assert.equal(game.run('foundryFinishes[0].won'), false);
  assert.equal(game.run('foundryFinishes[0].hull'), 0);
});

test('a healthy boss is not deleted by a single press cycle', () => {
  const game = foundryGame();
  const { plate, press } = game.line;
  const boss = game.boss(press);
  boss.snaredUntil = Infinity;
  game.place(plate);
  seeWarning(game, press, () => assert.ok(boss.hp > 0));
  assert.ok(insideBox(boss, press), 'The boss is in the footprint when warned');
  assert.ok(game.until(cycleLimit, () => press.phase !== 'warn'), 'The warned cycle resolves');
  finishOneCycle(game, press);
  assert.ok(boss.hp > 0 && game.sim.enemies.includes(boss));
  assert.equal(game.combat.bossDefeats, 0);
});

test('belt carry does not cancel or rotate an enemy already committed to a charge', () => {
  const game = foundryGame();
  const { belt } = game.line;
  const cross = belt.axis === 'x' ? 'z' : 'x';
  const [, sign] = directions.find(([axis, sign]) => axis === cross &&
    game.clearPath(belt, { ...belt, [cross]: belt[cross] + sign * 2 })) ?? [];
  assert.ok(sign, 'Expected an open charging lane across the belt');
  const charger = game.enemy('charger', belt);
  const angle = cross === 'x' ? sign * Math.PI / 2 : sign > 0 ? 0 : Math.PI;
  Object.assign(charger, { phase: 'charge', timer: .45, angle });
  game.rig.inv = Infinity;
  game.wait(.08);
  assert.equal(charger.phase, 'charge');
  assert.equal(charger.angle, angle);
  assert.ok(sign * (charger[cross] - belt[cross]) > .2, 'The committed charge still moves forward');
});

test('an opposing overdrive belt cannot reverse a chilled charger along its warned lane', () => {
  const game = foundryGame();
  const { trip, gate, plate } = game.line;
  const { power, lines } = game.foundry;
  for (const pad of [trip, gate, plate]) {
    game.place(pad);
    game.step();
  }
  assert.ok(game.until(cycleLimit, () => power.phase === 'overdrive'), 'The controls start shared overdrive');

  const { belt } = lines[1]; // Use a feed whose trip was not switched.
  const { axis, dir } = belt;
  const cross = axis === 'x' ? 'z' : 'x';
  const halfLength = (axis === 'x' ? belt.w : belt.d) / 2;
  const from = offset(belt, axis, -dir * (halfLength - 1.5));
  game.place(offset(from, axis, -dir * 4.5));
  // Make the staged charger visible to the warning logic in the headless harness.
  game.run('flatsSpawnView = () => Object.assign(() => false, { bossVisible: () => true })');
  const charger = game.enemy('charger', from);
  assert.ok(game.until(.25, () => charger.phase === 'tell'), 'The charger warns along the belt against its flow');
  const angle = charger.angle;
  game.run('combatMark')(charger, true, 2);
  assert.ok(game.until(1, () => charger.phase === 'charge'), 'The chilled charger commits to its warned lane');
  game.wait(.08);
  assert.equal(power.phase, 'overdrive');
  assert.equal(charger.phase, 'charge');
  assert.ok(charger.chill > 0);
  assert.equal(charger.angle, angle);
  assert.ok(Math.abs(charger[cross] - from[cross]) < 1e-6, 'The charge stays on its warned lane');
  assert.ok(-dir * (charger[axis] - from[axis]) > 0, 'The chilled charge moves forward against the belt');
});

test('the rig chooses a channel, an enemy holds the valve, and a later gate entry cannot redirect the warned pour', () => {
  const game = foundryGame();
  const { line } = game;
  const { gate, valve, pour, channels } = line;
  const original = line.route;
  const path = approach(game, gate);
  game.place(path.from);
  game.step();
  enter(game, gate, path);
  assert.ok(game.until(cycleLimit, () => line.route !== original), 'The first gate entry selects another channel');
  const selected = line.route;
  leave(game, gate, path);
  assert.equal(pour.phase, 'idle', 'The gate selects a route without opening the valve');

  const victim = restingEnemy(game, channels[selected]);
  const bystanders = channels.filter((_, i) => i !== selected).map(channel => restingEnemy(game, channel));
  const hp = victim.hp, safeHP = bystanders.map(enemy => enemy.hp);
  const operator = restingEnemy(game, valve);
  const unchanged = () => {
    assert.equal(victim.hp, hp, 'The selected channel is safe while warned');
    assert.deepEqual(bystanders.map(enemy => enemy.hp), safeHP);
  };
  const warnedAt = seeWarning(game, pour, unchanged);
  enter(game, gate, path);
  assert.equal(pour.phase, 'warn', 'The later gate entry happened during the committed warning');
  unchanged();
  const stillSafe = () => assert.deepEqual(bystanders.map(enemy => enemy.hp), safeHP,
    'A channel outside the committed warning stays safe');
  seeImpact(game, pour, warnedAt, unchanged, () => {
    stillSafe();
    return victim.hp < hp;
  });
  finishOneCycle(game, pour);
  stillSafe();
  assert.ok(insidePad(operator, valve), 'The other actor held the valve through the cycle');
});

test('three quick crossings of the same gate switch routes without overloading shared power', () => {
  const game = foundryGame();
  const { power } = game.foundry;
  const { line } = game;
  const { gate, channels } = line;
  const path = approach(game, gate, .25, true);
  game.place(path.from);
  game.step();
  assert.equal(power.phase, 'idle');

  const started = game.sim.time;
  let nonIdlePhase;
  const watchPower = () => {
    if (power.phase !== 'idle') nonIdlePhase ??= power.phase;
  };
  for (const walk of [path.inward, path.outward, path.inward]) {
    const [axis, sign] = directions.find(([, , action]) => action === walk);
    const nextRoute = (line.route + 1) % channels.length;
    game.hold(walk);
    assert.ok(game.until(1.5, () => {
      watchPower();
      return insidePad(game.rig, gate) && line.route === nextRoute;
    }), 'Walking onto the gate switches to the next route');
    assert.ok(game.until(1.5, () => {
      watchPower();
      return sign * (game.rig[axis] - gate[axis]) > gate.r + .2;
    }), 'The rig fully clears the gate on the other side before turning around');
    assert.equal(line.route, nextRoute, 'Each crossing switches the route once');
  }
  game.hold();
  assert.ok(game.sim.time - started < 5, 'All three switches fit inside the five-second power window');
  assert.equal(nonIdlePhase, undefined, 'Repeated use of one physical gate does not count as three controls');
  assert.equal(game.until(5, () => power.phase !== 'idle'), false, 'No delayed overload follows the crossings');
});

test('rapid use of the trip, gate, and plate overloads shared power without resetting either setting', () => {
  const game = foundryGame();
  const { foundry, line } = game;
  const { power } = foundry;
  assert.equal(power?.phase, 'idle');
  const { trip, gate, plate, press } = line;
  const direction = line.belt.dir, route = line.route;
  // Prefer a belt on an untouched line so that carry measures shared power, not a local trip effect.
  const { belt } = foundry.lines.find(other => other !== line) ?? line;
  const pads = foundry.lines.flatMap(({ trip, gate, plate, valve }) => [trip, gate, plate, valve]);
  const length = belt.axis === 'x' ? belt.w : belt.d;
  const sample = [0, -.2, .2].map(offset => ({
    x: belt.x, z: belt.z, [belt.axis]: belt[belt.axis] + offset * length,
  })).find(point => pads.every(pad => Math.hypot(point.x - pad.x, point.z - pad.z) > pad.r + 1.5));
  assert.ok(sample, 'A stretch of belt is clear of the floor controls');
  const park = safeParkingSpot(game);

  const phases = [power.phase];
  let selected, reversed = false;
  function observe() {
    if (power.phase !== phases.at(-1)) phases.push(power.phase);
    if (selected === undefined && line.route !== route) selected = line.route;
    if (selected !== undefined) assert.equal(line.route, selected, 'The chosen route is not reset');
    reversed ||= line.belt.dir === -direction;
    if (reversed) assert.equal(line.belt.dir, -direction, 'The chosen direction is not reset');
  }
  function carry(phase) {
    game.place(sample);
    for (let i = 0; i < 18; i++) {
      game.step();
      observe();
      assert.equal(power.phase, phase, 'The carry sample stays within one power phase');
    }
    return Math.abs(game.rig[belt.axis] - sample[belt.axis]);
  }
  const normalCarry = carry('idle');
  assert.ok(normalCarry > .05, 'The unmodified belt already carries the rig');

  // Stage only body positions; all three controls have to register on real simulation ticks.
  const started = game.sim.time;
  for (const control of [trip, gate]) {
    game.place(control);
    game.step();
    observe();
  }
  assert.deepEqual(phases, ['idle'], 'Two controls are not enough to overload the shared supply');
  assert.equal(press.phase, 'idle', 'The trip and gate do not start the press');
  game.place(plate);
  game.step();
  observe();
  assert.ok(game.until(5, () => {
    observe();
    return press.phase === 'warn';
  }), 'The plate counts when it starts the press warning, not when the press strikes');
  assert.ok(game.sim.time - started < 5, 'All three controls were used inside the power window');
  game.place(park);
  assert.ok(power.phase === 'overdrive' || game.until(cycleLimit, () => {
    observe();
    return power.phase === 'overdrive';
  }), 'The shared power warning leads to overdrive');
  assert.equal(line.belt.dir, -direction, 'Overload does not undo the trip reversal');
  assert.notEqual(selected, undefined, 'The gate selected a different route');

  const fastCarry = carry('overdrive');
  assert.ok(fastCarry > 1.2 * normalCarry, 'Overdrive gives meaningfully more carry over the same time');
  game.place(park);
  assert.ok(game.until(cycleLimit, () => {
    observe();
    return power.phase === 'shutdown';
  }), 'Overdrive burns out into shutdown');
  assert.equal(line.belt.dir, -direction);
  assert.equal(line.route, selected);
  assert.ok(carry('shutdown') < .02, 'Shutdown stops the belt instead of only slowing it');
  game.place(park);
  assert.ok(game.until(cycleLimit, () => {
    observe();
    return power.phase === 'idle';
  }), 'The shared supply recovers to idle');
  assert.deepEqual(phases, ['idle', 'warn', 'overdrive', 'shutdown', 'idle']);
  assert.equal(line.belt.dir, -direction, 'Recovery preserves the configured direction');
  assert.equal(line.route, selected, 'Recovery preserves the configured route');
});

for (const key of ['press', 'pour']) {
  test(`stock walking escapes the ${key} footprint from its center on the first warning`, () => {
    const game = foundryGame();
    const { line } = game;
    const machine = line[key];
    const pad = key === 'press' ? line.plate : line.valve;
    const footprint = key === 'press' ? line.press : line.channels[line.route];
    const axis = footprint.w <= footprint.d ? 'x' : 'z';
    const half = (axis === 'x' ? footprint.w : footprint.d) / 2;
    const bounds = axis === 'x' ? game.sim.site.halfX : game.sim.site.halfZ;
    const exits = directions.filter(([key]) => key === axis);
    if (axis === line.belt.axis) exits.sort((a, b) => b[1] * line.belt.dir - a[1] * line.belt.dir);
    const exit = exits.find(([, sign]) => {
      const bank = { ...footprint, [axis]: footprint[axis] + sign * (half + 1) };
      return Math.abs(bank[axis]) < bounds && game.clearPath(footprint, bank);
    });
    assert.ok(exit, 'The short side has an unobstructed walking exit');
    const [, sign, walk] = exit;
    game.place(safeParkingSpot(game));
    restingEnemy(game, pad);
    const hull = game.rig.hp;
    const unharmed = () => assert.equal(game.rig.hp, hull, 'The rig escaped without taking hull damage');
    seeWarning(game, machine, unharmed);
    game.place(footprint);
    game.hold(walk);
    assert.ok(game.until(cycleLimit, () => {
      unharmed();
      assert.equal(machine.phase, 'warn', 'The first warning lasts long enough to walk off the footprint');
      return sign * (game.rig[axis] - footprint[axis]) > half;
    }));
    assert.ok(game.until(cycleLimit, () => {
      unharmed();
      return sign * (game.rig[axis] - footprint[axis]) > half + .5;
    }), 'The rig clears the edge without needing to dash');
    game.hold();
    assert.ok(game.until(cycleLimit, () => {
      unharmed();
      return machine.phase === 'idle' || machine.phase === 'cooldown';
    }), 'The impact resolves with the rig intact outside the footprint');
    assert.equal(game.rig.dashCD, 0);
  });
}
