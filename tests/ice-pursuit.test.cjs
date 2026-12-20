const assert = require('node:assert/strict');
const test = require('node:test');
const { harness } = require('./ice-shelf-harness.cjs');

function until(game, seconds, reached) {
  const step = game.run('() => stepCombat(1 / 120)');
  for (let frame = 0; frame < Math.ceil(seconds * 120); frame++) {
    step();
    if (reached()) return true;
  }
  return false;
}

const isWater = plate => plate?.remaining === 0 && plate.collapseAt === null;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const position = ({ x, z }) => `(${x.toFixed(2)}, ${z.toFixed(2)})`;

test('a visible Shear swims to solid ice after breaking its approach plate', () => {
  const game = harness();
  game.place({ x: 1, z: 4 });
  game.run(`
    combatStartWave(4);
    combat.bossSchedule[0] = ['shear'];
    combat.spawn = Infinity;
    flatsSpawnView = () => Object.assign(() => true, { bossVisible: () => true });
  `);
  const shear = game.boss({ x: 1, z: 11 });
  const plate = game.plate({ x: 1, z: 8 });
  assert.equal(plate?.remaining, 2, 'The approach plate starts intact');

  assert.ok(until(game, 3, () => isWater(plate) && game.plate(shear) === plate),
    'The Shear breaks through intact ice under its own weight');
  assert.ok(until(game, 10, () => shear.hp > 0 && !isWater(game.plate(shear))),
    `The Shear should resurface alive instead of treading water near the rig at ${position(shear)}`);
});

test('two nearby pursuers advance past the same routing waypoint', () => {
  const game = harness();
  game.place({ x: 1, z: 4 });
  const plate = game.plate({ x: 1, z: 8 });
  assert.equal(plate?.remaining, 2, 'The route-weight trigger starts as a fresh two-pass plate');
  game.hold('down');
  assert.ok(until(game, 2, () => game.plate(game.rig) === plate), 'Normal steering enters the plate');
  game.hold(undefined);
  assert.equal(plate.remaining, 1, 'One crossing activates weighted routing without opening water');

  game.place({ x: 0, z: 0 });
  game.rig.inv = Infinity;
  const enemies = [-.3, .3].map(x => {
    const enemy = game.enemy('normal', { x, z: -33 });
    enemy.stride = .90;
    return enemy;
  });

  assert.ok(until(game, 18, () => enemies.every(e => e.hp > 0 && distance(e, game.rig) < 5)),
    `Both pursuers should close on the rig without stalling against one another: ${enemies.map(position).join(', ')}`);
});

test('a visible Shear swims from the exterior ocean onto the shelf', () => {
  const game = harness();
  game.place({ x: 60, z: 0 });
  game.rig.inv = Infinity;
  game.run(`
    combatStartWave(4);
    combat.bossSchedule[0] = ['shear'];
    combat.spawn = Infinity;
    flatsSpawnView = () => Object.assign(() => true, { bossVisible: () => true });
  `);
  const start = { x: 64, z: 0 };
  const shear = game.boss(start);
  const inWater = game.run('iceInWater');
  assert.equal(inWater(shear), true, 'Ocean outside the shelf counts as water');

  const dry = harness();
  const dryStart = { x: 8, z: 0 };
  const dryShear = dry.boss(dryStart);
  dry.wait(.25);
  game.wait(.25);
  assert.ok(shear.x < start.x, 'A nearby visible boss swims toward the shelf instead of stopping');
  assert.ok(distance(shear, start) < distance(dryShear, dryStart), 'Swimming is slower than walking on ice');
  assert.ok(inWater(shear), 'The speed comparison happens before reaching the shelf');

  const beforeTell = { x: shear.x, z: shear.z };
  game.run('combatBossTell(sim.enemies[0])');
  assert.ok(game.sim.strikes.some(strike => strike.owner === shear), 'The Shear has an authored attack warning');
  game.step();
  assert.equal(distance(shear, beforeTell), 0, 'The attack still holds the boss in place in water');
  shear.bossReady = Infinity;

  assert.ok(game.until(10, () => shear.hp > 0 && shear.x <= game.sim.site.halfX && !inWater(shear)),
    `The Shear should finish swimming onto the shelf alive, not stall at ${position(shear)}`);
});
