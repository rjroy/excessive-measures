const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Expected game source between ${start} and ${end}`);
  return source.slice(from, to);
}
const rules = [
  section('const saved =', '// Seeded randomness'),
  section('const LAB_KITS', '// Test Range 07:'),
  section('const combatWaves', 'const fieldMaxHP'),
  section('function inventionName', 'const bench ='),
].join('\n');

const expansion = {
  weapon: { mortar: 3, orbital: 4, drones: 5 },
  payload: { acid: 'acid', charge: 'charge', unstable: 'unstable' },
  reaction: { mines: 'mines', implosion: 'implosion', infection: 'infection' },
  targeting: { weakest: 'weakest', strongest: 'strongest', chain: 'chain' },
};
const stock = { name: 'Range fixture', weapon: 1, payload: 'pool', reaction: 'blast', targeting: 'proximity' };

function harness({ recipe, owned = Object.values(expansion).flatMap(Object.keys).concat('cryo-fan') } = {}) {
  const store = new Map();
  const effects = [];
  const context = vm.createContext({
    NAME: 'excessive-measures', FIXED_SEED: false, score: 0, shake: 0,
    localStorage: {
      getItem: key => store.get(key) ?? null,
      setItem: (key, raw) => store.set(key, raw),
    },
    navigator: { locks: { request: (_name, transact) => transact() } },
    isHeld: () => false,
    wasPressed: () => false,
    random() { assert.fail('An uncontrolled wave spawned in the fixture'); },
    fx(kind, x, z) { effects.push({ kind, x, z }); },
    sound() {},
    noise() {},
  });
  const run = code => vm.runInContext(code, context);
  const value = code => JSON.parse(run(`JSON.stringify(${code})`));
  if (recipe) {
    store.set('omarchy-game:excessive-measures:custom-kits', JSON.stringify([{ ...stock, ...recipe }]));
    store.set('omarchy-game:excessive-measures:kit', '2');
    store.set('omarchy-game:excessive-measures:procurement', JSON.stringify({ credits: 0, owned }));
  }
  run(rules);
  return { run, value, effects };
}

function combatFixture(recipe, { protocol = 'none' } = {}) {
  const { run, value, effects } = harness({ recipe });
  assert.deepEqual(value('buildAt(selectedBuild)'), { ...stock, ...recipe }, 'Fixture recipe must equip');
  run('resetCombat(); combat.spawn = combat.fire = combat.special = Infinity;');
  run(`activeProtocol = ${JSON.stringify(protocol)};`);
  const add = run('enemy => { sim.enemies.push(enemy); }');
  const tick = run('frames => { for (let i = 0; i < frames; i++) stepCombat(1 / 60); }');
  const kill = run(`(...enemies) => {
    for (const enemy of enemies) combatDamage(enemy, enemy.hp);
    combatDeaths();
  }`);
  const equipMod = run(`id => {
    const mod = eligibleFieldMods().find(candidate => candidate.id === id);
    if (!mod) return false;
    fieldMods.push({ ...mod, rank: 1 });
    return true;
  }`);
  return {
    effects,
    tick,
    kill,
    equipMod(id) {
      assert.ok(equipMod(id), `Expected compatible field mod ${id}`);
    },
    until(predicate, message) {
      for (let i = 0; i < 240 && !predicate(); i++) tick(1);
      assert.ok(predicate(), message);
    },
    enemy(x, z, hp = 30) {
      const enemy = {
        x, z, hp, angle: 0, charger: false, warning: false, phase: 'rest', burn: 0, chill: 0,
        timer: 0, chargeCD: 0, stride: 1, sx: 0, sz: 0, vx: 0, vz: 0,
      };
      add(enemy);
      return enemy;
    },
    primary(once = true) {
      run('combat.special = 0;');
      tick(1);
      if (once) run('combat.special = Infinity;');
    },
    payload() {
      run('combat.fire = 0;');
      tick(1);
      run('combat.fire = Infinity;');
    },
  };
}

test('the expanded catalog gates parts by ownership and round-trips all 1,728 recipes', async () => {
  const { run, value } = harness();
  const catalog = value('PARTS');
  const options = { weapon: [0, 1], payload: ['pool', 'trail'], reaction: ['blast', 'arc'], targeting: ['proximity'] };
  for (const [field, parts] of Object.entries(expansion)) {
    for (const [id, choice] of Object.entries(parts)) {
      assert.equal(catalog[id]?.field, field, id);
      assert.equal(catalog[id]?.value, choice, id);
    }
  }
  for (const { field, value: choice } of Object.values(catalog)) options[field].push(choice);
  assert.deepEqual(Object.values(options).map(choices => new Set(choices).size), [6, 6, 6, 8]);

  const purchase = run('id => transactProcurement(wallet => buyPart(wallet, id))');
  run("saved.set('procurement', { credits: partIds.reduce((sum, id) => sum + PARTS[id].price, 0), owned: [] });");
  for (const id of Object.keys(catalog)) assert.equal((await purchase(id)).outcome, 'ok', id);
  assert.deepEqual(value('readProcurement()'), { credits: 0, owned: Object.keys(catalog) });

  const roundTrip = run(`recipes => {
    saved.set('custom-kits', recipes);
    return readPrototypeSlots(saved.get('custom-kits', null));
  }`);
  const available = run('buildAvailable');
  let count = 0;
  for (const weapon of options.weapon) for (const payload of options.payload) {
    for (const reaction of options.reaction) for (const targeting of options.targeting) {
      const recipe = { ...stock, weapon, payload, reaction, targeting };
      const [reloaded] = roundTrip([recipe]);
      assert.deepEqual(reloaded && { ...reloaded }, recipe);
      assert.ok(available(reloaded), JSON.stringify(recipe));
      count++;
    }
  }
  assert.equal(count, 1728);
  const availableWithout = run(`(recipe, missing) => {
    const wallet = procurement;
    rememberProcurement({ ...wallet, owned: wallet.owned.filter(id => id !== missing) });
    try { return buildAvailable(recipe); } finally { rememberProcurement(wallet); }
  }`);
  for (const [field, parts] of Object.entries(expansion)) {
    for (const [id, choice] of Object.entries(parts)) {
      assert.equal(availableWithout({ ...stock, [field]: choice }, id), false, `${id} must require its own purchase`);
    }
  }
});

test('each new delivery, payload, and reaction offers its own compatible field mod', () => {
  const modIds = recipe => harness({ recipe }).value('eligibleFieldMods().map(mod => mod.id)');
  const baseline = modIds(stock);
  const added = new Set();
  for (const field of ['weapon', 'payload', 'reaction']) {
    for (const [id, choice] of Object.entries(expansion[field])) {
      const mods = modIds({ ...stock, [field]: choice });
      assert.equal(new Set(mods).size, baseline.length, id);
      const replacements = mods.filter(mod => !baseline.includes(mod));
      assert.equal(replacements.length, 1, id);
      added.add(replacements[0]);
    }
  }
  assert.equal(added.size, 9);
});

test('mortar waits for impact, then damages the target and a nearby foe', () => {
  const game = combatFixture({ weapon: 3 });
  const target = game.enemy(4, 0);
  const neighbor = game.enemy(4, 1);
  const distant = game.enemy(-8, 0);
  game.primary();
  assert.deepEqual([target.hp, neighbor.hp, distant.hp], [30, 30, 30]);
  game.until(() => target.hp < 30, 'Expected the shell to land');
  assert.ok(neighbor.hp < 30, 'The same impact should hit the neighbor');
  assert.equal(distant.hp, 30);
});

test('one orbital call lands delayed strikes on separate ticks', () => {
  const game = combatFixture({ weapon: 4 });
  const target = game.enemy(4, 0);
  const neighbor = game.enemy(4, 1);
  const remaining = () => target.hp + neighbor.hp;
  game.primary();
  assert.equal(remaining(), 60);
  game.until(() => remaining() < 60, 'Expected the first orbital strike');
  const afterFirst = remaining();
  game.tick(1);
  assert.equal(remaining(), afterFirst, 'Orbital strikes should be separated by quiet ticks');
  game.until(() => remaining() < afterFirst, 'Expected another strike without another orbital call');
});

test('an orbital volley lands in full after a crowded batch of implosion rebounds', () => {
  const game = combatFixture({ weapon: 4, payload: 'cryo', reaction: 'implosion' });
  game.equipMod('rebound');
  const pack = Array.from({ length: 24 }, (_, i) =>
    game.enemy(-8 + i % 6 * 0.22, (Math.floor(i / 6) - 1.5) * 0.45));
  game.payload();
  game.kill(...pack);
  const impacts = kind => game.effects.filter(effect => effect.kind === kind).length;
  assert.equal(impacts('implosion'), pack.length, 'All marked deaths must attempt a rebound');

  const target = game.enemy(4, 0);
  game.primary(false); // Let a blocked call retry, but do not wait for a new cooldown cycle.
  game.tick(105); // 1.75s allows the rebounds to clear; the ordinary orbital cooldown is 2.25s.
  assert.equal(impacts('rebound'), pack.length, 'Congestion must not lose any rebound impacts');
  assert.equal(impacts('orbital'), 3, 'Congestion must not lose any of the three orbital strikes');
  assert.ok(target.hp < 30, 'Expected the volley to damage the target outside the rebound area');
});

test('drones damage the enemy from moving positions off the player', () => {
  const game = combatFixture({ weapon: 5 });
  const target = game.enemy(4, 0);
  const shots = () => game.effects.filter(effect => effect.kind === 'beam' || effect.kind === 'shard');
  game.primary(false);
  game.until(() => target.hp < 30 && shots().length > 0, 'Expected the drone volley to damage the target');
  const count = shots().length;
  const afterFirst = target.hp;
  game.until(() => target.hp < afterFirst && shots().length > count, 'Expected another drone volley');
  const first = shots().slice(0, count);
  const next = shots().slice(count);
  assert.ok(first.concat(next).every(({ x, z }) => Math.hypot(x, z) > 0.1));
  assert.ok(next.some(({ x, z }) => first.every(origin => Math.hypot(x - origin.x, z - origin.z) > 0.01)),
    'Expected at least one later shot from a different point in orbit');
});

test('acid keeps damaging its target after the application shot', () => {
  const game = combatFixture({ payload: 'acid' });
  const target = game.enemy(4, 0);
  const distant = game.enemy(-8, 0);
  game.payload();
  const afterShot = target.hp;
  target.x = 10; // The mark should follow the enemy away from the application site.
  game.until(() => target.hp < afterShot, 'Expected acid damage while the payload is cooling down');
  assert.equal(distant.hp, 30);
});

test('charge jumps from the first target to a nearby foe', () => {
  const game = combatFixture({ payload: 'charge' });
  const target = game.enemy(4, 0);
  const neighbor = game.enemy(4, 1);
  const distant = game.enemy(-8, 0);
  game.payload();
  assert.ok(target.hp < 30 && neighbor.hp < 30, 'Expected the same discharge to damage both foes');
  assert.equal(distant.hp, 30);
});

test('unstable explodes after a delay even when its host dies first', () => {
  const game = combatFixture({ payload: 'unstable' });
  const host = game.enemy(4, 0);
  game.payload();
  game.kill(host);
  // No neighbor was present for the ordinary defeat reaction.
  const neighbor = game.enemy(4, 1);
  game.tick(1);
  assert.equal(neighbor.hp, 30);
  game.until(() => neighbor.hp < 30, 'Expected a delayed explosion near the fallen host');
});

for (const payload of ['acid', 'charge', 'unstable']) {
  test(`Residual Voltage adds a damaging arc with ${payload}`, () => {
    function discharge(protocol) {
      const game = combatFixture({ payload }, { protocol });
      const host = game.enemy(4, 0);
      const neighbor = game.enemy(4, 3.25); // Outside the fuse blast, within arc reach.
      game.payload();
      game.tick(240);
      return {
        damage: 60 - host.hp - neighbor.hp,
        arcs: game.effects.filter(({ kind, x, z }) => kind === 'arc' && Math.hypot(x, z) > 0.1).length,
      };
    }

    // Charge already hops without the protocol; only the added discharge counts.
    const ordinary = discharge('none');
    const withVoltage = discharge('electrical');
    assert.ok(withVoltage.arcs > ordinary.arcs, 'Expected an extra arc from the payload, not the player');
    assert.ok(withVoltage.damage > ordinary.damage, 'Expected the extra arc to damage a foe');
  });
}

test('a marked death leaves a mine that damages a later arrival', () => {
  const game = combatFixture({ payload: 'cryo', reaction: 'mines' });
  const victim = game.enemy(4, 0);
  game.payload();
  game.kill(victim);
  const arrival = game.enemy(4, 4);
  game.tick(30);
  assert.equal(arrival.hp, 30);
  arrival.z = 0.9;
  game.until(() => arrival.hp < 30, 'Expected the mine to trigger when the foe reached it');
});

test('implosion pulls a neighbor toward the site of a marked death', () => {
  const game = combatFixture({ payload: 'cryo', reaction: 'implosion' });
  const victim = game.enemy(4, 0);
  game.payload();
  const neighbor = game.enemy(4, 1.25);
  game.kill(victim);
  game.until(() => Math.hypot(neighbor.x - 4, neighbor.z) < 1.25, 'Expected an inward pull');
});

test('infection spreads a damaging mark to a nearby foe on defeat', () => {
  const game = combatFixture({ payload: 'acid', reaction: 'infection' });
  const victim = game.enemy(4, 0);
  game.payload();
  const neighbor = game.enemy(4, 1);
  const distant = game.enemy(-8, 0);
  game.kill(victim);
  const afterDeath = neighbor.hp;
  game.until(() => neighbor.hp < afterDeath, 'Expected lingering damage on the newly infected foe');
  assert.equal(distant.hp, 30);
});

for (const [targeting, chosen] of [['weakest', 'low'], ['strongest', 'high']]) {
  test(`${targeting} aims the rail by remaining HP rather than distance`, () => {
    const game = combatFixture({ targeting });
    const near = game.enemy(2, 0, 10);
    const low = game.enemy(0, 5, 3);
    const high = game.enemy(0, -6, 20);
    game.primary();
    assert.equal(near.hp, 10);
    if (chosen === 'low') {
      assert.ok(low.hp < 3);
      assert.equal(high.hp, 20);
    } else {
      assert.ok(high.hp < 20);
      assert.equal(low.hp, 3);
    }
  });
}

test('chain aims at a foe with follow-up contacts instead of a nearer isolated foe', () => {
  const game = combatFixture({ targeting: 'chain' });
  const isolated = game.enemy(-4, 0);
  const group = [game.enemy(0, 5), game.enemy(1, 6), game.enemy(-1, 6)];
  game.primary();
  assert.ok(group.some(enemy => enemy.hp < 30), 'Expected the first hit to go into the connected group');
  assert.equal(isolated.hp, 30);
});
