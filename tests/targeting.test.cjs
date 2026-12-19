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

const deliveryKits = { gravity: 0, rail: 1, bank: 2, mortar: 3, orbital: 4, drones: 5, fire: 1 };

function fire(mode, enemies, {
  weapon = 'rail', angle = 0, dashAngle = null, cryo = false, coveredPool = null, activeProtocol = 'none',
  site = 'range', origin = [0, 0], payload = cryo ? 'cryo' : 'pool',
  readyDelivery = weapon !== 'fire', readyPayload = weapon === 'fire' || payload === 'cryo',
  protocolShot = null,
} = {}) {
  const effects = [];
  const context = vm.createContext({
    score: 0, shake: 0, kit: deliveryKits[weapon], _seed: 1,
    enemies, angle, dashAngle, coveredPool, activeProtocol, site, origin, readyDelivery, readyPayload, protocolShot,
    targetingMode: () => mode,
    payloadMode: () => payload,
    reactionMode: () => 'blast',
    usesCryo: () => payload === 'cryo',
    usesTrail: () => false,
    usesArc: () => false,
    usesShards: () => false,
    fx(kind, x, z, _size, endX, endZ) {
      effects.push({ kind, x, z, endX, endZ });
    },
    sound() {},
    noise() {},
  });
  const run = code => vm.runInContext(code, context);
  const snapshot = expression => JSON.parse(run(`JSON.stringify(${expression})`));
  run(rules);
  run(`
    resetCombat(site);
    [sim.p.x, sim.p.z] = origin;
    sim.p.angle = angle;
    sim.enemies.push(...enemies);
    if (dashAngle !== null) Object.assign(combat, { dash: 0.1, dashAngle });
    if (coveredPool) combatZone('fire', ...coveredPool, 2, 2);
    if (!readyDelivery) combat.special = Infinity;
    if (!readyPayload) combat.fire = Infinity;
    if (protocolShot) combatProtocolFire(protocolShot, sim.p);
    else combatWeapons(1 / 60);
  `);
  return {
    effects,
    beams: effects.filter(e => e.kind === 'beam').map(e => [e.endX - e.x, e.endZ - e.z]),
    shardTargets: effects.filter(e => e.kind === 'shard').map(e => [e.endX, e.endZ]),
    zones: snapshot('sim.zones'),
    strikes: snapshot('sim.strikes.map(({ kind, x, z }) => ({ kind, x, z }))'),
    landStrikes() {
      run('sim.time += 2; combatStepOrdnance();');
    },
  };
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

// The first Narrows ridge occupies x=7..12, z=-10..10.
const narrows = { site: 'narrows', origin: [6, 0] };
const directPriorities = [
  { mode: 'proximity' },
  { mode: 'crowd', neighbor: true },
  { mode: 'threat', hidden: { charger: true, phase: 'tell' } },
  { mode: 'rear', options: { angle: -Math.PI / 2 } },
  { mode: 'predictive', hidden: { vx: -3 } },
  { mode: 'weakest', hidden: { hp: 5 } },
  { mode: 'strongest', hidden: { hp: 20 } },
  { mode: 'chain', neighbor: true },
  { mode: 'weakest', options: { activeProtocol: 'surveyor' }, hidden: { bossAux: 'turret', hp: 20 } },
];

for (const { mode, options, hidden, neighbor } of directPriorities) {
  const priority = options?.activeProtocol === 'surveyor' ? 'Priority Survey' : mode;
  test(`Narrows: ${priority} rail aims at a visible fallback and holds when only occluded enemies remain`, () => {
    const behindRidge = () => [enemy(13, 0, hidden), ...(neighbor ? [enemy(13, 1)] : [])];
    const control = fire(mode, [...behindRidge(), enemy(3, 8)], { ...options, origin: narrows.origin });
    assertRailDirection(control, 1, 0);

    const occluded = behindRidge();
    const clear = enemy(3, 8);
    const shot = fire(mode, [...occluded, clear], { ...options, ...narrows });
    assertRailDirection(shot, -3, 8);
    assert.ok(clear.hp < 10, 'Expected the visible target to take damage');
    assert.equal(occluded[0].hp, hidden?.hp ?? 10);

    const blocked = fire(mode, behindRidge(), { ...options, ...narrows });
    assert.deepEqual(blocked.effects, [], 'An occluded-only formation should not trigger a shot');
  });
}

for (const [start, near, far, face] of [[0, 6, 13, 7], [18, 13, 6, 12]]) {
  test(`Narrows: a rail shot from x=${start} stops its damage and beam at the near ridge face`, () => {
    const inFront = enemy(near, 0);
    const behind = enemy(far, 0);
    const shot = fire('proximity', [inFront, behind], { site: 'narrows', origin: [start, 0] });
    assertRailDirection(shot, near - start, 0);
    assert.ok(inFront.hp < 10);
    assert.equal(behind.hp, 10, 'Rail must not pierce rock to damage an enemy');
    assert.ok(Math.abs(start + shot.beams[0][0] - face) < 0.05, 'The beam should visibly end at the ridge face');
  });
}

for (const z of [-13, 13]) {
  test(`Narrows: rail can fire along the open route around the ridge at z=${z}`, () => {
    const target = enemy(13, z);
    const shot = fire('proximity', [target], { site: 'narrows', origin: [6, z] });
    assertRailDirection(shot, 1, 0);
    assert.ok(target.hp < 10);
  });
}

test('Narrows: Twin Cut cannot damage beyond its clipped blade, but the sister blade still hits', () => {
  const blocked = enemy(6.5, 5);
  const visible = enemy(4.8, 5);
  const shot = fire('proximity', [blocked, visible], {
    site: 'narrows', origin: [5.95, 12], angle: Math.PI, protocolShot: 'shear',
  });
  const blades = shot.effects.filter(e => e.kind === 'research-beam').sort((a, b) => a.x - b.x);
  assert.equal(blades.length, 2);
  const [clearBlade, clippedBlade] = blades;
  assert.ok(clearBlade.endZ < visible.z, 'The sister blade extends past its target');
  assert.ok(Math.abs(clippedBlade.x - 7.1) < 0.05 && Math.abs(clippedBlade.endZ - 10) < 0.05,
    'The ridge-facing blade ends at the ridge tip');
  assert.ok(visible.hp < 10, 'The unobstructed blade damages its target');
  // The diagonal to this enemy clears the tip, but the blade itself has already stopped.
  assert.equal(blocked.hp, 10, 'No damage beyond the clipped blade');
});

for (const site of ['range', 'flats']) {
  test(`${site}: Narrows ridge coordinates still leave rail targeting and piercing unobstructed`, () => {
    const nearer = enemy(6, 0);
    const farther = enemy(13, 0, { charger: true, phase: 'tell' });
    const shot = fire('threat', [nearer, farther], { site });
    assertRailDirection(shot, 1, 0);
    assert.ok(shot.beams[0][0] > farther.x);
    assert.ok(nearer.hp < 10 && farther.hp < 10);
  });
}

test('Narrows: Cryo Fan ignores an occluded charger and chills a visible fallback', () => {
  const behind = enemy(13, 0, { charger: true, phase: 'tell' });
  const clear = enemy(3, 8);
  const options = { ...narrows, payload: 'cryo', readyDelivery: false };
  const blocked = fire('threat', [behind], options);
  assert.deepEqual(blocked.effects, [], 'Cryo should hold when it has no visible target');

  const shot = fire('threat', [behind, clear], options);
  assert.ok(shot.effects.some(e => e.kind === 'frost'));
  assert.ok(clear.chill > 0 && clear.hp < 10);
  assert.equal(behind.chill, 0);
  assert.equal(behind.hp, 10);
});

test('Narrows: Cryo Fan does not hit an occluded bystander inside the cone near a ridge tip', () => {
  const clear = enemy(13, 12);
  const behind = enemy(13, 8.5);
  fire('proximity', [clear, behind], { site: 'narrows', origin: [6, 12], payload: 'cryo', readyDelivery: false });
  assert.ok(clear.chill > 0 && clear.hp < 10);
  assert.equal(behind.chill, 0);
  assert.equal(behind.hp, 10);
});

for (const [name, options, effect] of [
  ['Bank Shot', { weapon: 'bank' }, 'shard'],
  ['Charge', { payload: 'charge', readyPayload: true, readyDelivery: false }, 'arc'],
]) {
  test(`Narrows: ${name} skips a blocked hop and continues to a visible contact`, () => {
    const first = enemy(6, 8, { charger: true, phase: 'tell' });
    const blocked = enemy(8, 10.5);
    const next = enemy(3, 11);
    const shot = fire('threat', [first, blocked, next], { site: 'narrows', origin: [3, 7], ...options });
    const hops = shot.effects.filter(e => e.kind === effect).map(e => [e.x, e.z, e.endX, e.endZ]);
    assert.deepEqual(hops, [[3, 7, 6, 8], [6, 8, 3, 11]]);
    assert.ok(first.hp < 10 && next.hp < 10);
    assert.equal(blocked.hp, 10);
  });
}

test('Narrows: drones hold if the ridge blocks their shot and select a visible fallback', () => {
  const behind = enemy(13, 0, { charger: true, phase: 'tell' });
  const clear = enemy(3, 8);
  const options = { ...narrows, origin: [4, 0], weapon: 'drones' };
  assert.deepEqual(fire('threat', [behind], options).effects, []);
  const shot = fire('threat', [behind, clear], options);
  assert.deepEqual(shot.shardTargets, [[3, 8]]);
  assert.ok(clear.hp < 10);
  assert.equal(behind.hp, 10);
});

test('Narrows: a drone can shoot around a ridge tip that blocks the rig itself', () => {
  const origin = [4.5, 13];
  const target = enemy(15, 8.6);
  const options = { site: 'narrows', origin };
  assert.deepEqual(fire('proximity', [target], options).effects, [], 'The same target is occluded from the rig');
  const shot = fire('proximity', [target], { ...options, weapon: 'drones' });
  assert.deepEqual(shot.shardTargets, [[15, 8.6]]);
  assert.ok(shot.effects.find(e => e.kind === 'shard').x > origin[0], 'Expected the shot from the flank drone');
  assert.ok(target.hp < 10);
});

const directPayloads = [
  ['pool', 'beam', e => e.burn > 0],
  ['cryo', 'frost', e => e.chill > 0],
  ['acid', 'acid-shot', e => e.acidUntil > 0],
  ['charge', 'arc', e => e.chargeUntil > 0],
  ['unstable', 'fuse-shot', e => Boolean(e.fuse)],
];

for (const [payload, effect, marked] of directPayloads.filter(([payload]) => payload !== 'cryo')) {
  test(`Narrows: ${payload} holds with no clear shot and retargets to a visible enemy`, () => {
    const behind = enemy(13, 0, { charger: true, phase: 'tell' });
    const clear = enemy(3, 8);
    const options = { ...narrows, payload, readyDelivery: false, readyPayload: true };
    const blocked = fire('threat', [behind], options);
    assert.deepEqual(blocked.effects, []);
    assert.deepEqual(blocked.zones, []);
    assert.deepEqual(blocked.strikes, []);

    const shot = fire('threat', [behind, clear], options);
    assert.ok(shot.effects.some(e => e.kind === effect && e.endX === clear.x && e.endZ === clear.z));
    assert.ok(marked(clear) && clear.hp < 10);
    assert.ok(!marked(behind));
    assert.equal(behind.hp, 10);
  });
}

for (const weapon of ['mortar', 'orbital']) {
  for (const [payload, effect, marked] of directPayloads) {
    test(`Narrows: ${weapon} hits across the ridge without enabling its paired ${payload} attack`, () => {
      const target = enemy(13, 0, { charger: true, phase: 'tell' });
      const shot = fire('threat', [target], { ...narrows, weapon, payload, readyPayload: true });
      assert.ok(shot.strikes.some(s => s.kind === weapon && s.x === target.x && s.z === target.z));
      assert.ok(shot.strikes.every(s => s.kind === weapon), 'Only the indirect delivery can launch');
      assert.deepEqual(shot.zones, []);
      assert.ok(!shot.effects.some(e => e.kind === effect));
      assert.ok(!marked(target));
      assert.equal(target.hp, 10, 'The indirect shot has not landed yet');

      shot.landStrikes();
      assert.ok(shot.effects.some(e => e.kind === weapon));
      assert.ok(target.hp < 10, 'The indirect impact must damage the occluded target');
    });
  }
}
