const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
const from = source.indexOf('const combatWaves');
const to = source.indexOf('const fieldMaxHP', from);
assert.ok(from >= 0 && to > from, 'Expected the standalone combat rules in index.html');
const rules = new vm.Script(source.slice(from, to));
const dt = 1 / 60;
const legacyEdge = { x: 16, z: 9 };

function harness({ kit = 1, mode = 'proximity', random } = {}) {
  let held, pressed, entropy = 37;
  const results = [];
  const context = vm.createContext({
    kit, score: 0, shake: 0, activeProtocol: 'none', dt,
    random: random ?? (() => {
      entropy = (Math.imul(entropy, 1664525) + 1013904223) >>> 0;
      return entropy / 2 ** 32;
    }),
    isHeld: action => action === held,
    wasPressed: action => action === 'action' && pressed,
    targetingMode: () => mode,
    payloadMode: () => 'pool',
    reactionMode: () => 'blast',
    usesCryo: () => false,
    usesTrail: () => false,
    usesArc: () => false,
    usesShards: () => false,
    fx() {},
    sound() {},
    noise() {},
    finish: won => results.push(won),
  });
  rules.runInContext(context);
  const run = code => vm.runInContext(code, context);
  const value = code => JSON.parse(run(`JSON.stringify(${code})`));
  const position = () => value('({ x: sim.p.x, z: sim.p.z })');
  const place = run('(x, z) => Object.assign(sim.p, { x, z })');
  const reset = run('site => site === undefined ? resetCombat() : resetCombat(site)');
  const move = run('(frames = 1) => { for (let i = 0; i < frames; i++) combatMovePlayer(dt); }');
  const settle = run(`axis => {
    for (let i = 0; i < 60 * 120; i++) {
      const before = sim.p[axis];
      combatMovePlayer(dt);
      if (sim.p[axis] === before) return before;
    }
    throw new Error('Walking never reached a map edge');
  }`);
  return {
    run, value, position, place, reset, results,
    walk(direction, frames) {
      held = direction;
      move(frames);
      return position();
    },
    dashRight() {
      held = 'right';
      pressed = true;
      move();
      pressed = false;
      held = undefined;
      move(30);
      return value('({ x: sim.p.x, z: sim.p.z, cooldown: sim.p.dashCD })');
    },
    corner(horizontal, vertical) {
      held = horizontal;
      settle('x');
      held = vertical;
      settle('z');
      return position();
    },
  };
}

function flatsBounds(game) {
  game.reset('flats');
  const max = game.corner('right', 'down');
  const min = game.corner('left', 'up');
  assert.ok(max.x > legacyEdge.x && max.z > legacyEdge.z, 'Reach beyond the old positive edges');
  assert.ok(min.x < -legacyEdge.x && min.z < -legacyEdge.z, 'Reach beyond the old negative edges');
  return { min, max };
}

test('Relay Flats extends traversal on both axes and clamps continued movement at the corners', () => {
  const game = harness();
  const { min, max } = flatsBounds(game);
  assert.deepEqual(game.walk('left', 60), min);
  assert.deepEqual(game.walk('up', 60), min);
  assert.deepEqual(game.corner('right', 'down'), max);
  assert.deepEqual(game.walk('right', 60), max);
  assert.deepEqual(game.walk('down', 60), max);
});

test('Relay Flats spawns bounded, safe local packs away from the origin and at opposite corners', () => {
  const game = harness();
  const { min, max } = flatsBounds(game);
  const interior = { x: (max.x + legacyEdge.x) / 2, z: (max.z + legacyEdge.z) / 2 };
  // Allow a full legacy arena width for local reinforcements, without fixing a spawn ring.
  const localDistance = 2 * legacyEdge.x;
  game.run('sim.time = 12;');
  for (const point of [interior, min, max]) {
    game.place(point.x, point.z);
    for (let trial = 0; trial < 12; trial++) {
      game.run('sim.enemies.length = 0; combatSpawn(combatWaves[2]);');
      const enemies = game.value('sim.enemies');
      assert.ok(enemies.length > 0, 'Reinforcements must spawn at every location');
      for (const { x, z } of enemies) {
        const distance = Math.hypot(x - point.x, z - point.z);
        assert.ok(x >= min.x && x <= max.x && z >= min.z && z <= max.z,
          `Spawn (${x}, ${z}) must be inside the playable map`);
        assert.ok(distance >= 7 - 1e-8 && distance <= localDistance,
          `Spawn distance ${distance} must be safe and local at (${point.x}, ${point.z})`);
      }
    }
  }
  game.run('for (let i = 0; i < 100; i++) combatSpawn(combatWaves[2]);');
  assert.ok(game.run('sim.enemies.length <= 100'), 'Maintain the existing live enemy cap');
});

test('an enemy spawned in the Flats can approach the player outside the old arena', () => {
  const game = harness();
  const { max } = flatsBounds(game);
  game.place(max.x, max.z);
  const enemy = game.run(`
    combatSpawn(combatWaves[0]);
    sim.enemies.find(e => Math.abs(e.x) > ${legacyEdge.x} || Math.abs(e.z) > ${legacyEdge.z});
  `);
  assert.ok(enemy, 'Expected a local enemy beyond the old edges');
  const distance = () => Math.hypot(enemy.x - max.x, enemy.z - max.z);
  const before = distance();
  const approach = game.run('() => combatMoveEnemies(dt, combatWaves[0])');
  // Stop just outside collision range; this tests pursuit without weapon or player damage.
  for (let i = 0; i < 60 * 20 && distance() > 2; i++) approach();
  assert.ok(game.run('enemy => sim.enemies.includes(enemy)')(enemy) && distance() < before && distance() <= 2,
    `Expected a local enemy to approach the player, not stop at the old arena (${distance()})`);
  assert.ok(Math.abs(enemy.x) > legacyEdge.x || Math.abs(enemy.z) > legacyEdge.z);
});

test('predictive pools and mortar strikes aim and land beyond both old edges', () => {
  const game = harness({ kit: 3, mode: 'predictive' });
  const { max } = flatsBounds(game);
  const x = (max.x + legacyEdge.x) / 2, z = (max.z + legacyEdge.z) / 2;
  game.place(x - 3, z - 2);
  const enemy = { x, z, hp: 30, charger: false, phase: 'pursue', angle: Math.PI / 4,
    vx: Math.min(2, (max.x - x) / 2), vz: Math.min(2, (max.z - z) / 2) };
  game.run('enemy => sim.enemies.push(enemy)')(enemy);
  game.run('combatWeapons(dt);');
  for (const [list, kind] of [['zones', 'fire'], ['strikes', 'mortar']]) {
    const aim = game.value(`sim.${list}.find(e => e.kind === '${kind}') ?? null`);
    assert.ok(aim, `Expected a ${kind} attack`);
    assert.ok(aim.x > x && aim.z > z, `${kind} should lead, not snap back to the old arena`);
    assert.ok(aim.x <= max.x && aim.z <= max.z, `${kind} must stay in the playable area`);
  }
  const before = enemy.hp;
  game.run("sim.time = sim.strikes.find(e => e.kind === 'mortar').at; combatStepOrdnance();");
  assert.ok(enemy.hp < before, 'The mortar should resolve at the aimed position');
});

test('restarting the Flats resets combat; omitting the site always restores Test Range 07', () => {
  const game = harness({ random: () => 0.5 });
  game.reset('flats');
  const start = game.position();
  const flatsCorner = game.corner('right', 'down');
  game.run(`sim.p.hp--; sim.time = 12; score = 9;
    combatSpawn(combatWaves[0]); combatZone('fire', sim.p.x, sim.p.z, 2, 2);`);
  game.reset('flats');
  assert.deepEqual(game.position(), start);
  assert.deepEqual(game.value('[sim.p.hp, sim.time, score, sim.enemies.length, sim.zones.length]'),
    [6, 0, 0, 0, 0]);
  assert.deepEqual(game.corner('right', 'down'), flatsCorner);

  game.reset();
  assert.deepEqual(game.position(), { x: 0, z: 0 });
  game.run('combatSpawn(combatWaves[0]);');
  assert.deepEqual(game.value('sim.enemies.map(({ x, z }) => [x, z])'),
    [[0, -8.8], [0, -8.8], [0, -8.8]], 'The stock seeded edge spawn is unchanged');
  assert.deepEqual(game.corner('right', 'down'), legacyEdge);
  assert.deepEqual(game.corner('left', 'up'), { x: -legacyEdge.x, z: -legacyEdge.z });
});

test('Wave 3 still offers extraction, and continuing enters regular overtime', () => {
  function progression(site) {
    const game = harness();
    game.reset(site);
    game.run('combat.spawn = Infinity;');
    return [1, 2, 3, 4].map(wave => {
      // Exercise actual boundary ticks without fights between offers.
      game.run(`sim.time = ${wave * 30} - dt; stepCombat(dt);`);
      const offer = game.value('fieldOffer');
      assert.equal(offer?.wave, wave);
      assert.equal(offer.canExtract, wave >= 3);
      assert.equal(offer.choices.length, wave <= 3 ? 3 : 0);
      if (wave < 4) {
        if (wave < 3) assert.equal(game.run("resolveOffer('extract')"), false);
        assert.equal(game.run("resolveOffer('skip')"), true);
        assert.equal(game.run('combat.wave'), wave);
        return { offer, tuning: game.value('combat.tuning') };
      }
      assert.equal(game.run("resolveOffer('extract')"), true);
      assert.deepEqual(game.results, [true]);
      return { offer };
    });
  }
  assert.deepEqual(progression('flats'), progression());
});

test('the first Relay Flats pad briefly boosts rightward travel, not reverse travel or dash', () => {
  const legacy = harness();
  legacy.reset();
  legacy.place(3, 0);
  const normalStep = legacy.walk('right').x - 3;
  const flats = harness();
  flats.reset('flats');
  flats.place(3, 0);
  let x = 3, boosted = false, normalAfterBoost = false;
  for (let i = 0; i < 100 && x < 12; i++) {
    const next = flats.walk('right').x;
    if (next - x > normalStep + 1e-8 && next >= 5 && x <= 7) boosted = true;
    else if (boosted && x > 6 && Math.abs(next - x - normalStep) < 1e-8) normalAfterBoost = true;
    x = next;
  }
  assert.ok(x > 6 && boosted && normalAfterBoost, 'Crossing the pad at (6, 0) gives a temporary speedup');

  flats.reset('flats');
  flats.place(9, 0);
  x = 9;
  for (let i = 0; i < 100 && x > 3; i++) {
    const next = flats.walk('left').x;
    assert.ok(Math.abs(x - next - normalStep) < 1e-8, 'Reverse crossing should walk at normal speed');
    x = next;
  }
  assert.ok(x <= 3, 'Complete the reverse crossing');

  legacy.reset();
  flats.reset('flats');
  for (const game of [legacy, flats]) game.place(6, 0);
  const baseline = legacy.dashRight();
  assert.ok(baseline.x > 6 && baseline.cooldown > 0, 'The fixture must perform a dash');
  assert.deepEqual(flats.dashRight(), baseline, 'The pad does not change dash travel or cooldown');
});
