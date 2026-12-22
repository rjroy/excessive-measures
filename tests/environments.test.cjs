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
const flatsViews = [
  { width: 1920, height: 800, distance: 28, offset: 48 },
  { width: 480, height: 840, distance: 59, offset: 72 },
];

function flatsView({ width, height, distance, offset }, follow) {
  const sin = Math.sin(1.39), cos = Math.cos(1.39);
  const fov = Math.tan(50 * Math.PI / 360);
  return (x, z) => {
    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
    // Padded charger envelope, projected against the whole canvas, including under the HUD.
    for (const dx of [-2, 2]) for (const dz of [-2, 2]) for (const y of [0, 1.8]) {
      const localZ = z + dz - follow.z, localY = y - 1.2;
      const depth = distance - localY * sin - localZ * cos;
      const sx = (x + dx - follow.x) / (depth * fov * width / height);
      const sy = (localY * cos - localZ * sin) / (depth * fov) - 2 * offset / height;
      left = Math.min(left, sx);
      right = Math.max(right, sx);
      bottom = Math.min(bottom, sy);
      top = Math.max(top, sy);
    }
    return left <= 1 && right >= -1 && bottom <= 1 && top >= -1;
  };
}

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
  const run = (code, options) => vm.runInContext(code, context, options);
  const value = code => JSON.parse(run(`JSON.stringify(${code})`));
  const position = () => value('({ x: sim.p.x, z: sim.p.z })');
  const place = run('(x, z) => Object.assign(sim.p, { x, z })');
  const reset = run('site => site === undefined ? resetCombat() : resetCombat(site)');
  const spawn = run('(isOnscreen, wave = 0) => combatSpawn(combatWaves[wave], isOnscreen)');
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
    run, value, position, place, reset, spawn, results,
    walk(direction, frames) {
      held = direction;
      move(frames);
      return position();
    },
    release() {
      held = undefined;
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
  assert.deepEqual(min, { x: -60, z: -42 }, 'The enemy approach area does not extend the player battlefield');
  assert.deepEqual(max, { x: 60, z: 42 }, 'The enemy approach area does not extend the player battlefield');
  assert.deepEqual(game.walk('left', 60), min);
  assert.deepEqual(game.walk('up', 60), min);
  assert.deepEqual(game.corner('right', 'down'), max);
  assert.deepEqual(game.walk('right', 60), max);
  assert.deepEqual(game.walk('down', 60), max);
  const dash = game.dashRight();
  assert.deepEqual({ x: dash.x, z: dash.z }, max, 'Dashing does not bypass the player wall');
});

function followedFlatsView(view, { x, z }, { min, max }) {
  const clamp = (value, low, high) => Math.max(low + 3, Math.min(high - 3, value));
  return flatsView(view, { x: clamp(x, min.x, max.x), z: clamp(z, min.z, max.z) });
}

function outsideDistance({ x, z }, { min, max }) {
  return Math.max(min.x - x, x - max.x, min.z - z, z - max.z);
}

for (const view of flatsViews) {
  test(`Relay Flats spawns safe local packs offscreen and flanks every corner at ${view.width}×${view.height}`, () => {
    const game = harness();
    const bounds = flatsBounds(game);
    const { min, max } = bounds;
    const interior = { x: (max.x + legacyEdge.x) / 2, z: (max.z + legacyEdge.z) / 2 };
    const corners = [min, { x: min.x, z: max.z }, { x: max.x, z: min.z }, max];
    // These views all leave an offscreen route within a full legacy arena width.
    const localDistance = 2 * legacyEdge.x;
    game.run('sim.time = 12;');
    const positions = [{ x: 0, z: 0 }, interior, { x: max.x, z: 0 }, { x: 0, z: min.z }, ...corners];
    for (const point of positions) {
      game.place(point.x, point.z);
      const isOnscreen = followedFlatsView(view, point, bounds);
      assert.ok(isOnscreen(point.x, point.z), 'The fixture must keep the player onscreen');
      let xFlanks = 0, zFlanks = 0;
      for (let trial = 0; trial < 12; trial++) {
        game.run('sim.enemies.length = 0;');
        game.spawn(isOnscreen, 2);
        const enemies = game.value('sim.enemies');
        assert.ok(enemies.length > 0, `Expected local reinforcements at (${point.x}, ${point.z})`);
        for (const { x, z } of enemies) {
          const distance = Math.hypot(x - point.x, z - point.z);
          assert.ok(distance >= 7 - 1e-8 && distance <= localDistance,
            `Spawn distance ${distance} must be safe and local at (${point.x}, ${point.z})`);
          assert.ok(!isOnscreen(x, z), `Spawn (${x}, ${z}) intersects the canvas at (${point.x}, ${point.z})`);
        }
        if (corners.includes(point)) {
          // Distinct approach lanes: one diagonal pack cannot count for both sides.
          const approaches = enemies.map(({ x, z }) => ({
            x: (x - point.x) * Math.sign(point.x), z: (z - point.z) * Math.sign(point.z),
          }));
          if (approaches.some(({ x, z }) => x > Math.max(0, z) + 2)) xFlanks++;
          if (approaches.some(({ x, z }) => z > Math.max(0, x) + 2)) zFlanks++;
        }
      }
      if (corners.includes(point)) {
        assert.ok(xFlanks >= 2 && zFlanks >= 2,
          `Corner (${point.x}, ${point.z}) needs repeat approaches from behind both walls; got ${xFlanks} x and ${zFlanks} z packs`);
      }
    }
    const isOnscreen = followedFlatsView(view, max, bounds);
    for (let i = 0; i < 100; i++) game.spawn(isOnscreen, 2);
    assert.ok(game.run('sim.enemies.length <= 100'), 'Maintain the existing live enemy cap');
  });
}

test('Relay Flats replaces only offscreen enemies at capacity and adds only offscreen reinforcements', () => {
  const game = harness();
  game.reset('flats');
  const isOnscreen = flatsView(flatsViews[1], game.position());
  const visibleFar = { x: 0, z: -33, hp: 1 };
  const visibleAtCap = { x: 0, z: -25, hp: 1 };
  const hiddenAtCap = { x: 26, z: 0, hp: 1 };
  const armed = { x: -36, z: 0, hp: 1, fuse: {} };
  assert.ok(isOnscreen(visibleFar.x, visibleFar.z) && isOnscreen(visibleAtCap.x, visibleAtCap.z));
  assert.ok(!isOnscreen(hiddenAtCap.x, hiddenAtCap.z) && !isOnscreen(armed.x, armed.z));
  const initial = [visibleFar, visibleAtCap, hiddenAtCap, armed,
    ...Array.from({ length: 96 }, () => ({ x: 3, z: 2, hp: 1 }))];
  game.run('enemies => sim.enemies.push(...enemies)')(initial);
  game.spawn(isOnscreen, 2);
  const after = game.run('sim.enemies');
  assert.ok(after.length <= 100, 'Reinforcements must respect the live enemy cap');
  for (const enemy of initial) {
    if (enemy !== hiddenAtCap) assert.ok(after.includes(enemy), 'Do not recycle visible or armed enemies');
  }
  assert.ok(!after.includes(hiddenAtCap), 'An eligible offscreen enemy can make room for reinforcements');
  const added = after.filter(enemy => !initial.includes(enemy));
  assert.ok(added.length > 0, 'A recyclable slot should let at least one reinforcement spawn');
  assert.ok(added.every(({ x, z }) => !isOnscreen(x, z)), 'A replacement must enter from outside the canvas');
  assert.equal(game.run('score'), 0, 'Recycling does not count as a defeat');
});

test('Relay Flats uses outside approaches when the whole battlefield is visible', () => {
  const game = harness();
  const bounds = flatsBounds(game);
  const { min, max } = bounds;
  game.place(0, 0);
  const isOnscreen = flatsView({ width: 1280, height: 800, distance: 118, offset: 0 }, game.position());
  for (const x of [min.x, max.x]) for (const z of [min.z, max.z]) {
    assert.ok(isOnscreen(x, z), 'All four playable corners must be visible in this fixture');
  }
  for (let trial = 0; trial < 4; trial++) {
    game.run('sim.enemies.length = 0;');
    game.spawn(isOnscreen, 2);
    const enemies = game.value('sim.enemies');
    assert.ok(enemies.length > 0, 'A finite view of the whole battlefield must not stall reinforcements');
    for (const enemy of enemies) {
      assert.ok(outsideDistance(enemy, bounds) > 0 && !isOnscreen(enemy.x, enemy.z),
        'Spawn beyond both the player boundary and the canvas');
      // This view needs more than 32 units from center, but not a remote spawn.
      assert.ok(Math.hypot(enemy.x, enemy.z) <= 80, 'Use an approach near the battlefield');
    }
  }
});

test('Relay Flats bounds its search and never spawns visibly when every candidate is visible', () => {
  const game = harness();
  game.reset('flats');
  game.run('combatSpawn(combatWaves[2], () => true)', { timeout: 1000 });
  assert.equal(game.run('sim.enemies.length'), 0);
});

test('The Freight Terminal uses offscreen reinforcements without changing the fixed Test Range', () => {
  const game = harness();
  game.reset('freight');
  assert.equal(game.run('sim.site.name'), 'The Freight Terminal');
  const { x, z } = game.position();
  const visible = (xx, zz) => Math.hypot(xx - x, zz - z) < 20;
  game.spawn(visible);
  const enemies = game.value('sim.enemies');
  assert.ok(enemies.length > 0, 'Freight should deploy a regular reinforcement pack');
  assert.ok(enemies.every(enemy => !visible(enemy.x, enemy.z)), 'Freight must not place reinforcements inside the view');

  game.reset();
  assert.equal(game.run('sim.site.name'), 'Test Range 07');
  game.spawn(() => true);
  assert.ok(game.run('sim.enemies.length > 0'), 'The default fixed field retains its visible edge entries');
});

test('The Scrapyard spans 120×84 and deploys reinforcements offscreen and outside cover', () => {
  const game = harness();
  game.reset('scrapyard');
  assert.equal(game.run('sim.site.name'), 'The Scrapyard');
  assert.deepEqual(game.value('[2 * sim.site.halfX, 2 * sim.site.halfZ]'), [120, 84]);

  const walls = game.value('sim.scrapyard.walls');
  assert.ok(walls.length > 0, 'The field starts with live cover');
  const rig = game.position();
  const visible = (x, z) => Math.hypot(x - rig.x, z - rig.z) < 20;
  game.spawn(visible);
  const enemies = game.value('sim.enemies');
  assert.ok(enemies.length > 0, 'The Scrapyard should deploy a regular reinforcement pack');
  for (const { x, z } of enemies) {
    assert.ok(!visible(x, z), 'The Scrapyard must not place reinforcements inside the view');
    assert.ok(!walls.some(([minX, minZ, maxX, maxZ]) => x >= minX && x <= maxX && z >= minZ && z <= maxZ),
      'Reinforcements must not spawn inside live cover');
  }
});

test('The Foundry expands both player bounds and keeps scrolling reinforcement and boss entries offscreen', () => {
  const game = harness();
  game.reset('foundry');
  assert.equal(game.run('sim.site'), game.run('combatSites.foundry'));
  const { name, halfX, halfZ } = game.value('sim.site');
  assert.equal(name, 'The Foundry');
  assert.ok(halfX > 60 && halfZ > 42, 'The player field is larger than 120×84 on both axes');
  assert.equal(game.run('combatScrolling()'), true);

  for (const [sign, horizontal, vertical] of [[1, 'right', 'down'], [-1, 'left', 'up']]) {
    const edge = { x: sign * halfX, z: sign * halfZ };
    game.place(edge.x - sign, edge.z - sign);
    assert.deepEqual(game.corner(horizontal, vertical), edge);
    assert.deepEqual(game.walk(horizontal, 60), edge, 'Movement cannot cross the X boundary');
    assert.deepEqual(game.walk(vertical, 60), edge, 'Movement cannot cross the Z boundary');
  }

  game.reset('foundry');
  const edge = { x: halfX, z: halfZ };
  game.place(edge.x, edge.z);
  const bounds = { min: { x: -halfX, z: -halfZ }, max: edge };
  const visible = followedFlatsView(flatsViews[0], edge, bounds);
  assert.ok(visible(edge.x, edge.z), 'The fixture sees the rig at the expanded corner');
  game.spawn(visible);
  const enemies = game.value('sim.enemies');
  assert.ok(enemies.length > 0, 'A regular pack can reach the extended corner');
  const open = game.run('(x, z, boss = false) => combatEntryOpen(x, z, boss ? canyonBossRadius : canyonBodyRadius)');
  for (const { x, z } of enemies) {
    assert.ok(!visible(x, z), 'Regular packs must not appear inside the canvas');
    assert.ok(open(x, z), 'Regular packs enter on open ground');
  }

  // Schedule no particular boss for the field. Use an existing boss profile
  // and the real entry gate, with a separately padded visibility envelope.
  const enter = game.run("view => combatEnterBoss(combatBossById.get('shear'), view, 0)");
  const view = Object.assign(visible, { bossOffscreen: () => false });
  assert.equal(Boolean(enter(view)), false, 'A boss must wait if its view sees every entry');
  assert.equal(game.run('sim.enemies.some(enemy => enemy.bossId)'), false);
  view.bossOffscreen = (x, z) => {
    for (const dx of [-3, 0, 3]) for (const dz of [-3, 0, 3]) {
      if (visible(x + dx, z + dz)) return false;
    }
    return true;
  };
  assert.equal(enter(view), true, 'The boss can enter when an offscreen approach opens');
  const boss = game.value("sim.enemies.find(enemy => enemy.bossId === 'shear')");
  assert.ok(view.bossOffscreen(boss.x, boss.z) && open(boss.x, boss.z, true),
    'The boss enters beyond its own visibility envelope and on open ground');
});

test('switching between The Foundry and existing fields keeps their live terrain separate', () => {
  const game = harness();
  const existing = [
    ['range', 'Test Range 07', null],
    ['flats', 'Relay Flats', 'landmarks'],
    ['narrows', 'The Narrows', null],
    ['ice', 'The Ice Shelf', 'ice'],
    ['freight', 'The Freight Terminal', 'freight'],
    ['scrapyard', 'The Scrapyard', 'scrapyard'],
  ];
  const liveTerrain = ['landmarks', 'ice', 'freight', 'scrapyard', 'foundry'];
  for (const [id, name, terrain] of existing) {
    game.reset(id);
    assert.equal(game.run('sim.site.name'), name);
    assert.deepEqual(liveTerrain.filter(key => game.run(`Boolean(sim.${key})`)), terrain ? [terrain] : []);
    game.reset('foundry');
    assert.equal(game.run('sim.site.name'), 'The Foundry');
    assert.deepEqual(liveTerrain.filter(key => game.run(`Boolean(sim.${key})`)), ['foundry']);
  }
  game.reset();
  assert.equal(game.run('sim.site.name'), 'Test Range 07');
  assert.equal(game.run('combatScrolling()'), false);
  assert.ok(!game.run('sim.foundry'), 'Default deployment clears the factory');
  game.spawn(() => true);
  assert.ok(game.run('sim.enemies.length > 0'), 'The Range retains its fixed edge entries');
});

test('an offscreen Relay Flats enemy moves across the player wall without snapping', () => {
  const game = harness();
  const bounds = flatsBounds(game);
  const point = { x: bounds.max.x - 2, z: bounds.max.z - 2 };
  game.place(point.x, point.z);
  const isOnscreen = followedFlatsView(flatsViews[0], point, bounds);
  game.spawn(isOnscreen, 2);
  const enemy = game.run('sim.enemies').find(e =>
    (!e.kind || e.kind === 'normal' || e.kind === 'charger') &&
    outsideDistance(e, bounds) > 2 && !isOnscreen(e.x, e.z));
  assert.ok(enemy, 'Expected an offscreen pursuer in the exterior approach');
  game.run('enemy => sim.enemies.splice(0, sim.enemies.length, enemy)')(enemy);
  const step = game.run('() => combatMoveEnemies(dt, combatWaves[2])');
  const distance = () => Math.hypot(enemy.x - point.x, enemy.z - point.z);
  let inView = false, crossedWall = false;
  for (let i = 0; i < 60 * 20 && distance() > 1.5; i++) {
    const { x, z } = enemy;
    step();
    // One isolated enemy has no separation force. This allows full charge speed, not a wall clamp.
    assert.ok(Math.hypot(enemy.x - x, enemy.z - z) <= 15 * dt, 'Pursuit must move by velocity, not snap to a wall');
    inView ||= isOnscreen(enemy.x, enemy.z);
    crossedWall ||= outsideDistance(enemy, bounds) < 0;
  }
  assert.ok(inView && crossedWall && distance() <= 1.5, 'The enemy must enter the view, cross the wall, and reach the player');
});

test('Relay Flats exterior enemies can damage a stationary corner camper', () => {
  const game = harness();
  const bounds = flatsBounds(game);
  const corner = bounds.max;
  game.place(corner.x, corner.z);
  game.release();
  game.run('sim.time = 12; combat.spawn = combat.fire = combat.special = Infinity;');
  const isOnscreen = followedFlatsView(flatsViews[0], corner, bounds);
  for (let i = 0; i < 3; i++) game.spawn(isOnscreen, 2);
  const enemies = game.run('sim.enemies');
  const exterior = enemies.filter(e => outsideDistance(e, bounds) > 2 && !isOnscreen(e.x, e.z));
  assert.ok(exterior.length > 0, 'Start the threat check with enemies that approached from outside');
  game.run('enemies => sim.enemies.splice(0, sim.enemies.length, ...enemies)')(exterior);
  game.run('for (let i = 0; i < 60 * 16 && sim.p.hp === 6; i++) stepCombat(dt);');
  assert.deepEqual(game.position(), corner, 'The player never left the corner');
  assert.ok(game.run('sim.p.hp < 6'), 'The wall must not shield the player from exterior enemies');
});

test('Relay Flats weapons can hit an enemy while it is still outside the player wall', () => {
  const game = harness({ kit: 1 });
  game.reset('flats');
  const corner = game.corner('right', 'down');
  const enemy = { x: corner.x + 5, z: corner.z + 3, hp: 3, charger: true };
  game.run('enemy => sim.enemies.push(enemy)')(enemy);
  game.run('combat.fire = Infinity; combatWeapons(dt);');
  assert.ok(enemy.hp < 3, 'The rail should target and hit the exterior enemy');
  const afterRail = enemy.hp;
  game.run('combat.fire = 0; combatWeapons(dt);');
  assert.ok(enemy.hp < afterRail && enemy.burn > 0, 'The fire projector should also hit the exterior enemy');
  assert.deepEqual([enemy.x, enemy.z], [corner.x + 5, corner.z + 3], 'A hit must not snap the target onto the battlefield');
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
  const bounds = flatsBounds(game);
  const flatsCorner = bounds.max;
  game.place(flatsCorner.x, flatsCorner.z);
  game.run(`sim.p.hp--; sim.time = 12; score = 9; combatZone('fire', sim.p.x, sim.p.z, 2, 2);`);
  game.spawn(followedFlatsView(flatsViews[0], flatsCorner, bounds));
  assert.ok(game.run('sim.enemies.length > 0'), 'Start the restart check with live enemies');
  game.reset('flats');
  assert.deepEqual(game.position(), start);
  assert.deepEqual(game.value('[sim.p.hp, sim.time, score, sim.enemies.length, sim.zones.length]'),
    [6, 0, 0, 0, 0]);
  assert.deepEqual(game.corner('right', 'down'), flatsCorner);

  game.reset();
  assert.deepEqual(game.position(), { x: 0, z: 0 });
  game.spawn(() => true);
  const entries = game.value('sim.enemies.map(({ x, z }) => [x, z])');
  assert.ok(entries.length > 0, 'The default site can still spawn reinforcements');
  assert.deepEqual(entries[0], [0, -8.8], 'The stock seeded edge entry is unchanged');
  assert.deepEqual(game.corner('right', 'down'), legacyEdge);
  assert.deepEqual(game.corner('left', 'up'), { x: -legacyEdge.x, z: -legacyEdge.z });
});

test('Wave 3 still offers extraction, and continuing enters regular overtime', () => {
  function progression(site) {
    const game = harness();
    game.reset(site);
    return [1, 2, 3, 4].map(wave => {
      // Exercise the real clear/offer gate from an exhausted empty field.
      game.run(`combat.spawn = Infinity;
        combat.deployment.remaining = combat.deployment.available = 0;
        for (let i = 0; !fieldOffer && i < 5 / dt; i++) stepCombat(dt);`);
      const offer = game.value('fieldOffer');
      assert.equal(offer?.wave, wave);
      assert.equal(offer.canExtract, wave >= 3);
      assert.equal(offer.choices.length, 3);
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

test('the field HUD shows deployment progress, remaining hostiles, and the clear announcement', () => {
  const game = harness();
  game.reset('range');
  const from = source.indexOf('function fieldClock(');
  const to = source.indexOf('let previousDrawState', from);
  assert.ok(from >= 0 && to > from);
  game.run(source.slice(from, to));
  game.run(`
    const hudNodes = new Map();
    const hullSlots = [];
    const fieldMaxHP = fieldHull;
    const formatScore = String;
    function $(id) {
      if (!hudNodes.has(id)) hudNodes.set(id, {
        dataset: {}, style: { setProperty(name, value) { this[name] = value; } },
        classList: { toggle() {} },
        setAttribute(name, value) { this[name] = value; },
      });
      return hudNodes.get(id);
    }
    function hudValues() {
      paintHud();
      return Object.fromEntries([...hudNodes].filter(([, node]) => !node.hidden).map(([id, node]) =>
        [id, [node.textContent, node.value, node.style.width, node['aria-valuenow']].filter(n => n != null).join(' ')]));
    }
  `);
  // Support a statically labelled banner as well as text written by paintHud.
  const staticBanner = source.match(/<[\w-]+\b([^>]*\bid="([^"]+)"[^>]*)>\s*(wave cleared)\b/i);
  if (staticBanner) {
    const [, attributes, id, textContent] = staticBanner;
    game.run('(id, values) => Object.assign($(id), values)')(id, { textContent, hidden: /\bhidden\b/.test(attributes) });
  }
  game.run('Object.assign(combat.deployment, { total: 100, remaining: 75, available: 0 });');
  const quarter = game.value('hudValues()');
  game.run('combat.deployment.remaining = 25;');
  const threeQuarters = game.value('hudValues()');
  function changedFrom(before, after, low, high) {
    const mentions = (value, number) => new RegExp(`\\b${number}\\b`).test(value ?? '');
    return Object.keys(after).some(id => before[id] !== after[id] &&
      mentions(before[id], low) && mentions(after[id], high));
  }
  assert.ok(changedFrom(quarter, threeQuarters, 25, 75), 'Show deployed threat changing from 25% to 75% at the same time');

  game.run(`
    combat.deployment.remaining = 0;
    combatAddEnemy(combat.tuning, 'normal', 5, 0);
    combatAddEnemy(combat.tuning, 'normal', 7, 0).hp = 0;
  `);
  const one = game.value('hudValues()');
  game.run("combatAddEnemy(combat.tuning, 'mite', 7, 2);");
  assert.ok(changedFrom(one, game.value('hudValues()'), 1, 2),
    'Report living enemies, including summoned mites but excluding dead bodies, even after deployment is complete');

  const announcesClear = () => Object.values(game.value('hudValues()')).some(label => /\bwave cleared\b/i.test(label));
  assert.equal(announcesClear(), false, 'Do not announce a clear while a hostile survives');
  game.run('sim.enemies.length = 0; combat.deployment.clear = .5;');
  assert.equal(announcesClear(), true, 'Show WAVE CLEARED during the empty-field pause');
  game.run('combat.deployment.clear = 0;');
  assert.equal(announcesClear(), false, 'Remove the announcement when the pause ends');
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

function liveFlatsCamera(t) {
  let three;
  try {
    three = readFileSync(join(__dirname, '../../three.min.js'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip('Game Vibes ../three.min.js is not installed');
    throw error;
  }
  const game = harness({ random: () => 0.5 });
  const slice = (start, end) => {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first);
    assert.ok(first >= 0 && last > first, `Expected ${start} in index.html`);
    return source.slice(first, last);
  };
  game.run('AbortController => Object.assign(globalThis, { window: globalThis, AbortController })')(AbortController);
  game.run(three);
  game.run(slice('const rangeClamp =', '\n'));
  game.run(slice('function rangeFitField(', 'function buildWorld('));
  game.run(slice('function resizeWorld(', 'const RANGE_FX_TIME'));
  game.run(slice('function update(dt)', 'function fieldButton('));
  game.run(`
    let innerWidth, innerHeight, hudBottom;
    const state = 'playing', camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight();
    const renderer = { getPixelRatio: () => 1 };
    const $ = () => ({ hidden: false, getBoundingClientRect: () => ({ bottom: hudBottom }) });
    const corners = [-14.5, 14.5].flatMap(x => [-10.5, 10.5].flatMap(z =>
      [-.16, 2.45].map(y => new THREE.Vector3(x, y, z))));
    const rangeArt = {
      built: true, fov: camera.fov, cameraFar: camera.far, sunHome: sun.position.clone(),
      range: {}, flats: {}, arena: {}, stage: {}, flatsFog: new THREE.Fog(0),
      particles: { points: { material: { uniforms: { px: {} } } } },
      enemyAbility: { dust: { points: { material: { uniforms: { px: {} } } } } },
      fieldFrame: { local: { corners, centerY: 1.2 } },
    };
  `);
  const resize = game.run(`(width, height, bottom) => {
    innerWidth = width;
    innerHeight = height;
    hudBottom = bottom;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    resizeWorld();
    camera.updateMatrixWorld();
  }`);
  // Check the rendered frustum independently of the spawn adapter's visibility predicate.
  const visible = game.run(`({ x, z }) => {
    const clip = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const footprint = new THREE.Box3(new THREE.Vector3(x - 2, 0, z - 2), new THREE.Vector3(x + 2, 1.8, z + 2));
    return new THREE.Frustum().setFromProjectionMatrix(clip).intersectsBox(footprint);
  }`);
  return { game, resize, visible };
}

test('the live Flats camera keeps timed spawns and capped replacements offscreen across a resize', t => {
  const fixture = liveFlatsCamera(t);
  if (!fixture) return;
  const { game, resize, visible } = fixture;
  const tickSpawn = () => game.run(`combat.spawn = 0; combat.fire = combat.special = Infinity;
    combat.deployment.available = 3;
    update(dt);`);
  const hiddenAfterResize = { x: 26, z: 0 };
  const visibleAfterResize = { x: 0, z: -31 };

  game.reset('flats');
  resize(1920, 800, 96);
  assert.ok(visible(hiddenAfterResize) && !visible(visibleAfterResize), 'The wide view must see the side lane');
  tickSpawn();
  const fresh = game.run('sim.enemies');
  assert.ok(fresh.length > 0 && fresh.every(e => !visible(e)), 'Timed fresh spawns must start outside the wide canvas');

  resize(480, 840, 144);
  assert.ok(!visible(hiddenAfterResize) && visible(visibleAfterResize), 'The portrait view must see the far lane instead');
  const stationary = { hp: 1, phase: 'rest', timer: Infinity, chargeCD: Infinity, burn: 0 };
  const recyclable = { ...stationary, ...hiddenAfterResize };
  const protectedEnemy = { ...stationary, ...visibleAfterResize };
  const initial = [recyclable, protectedEnemy, ...Array.from({ length: 98 }, () => ({ ...stationary, x: 3, z: 2 }))];
  game.run('enemies => sim.enemies.splice(0, sim.enemies.length, ...enemies)')(initial);
  tickSpawn();
  const after = game.run('sim.enemies');
  assert.ok(after.length <= 100 && initial.slice(1).every(e => after.includes(e)), 'Keep visible enemies at capacity');
  assert.ok(!after.includes(recyclable), 'Recycle the enemy hidden by the new viewport');
  const replacements = after.filter(e => !initial.includes(e));
  assert.ok(replacements.length > 0 && replacements.every(e => !visible(e)), 'Timed replacements must start outside the portrait canvas');
});

test('Flats boss entry rejects a position seen only by the last rendered camera', t => {
  const fixture = liveFlatsCamera(t);
  if (!fixture) return;
  const { game, resize, visible } = fixture;
  const candidate = { x: 36, z: -18 };
  const bossOffscreen = game.run('({ x, z }) => flatsSpawnView().bossOffscreen(x, z)');

  game.reset('flats');
  game.place(candidate.x, candidate.z);
  resize(480, 840, 144);
  assert.ok(visible(candidate), 'The real previous camera can see the candidate at unequal X and Z');
  game.place(-36, 18);
  game.run(`
    const priorBossView = {
      drawnFlatsPlanes: rangeArt.flatsSpawnPlanes,
      drawnFollowX: rangeArt.follow.x,
      drawnFollowZ: rangeArt.follow.z,
    };
    flatsFollow(1);
    camera.updateMatrixWorld();
  `);
  assert.equal(visible(candidate), false, 'The real current camera cannot see the old position');
  assert.equal(bossOffscreen(candidate), true, 'The next-frame envelope alone would allow entry');
  game.run('Object.assign(rangeArt, priorBossView);');
  assert.equal(bossOffscreen(candidate), false, 'A boss cannot enter on the still-displayed previous canvas');
});
