const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
const from = source.indexOf('const combatWaves');
const to = source.indexOf('const fieldMaxHP', from);
assert.ok(from >= 0 && to > from, 'Expected the standalone combat rules in index.html');
const rules = source.slice(from, to);

function enemy(x, z, options = {}) {
  return {
    x, z, hp: 10, charger: false, burn: 0, chill: 0, angle: 0,
    phase: 'pursue', vx: 0, vz: 0, ...options,
  };
}

function fire(mode, enemies, {
  weapon = 'rail', angle = 0, dashAngle = null, cryo = false, coveredPool = null, activeProtocol = 'none',
} = {}) {
  const beams = [];
  const shardTargets = [];
  const context = vm.createContext({
    score: 0, shake: 0, kit: weapon === 'gravity' ? 0 : weapon === 'bank' ? 2 : 1,
    enemies, angle, dashAngle, weapon, coveredPool, activeProtocol,
    targetingMode: () => mode,
    payloadMode: () => cryo ? 'cryo' : 'pool',
    reactionMode: () => 'blast',
    usesCryo: () => cryo,
    usesTrail: () => false,
    usesArc: () => false,
    usesShards: () => false,
    fx(kind, x, z, _size, endX, endZ) {
      if (kind === 'beam') beams.push([endX - x, endZ - z]);
      if (kind === 'shard') shardTargets.push([endX, endZ]);
    },
    sound() {},
  });
  const run = code => vm.runInContext(code, context);
  run(rules);
  run(`
    resetCombat();
    sim.p.angle = angle;
    sim.enemies.push(...enemies);
    if (dashAngle !== null) Object.assign(combat, { dash: 0.1, dashAngle });
    if (coveredPool) combatZone('fire', ...coveredPool, 2, 2);
    if (weapon === 'fire') combat.special = 1;
    else if (!usesCryo()) combat.fire = 1;
    combatWeapons(1 / 60);
  `);
  return { beams, shardTargets, zones: JSON.parse(run('JSON.stringify(sim.zones)')) };
}

function assertRailDirection(result, x, z) {
  assert.equal(result.beams.length, 1, 'Expected one rail shot');
  const [dx, dz] = result.beams[0];
  const alignment = (dx * x + dz * z) / (Math.hypot(dx, dz) * Math.hypot(x, z));
  assert.ok(alignment > 1 - 1e-9, `Expected beam [${dx}, ${dz}] to point along [${x}, ${z}]`);
}

function onlyZone(result, kind) {
  assert.equal(result.zones.length, 1, `Expected one ${kind} zone`);
  const [zone] = result.zones;
  assert.equal(zone.kind, kind);
  return zone;
}

function cluster() {
  return [7, 7.5, 8, 8.5, 9].map(z => enemy(0, z));
}

test('proximity keeps the rail on the closest enemy, even with a crowd and a charger nearby', () => {
  const enemies = [enemy(0, -5, { charger: true }), ...cluster(), enemy(3, 0)];
  assertRailDirection(fire('proximity', enemies), 1, 0);
});

test('proximity keeps the gravity well on a dense pack rather than an isolated nearer enemy', () => {
  const pack = cluster();
  const well = onlyZone(fire('proximity', [enemy(3, 0), ...pack], { weapon: 'gravity' }), 'gravity');
  assert.ok(pack.some(e => well.x === e.x && well.z === e.z), 'Expected the well on the pack');
});

test('crowd shoots into the densest cluster instead of at a nearer isolated enemy', () => {
  assertRailDirection(fire('crowd', [enemy(3, 0), ...cluster()]), 0, 1);
});

test('threat shoots at a charger before a nearer ordinary enemy', () => {
  const enemies = [enemy(3, 0), enemy(0, 6, { charger: true, phase: 'tell' })];
  assertRailDirection(fire('threat', enemies), 0, 1);
});

test('Threat Assessment keeps a charging or winding-up charger ahead of a nearer boss', () => {
  for (const phase of ['tell', 'charge']) {
    const enemies = [
      enemy(-4, 0, { bossId: 'shear' }),
      enemy(2, 0),
      enemy(0, -5, { charger: true }),
      enemy(0, 6, { charger: true, phase }),
    ];
    assertRailDirection(fire('threat', enemies), 0, 1);
  }
});

test('Priority Survey overrides fitted targeting and picks the nearest enemy in the highest priority group', () => {
  const formation = () => [
    enemy(2, 0, { hp: 1 }),
    enemy(0, -3, { mutations: ['armored'] }),
    enemy(-4, 0, { kind: 'shepherd' }),
    enemy(0, 6, { bossAux: 'turret' }),
    enemy(-8, 0, { bossAux: 'pylon' }),
  ];
  assertRailDirection(fire('weakest', formation()), 1, 0);

  const survey = { activeProtocol: 'surveyor' };
  assertRailDirection(fire('weakest', formation(), survey), 0, 1);
  assertRailDirection(fire('weakest', formation().slice(0, 3), survey), -1, 0);
  assertRailDirection(fire('weakest', formation().slice(0, 2), survey), 0, -1);
  assertRailDirection(fire('weakest', formation().slice(0, 1), survey), 1, 0);
});

test('rear aims behind the last movement direction even when an enemy in front is nearer', () => {
  const enemies = () => [enemy(3, 0), enemy(0, -4), enemy(-6, 0)];
  assertRailDirection(fire('rear', enemies(), { angle: Math.PI / 2 }), -1, 0);
  assertRailDirection(fire('rear', enemies(), { angle: -Math.PI / 2 }), 1, 0);
});

test('Rear Guard uses the locked dash heading when movement input reverses', () => {
  const enemies = [enemy(3, 0), enemy(-6, 0)];
  const result = fire('rear', enemies, { angle: -Math.PI / 2, dashAngle: Math.PI / 2 });
  assertRailDirection(result, -1, 0);
});

test('Bank Shot uses the targeting mode for the initial contact, then bounces to the nearest enemy', () => {
  const enemies = [enemy(3, 0), enemy(0, 5, { charger: true }), enemy(0, 6), enemy(0, 8, { charger: true })];
  const { shardTargets } = fire('threat', enemies, { weapon: 'bank' });
  assert.deepEqual(shardTargets.slice(0, 2), [[0, 5], [0, 6]]);
});

test('Cryo Fan acquires a nearer target when the preferred rail target is outside fan range', () => {
  const near = enemy(4, 0);
  const far = enemy(-13, 0, { charger: true });
  const result = fire('threat', [near, far], { cryo: true });
  assertRailDirection(result, -1, 0);
  assert.ok(near.chill > 0, 'Expected Cryo Fan to chill the in-range enemy');
  assert.equal(far.chill, 0);
});

test('projected fire skips a covered preferred target and lays a pool on an uncovered enemy', () => {
  const enemies = () => [enemy(0, 6, { charger: true }), enemy(4, 0)];
  const shot = fire('threat', enemies(), { weapon: 'fire' });
  assert.deepEqual(shot.beams, [[0, 6]]);

  const retarget = fire('threat', enemies(), { weapon: 'fire', coveredPool: [0, 6] });
  assert.deepEqual(retarget.beams, [[4, 0]]);
  assert.deepEqual(retarget.zones.map(({ kind, x, z }) => [kind, x, z]),
    [['fire', 0, 6], ['fire', 4, 0]]);
});

test('predictive prioritizes a farther approaching enemy, but not when it moves away', () => {
  const enemies = vz => [
    enemy(4, 0, { phase: 'rest' }),
    enemy(0, 4.25, { vz, angle: vz < 0 ? Math.PI : 0 }),
  ];
  assertRailDirection(fire('predictive', enemies(-3)), 0, 1);
  assertRailDirection(fire('predictive', enemies(3)), 1, 0);
});

for (const weapon of ['fire', 'gravity']) {
  test(`predictive leads a moving enemy when placing a ${weapon} zone`, () => {
    const moving = { x: 0, z: 5, vx: 2, vz: -2, angle: 3 * Math.PI / 4 };
    const place = mode => onlyZone(fire(mode, [enemy(moving.x, moving.z, moving)], { weapon }), weapon);
    const current = place('proximity');
    assert.deepEqual([current.x, current.z], [moving.x, moving.z]);
    const lead = place('predictive');
    assert.ok(
      (lead.x - moving.x) * moving.vx + (lead.z - moving.z) * moving.vz > 0,
      'Expected the zone to be placed ahead of the target along its velocity',
    );
  });
}

function invalidChargers() {
  return [enemy(1, 0, { charger: true, hp: 0 }), enemy(-16, -8, { charger: true })];
}

test('threat falls back to a living in-range enemy when preferred chargers are dead or too far', () => {
  assertRailDirection(fire('threat', [...invalidChargers(), enemy(0, 5)]), 0, 1);
});

test('threat holds fire if only dead or out-of-range enemies remain', () => {
  assert.equal(fire('threat', invalidChargers()).beams.length, 0);
});
