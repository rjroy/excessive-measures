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
const waveSeconds = 60;
const cap = 100;
const sites = ['range', 'flats'];
const specials = ['artillery', 'shepherd', 'splitter', 'broodmother'];
const knownKinds = new Set(['normal', 'charger', 'mite', ...specials]);
const kindOf = e => e.kind ?? (e.charger ? 'charger' : 'normal');

function harness(site, seed = 37, { stock = false } = {}) {
  let held, entropy = seed;
  const context = vm.createContext({
    kit: stock ? 0 : 1, score: 0, shake: 0, activeProtocol: 'none', dt,
    random() {
      entropy = (Math.imul(entropy, 1664525) + 1013904223) >>> 0;
      return entropy / 2 ** 32;
    },
    isHeld: action => action === held,
    wasPressed: () => false,
    targetingMode: () => 'proximity',
    payloadMode: () => 'pool',
    reactionMode: () => 'blast',
    usesCryo: () => false,
    usesTrail: () => false,
    usesArc: () => false,
    usesShards: () => false,
    fx() {},
    sound() {},
    noise() {},
    finish() {},
  });
  rules.runInContext(context);
  const run = (code, options) => vm.runInContext(code, context, options);
  const step = run('() => stepCombat(dt)');
  const enemies = run('() => sim.enemies');
  const replace = run('list => sim.enemies.splice(0, sim.enemies.length, ...list)');
  const damage = run('(enemy, amount, continuous = false) => combatDamage(enemy, amount, false, continuous)');
  const deaths = run('() => combatDeaths()');
  const skip = run("() => resolveOffer('skip')");
  const offer = run('() => fieldOffer');
  const stopSpawns = run('() => { combat.spawn = Infinity; }');
  const reset = run(stock ? 'site => resetCombat(site)' :
    'site => { resetCombat(site); combat.fire = combat.special = Infinity; }');
  const boundary = run(`() => {
    sim.strikes.length = 0;
    combat.spawn = Infinity;
    sim.time = (combat.wave + 1) * ${waveSeconds} - dt;
    stepCombat(dt);
  }`);
  const sample = run(`second => {
    combat.spawn = 0;
    sim.enemies.length = sim.strikes.length = 0;
    sim.time = combat.wave * ${waveSeconds} + second - dt;
    stepCombat(dt);
    // Composition and event fixtures sample the regular pack, not the
    // independent milestone encounter. The boss suite exercises that path.
    return sim.enemies.filter(e => !e.bossId);
  }`);
  reset(site);
  return {
    run, step, enemies, replace, damage, deaths, offer, skip, stopSpawns, sample,
    reset() {
      entropy = seed;
      held = undefined;
      reset(site);
    },
    hold(direction) { held = direction; },
    advance() {
      replace([]);
      boundary();
      assert.equal(offer()?.wave, run('combat.wave + 1'));
      assert.equal(skip(), true);
    },
  };
}

// Get real spawn-initialized enemies without assuming spawn weights, cooldown fields,
// or the exact wave when a later archetype unlocks.
function findEnemy(game, kind, waveLimit = 8) {
  for (let wave = 0; wave < waveLimit; wave++) {
    for (let second = 1; second < waveSeconds; second++) {
      const match = game.sample(second).find(e => kindOf(e) === kind);
      if (match) {
        game.stopSpawns();
        game.replace([match]);
        return match;
      }
    }
    game.advance();
  }
  assert.fail(`No ${kind} spawned in the first ${waveLimit} waves`);
}

function stepUntil(game, frames, condition) {
  for (let i = 0; i < frames; i++) {
    game.step();
    const result = condition();
    if (result) return result;
  }
}

test('Range Wave 1: the stock Compactor loses standing still but can walk to the first offer', () => {
  function play(walk) {
    const game = harness('range', 37, { stock: true });
    const loop = ['right', 'down', 'left', 'up'];
    const stepsPerLeg = Math.round(1 / dt);
    const maxSteps = Math.ceil(game.run('fieldWaveSeconds') / dt) + 1;
    const finished = game.run('() => combat.done || fieldOffer !== null');
    for (let frame = 0; frame < maxSteps && !finished(); frame++) {
      // Walk a square on a fixed input schedule, with no dash or combat-state cues.
      if (walk && frame % stepsPerLeg === 0) game.hold(loop[Math.floor(frame / stepsPerLeg) % loop.length]);
      game.step();
    }
    return { lost: game.run('combat.done && sim.p.hp <= 0'), offer: game.offer()?.wave };
  }
  assert.deepEqual(play(false), { lost: true, offer: undefined });
  assert.deepEqual(play(true), { lost: false, offer: 1 });
});

function artilleryTell(game) {
  const initialHP = game.run('sim.p.hp');
  let artillery, sawOpening = false;
  for (let i = 0; i < 59 * 60 && !artillery; i++) {
    game.step();
    if (game.enemies().length === 0) continue;
    if (!sawOpening) {
      assert.ok(game.enemies().every(e => kindOf(e) === 'normal'), 'Keep the opening pack ordinary');
      sawOpening = true;
    }
    artillery = game.enemies().find(e => kindOf(e) === 'artillery');
    if (!artillery) game.replace([]);
  }
  assert.ok(artillery, 'A timed Wave 1 spawn must introduce artillery after the opening');
  game.replace([artillery]);
  game.stopSpawns();
  const tell = () => game.run("sim.strikes.find(s => s.kind === 'artillery')");
  const shot = tell() ?? stepUntil(game, 10 * 60, tell);
  assert.ok(shot, 'An isolated artillery must telegraph a shot');
  assert.equal(game.run('sim.p.hp'), initialHP, 'The warning itself must not hurt the player');
  assert.ok(shot.at > game.run('sim.time') + dt && shot.r > 0, 'A warning needs a future impact and a footprint');
  assert.ok(Math.hypot(shot.x, shot.z) < shot.r, 'The stationary player starts in the warned area');
  return { shot, initialHP, artillery };
}

for (const site of sites) {
  test(`${site}: Wave 1 artillery hits if you stay and misses if you walk off the tell`, () => {
    const hold = harness(site);
    const dodge = harness(site);
    const staying = artilleryTell(hold);
    const moving = artilleryTell(dodge);
    const { x, z, r, at } = staying.shot;
    assert.deepEqual([moving.shot.x, moving.shot.z, moving.shot.r, moving.shot.at], [x, z, r, at]);

    dodge.hold('right');
    const n = Math.ceil((at - hold.run('sim.time')) / dt) + 1;
    for (let i = 0; i < n && hold.run('sim.time') < at; i++) {
      hold.step();
      dodge.step();
      if (hold.run('sim.time') < at - 1e-8) assert.equal(hold.run('sim.p.hp'), staying.initialHP);
      assert.deepEqual([moving.shot.x, moving.shot.z], [x, z], 'The target must not follow the moving player');
    }

    assert.ok(hold.run('sim.time') >= at, 'Reach the scheduled impact within Wave 1');
    assert.ok(hold.run('sim.p.hp') < staying.initialHP, 'Standing on the target must cost hull');
    assert.ok(Math.hypot(staying.artillery.x, staying.artillery.z) > 1, 'The damage must not be a contact hit');
    assert.ok(Math.hypot(dodge.run('sim.p.x') - x, dodge.run('sim.p.z') - z) > r);
    assert.equal(dodge.run('sim.p.hp'), moving.initialHP, 'Walking away must work without dash immunity');
    assert.equal(hold.run("sim.strikes.some(s => s.kind === 'artillery' && s.at <= sim.time)"), false);
  });
}

test('reset cancels armed enemy ordnance and restores the opening encounter', () => {
  const game = harness('range');
  const { shot } = artilleryTell(game);
  game.reset();
  assert.equal(game.run('sim.time'), 0);
  assert.equal(game.run('combat.wave'), 0);
  assert.equal(game.run('combat.event'), null);
  assert.equal(game.enemies().length, 0);
  assert.equal(game.run('sim.strikes.length'), 0);
  game.stopSpawns();
  for (let i = 0; i < Math.ceil(shot.at / dt) + 1; i++) game.step();
  assert.equal(game.run('sim.p.hp'), game.run('fieldHull'), 'No pre-reset shell may hit the restarted player');
});

test('shepherd protection reduces damage without stacking or protecting itself', () => {
  const game = harness('range');
  const shepherd = findEnemy(game, 'shepherd');
  Object.assign(shepherd, { x: 4, z: 0, hp: 20 });
  const second = { ...shepherd, z: 1 };
  const ally = { ...fillers(1)[0], x: 4.5, z: 0.5, hp: 20 };
  const distant = { ...ally, x: -14, z: -7 };
  const hit = (enemy, continuous) => {
    const before = enemy.hp;
    game.damage(enemy, 1, continuous);
    return before - enemy.hp;
  };
  game.replace([shepherd, ally, distant]);
  game.step();
  const protectedHit = hit(ally);
  assert.ok(protectedHit > 0 && protectedHit < hit(distant), 'Nearby allies take reduced but nonzero damage');
  assert.equal(hit(shepherd), 1, 'A lone shepherd does not shield itself');
  game.replace([shepherd, second, ally, distant]);
  game.step();
  assert.ok(Math.abs(hit(ally) - protectedHit) < 1e-9, 'A second aura cannot stack');
  const dot = hit(ally, true);
  assert.ok(dot > 0 && dot <= 1, 'Continuous damage cannot become immunity or amplification');
  game.damage(shepherd, 1000);
  game.damage(second, 1000);
  game.deaths();
  game.step();
  assert.equal(hit(ally), 1, 'Allies lose all protection when both shepherds are gone');
});

test('a splitter death makes two smaller mites, and their deaths do not recurse', () => {
  const game = harness('range');
  const splitter = findEnemy(game, 'splitter');
  const parentHP = splitter.hp;
  const score = game.run('score');
  game.damage(splitter, 1000);
  game.deaths();
  const children = [...game.enemies()];
  assert.equal(children.length, 2);
  assert.equal(game.run('score'), score + 1, 'Only the parent was defeated');
  assert.ok(children.every(e => kindOf(e) === 'mite' && !e.charger && e.hp > 0 && e.hp < parentHP));
  game.deaths();
  assert.deepEqual([...game.enemies()], children, 'Processing deaths again must not reproduce the parent');
  for (const e of children) game.damage(e, 1000);
  game.deaths();
  assert.equal(game.enemies().length, 0, 'Mites must not produce children of their own');
});

test('defeating mites does not award score or lethal research observations', () => {
  const game = harness('range');
  const [mite, normal] = fillers(2).map(e => ({ ...e, hp: 1, chill: 1, acidUntil: 1 }));
  mite.kind = 'mite';
  game.replace([mite, normal]);
  game.run('combatZone("gravity", -12, -6, 2, 1);');
  const lethalArc = game.run('e => combatDamage(e, e.hp, true)');
  const credit = () => game.run('JSON.stringify({ score, ...observations })');
  const before = credit();
  assert.equal(lethalArc(mite), true, 'A noncredit enemy must still take lethal damage');
  game.deaths();
  assert.equal(credit(), before);
  assert.equal(lethalArc(normal), true);
  game.deaths();
  const observed = JSON.parse(credit());
  assert.equal(observed.score, 1);
  for (const discipline of ['gravity', 'electrical', 'cryo', 'chemical', 'kinetic']) {
    assert.equal(observed[discipline], 1, `${discipline} still credits eligible defeats`);
  }
});

test('Brittle Specimen saves its cast for an eligible nonmite', () => {
  const game = harness('range');
  const [mite, normal] = fillers(2);
  Object.assign(mite, { kind: 'mite', x: 3, z: 0, hp: 1, bornAt: 0 });
  Object.assign(normal, { x: 4, z: 0, hp: mite.hp / 2 });
  game.replace([mite]);
  game.stopSpawns();
  game.run("activeProtocol = 'cryo2';");
  game.step();
  assert.ok(!mite.brittle && !mite.chill, 'A lone mite cannot consume the cast');
  const retry = game.run('protocolField.next - sim.time');
  assert.ok(retry < game.run('PROTOCOL_PERIOD.cryo2'), 'An empty scan must not spend the full cooldown');
  game.replace([mite, normal]);
  assert.ok(stepUntil(game, Math.ceil(retry / dt) + 2, () => normal.brittle && normal.chill > 0),
    'The wounded nonmite must receive the cast on retry, despite the nearer and healthier mite');
  assert.ok(!mite.brittle && !mite.chill);
});

function fillers(count) {
  return Array.from({ length: count }, () => ({
    x: -12, z: -6, hp: 100, charger: false, burn: 0, phase: 'rest',
    timer: Infinity, chargeCD: Infinity, stride: 1,
  }));
}

test('splitter children use only available live slots', () => {
  const game = harness('range');
  const splitter = findEnemy(game, 'splitter');
  const crowd = fillers(cap - 1);
  game.replace([...crowd, splitter]);
  game.damage(splitter, 1000);
  game.deaths();
  assert.ok(game.enemies().length <= cap);
  assert.ok(crowd.every(e => game.enemies().includes(e)), 'Child spawns must not recycle existing enemies');
  assert.ok(game.enemies().filter(e => kindOf(e) === 'mite').length <= 1);
});

function watchMother(game, mother, onFrame) {
  // Isolate the lifetime of this parent from neighbors, offers, death, and weapon fire.
  game.run('sim.p.inv = Infinity;');
  for (let frame = 0; frame < 58 * 60; frame++) {
    game.step();
    if (game.offer()) assert.equal(game.skip(), true);
    assert.ok(game.enemies().includes(mother) && mother.hp > 0, 'The original mother stays alive');
    onFrame(game.enemies(), frame);
  }
}

test('a broodmother breeds periodically but stops even when its mites are killed', () => {
  const game = harness('flats');
  const mother = findEnemy(game, 'broodmother');
  const birthFrames = [];
  watchMother(game, mother, (enemies, frame) => {
    const mites = enemies.filter(e => e !== mother);
    if (!mites.length) return;
    assert.ok(mites.every(e => kindOf(e) === 'mite' && e.hp > 0));
    birthFrames.push(frame);
    for (const mite of mites) game.damage(mite, 1000);
    game.deaths();
    assert.equal(game.enemies().length, 1, 'Killing a brood must not itself make more mites');
  });
  assert.ok(birthFrames.length >= 2, 'The same mother should breed on separate ticks');
  const largestGap = Math.max(...birthFrames.slice(1).map((frame, i) => frame - birthFrames[i]));
  assert.ok(58 * 60 - birthFrames.at(-1) > largestGap * 2, 'Breeding must stop, not resume when the brood is gone');
});

test('a broodmother at the live cap cannot breed by displacing existing enemies', () => {
  const game = harness('flats');
  const mother = findEnemy(game, 'broodmother');
  const crowd = fillers(cap - 1);
  game.replace([mother, ...crowd]);
  watchMother(game, mother, enemies => assert.equal(enemies.length, cap));
  assert.ok(crowd.every(e => game.enemies().includes(e)));
  assert.ok(game.enemies().every(e => kindOf(e) !== 'mite'));
});

test('Range artillery escorts use more than one perimeter lane across seeds', () => {
  const lanes = new Set();
  let mixedPacks = 0;
  for (let i = 1; i <= 16; i++) {
    const game = harness('range', Math.imul(i, 0x9e3779b9) >>> 0);
    const [halfX, halfZ] = game.run('[sim.site.halfX, sim.site.halfZ]');
    let escorts = [];
    for (let wave = 0; wave < 4 && !escorts.length; wave++) {
      for (let second = 1; second < waveSeconds && !escorts.length; second++) {
        const pack = game.sample(second);
        if (game.run('combat.event') === 'encirclement' || !pack.some(e => kindOf(e) === 'artillery')) continue;
        escorts = pack.filter(e => kindOf(e) === 'normal');
      }
      if (!escorts.length) game.advance();
    }
    if (escorts.length) mixedPacks++;
    for (const { x, z } of escorts) lanes.add(Math.abs(x / halfX) > Math.abs(z / halfZ)
      ? `x${Math.sign(x)}` : `z${Math.sign(z)}`);
  }
  assert.ok(mixedPacks > 1, 'Sample several artillery packs with ordinary escorts');
  assert.ok(lanes.size > 1, 'An artillery entry must not leave its escorts using a default edge');
});

for (const site of sites) {
  test(`${site}: a tighter threat budget buys fewer opening reinforcements`, () => {
    function spawn(budget = 'combat.tuning.budget') {
      const game = harness(site);
      const available = game.run(budget);
      assert.ok(Number.isFinite(available) && available >= 1);
      game.run(`combatSpawn({ ...combat.tuning, budget: ${available} }, () => false)`);
      return game.enemies().length;
    }
    const small = spawn('1');
    assert.ok(small >= 1, 'The smallest positive budget can buy a basic enemy');
    assert.ok(spawn() > small, 'The ordinary budget can buy more than a one-unit budget');
  });

  test(`${site}: a favored artillery unit must spend its full threat cost`, () => {
    const game = harness(site);
    const cost = game.run('combatKinds.artillery.cost');
    assert.ok(cost > game.run('combatKinds.normal.cost'), 'An artillery costs more than an ordinary enemy');
    const spawn = game.run(`budget => {
      sim.enemies.length = 0;
      combat.event = 'barrage';
      combatSpawn({ ...combat.tuning, budget }, () => false);
      return sim.enemies;
    }`);
    const short = spawn(cost - 1);
    assert.ok(short.length && short.every(e => kindOf(e) !== 'artillery'), 'A short budget cannot buy the favorite');
    assert.deepEqual(Array.from(spawn(cost), kindOf), ['artillery'], 'One battery spends the entire exact-cost budget');
  });

  test(`${site}: overtime changes composition without unbounded tuning or live pressure`, () => {
    const game = harness(site);
    const opening = new Set(), later = new Set();
    for (let wave = 0; wave < 8; wave++) {
      for (let second = 1; second < waveSeconds; second++) {
        for (const e of game.sample(second)) {
          assert.ok(knownKinds.has(kindOf(e)), `Unexpected enemy kind ${kindOf(e)}`);
          assert.equal(typeof e.charger, 'boolean', 'Keep the legacy charger flag');
          (wave === 0 ? opening : later).add(kindOf(e));
        }
      }
      game.advance();
    }
    assert.ok(opening.has('normal') && opening.has('charger') && opening.has('artillery'));
    assert.ok(specials.every(kind => later.has(kind) || opening.has(kind)), 'All four archetypes must join regular play');
    assert.ok(specials.some(kind => later.has(kind) && !opening.has(kind)), 'Later waves must introduce different composition');

    function ceilingAt(wave) {
      while (game.run('combat.wave') < wave) game.advance();
      const profile = [];
      for (let i = 0; i < 12; i++) {
        profile.push(game.run('combat.tuning'));
        game.advance();
      }
      for (const { budget, interval } of profile) {
        assert.ok([budget, interval].every(n => Number.isFinite(n) && n > 0));
      }
      return [
        Math.max(...profile.map(p => p.budget)),
        Math.min(...profile.map(p => p.interval)),
      ];
    }
    const settled = ceilingAt(60);
    assert.deepEqual(ceilingAt(600), settled, 'Overtime must eventually stop escalating the tuning ceiling');
    game.run(`for (let i = 0; i < 2 * ${cap}; i++) {
      combatSpawn(combat.tuning, () => false);
      if (sim.enemies.length > ${cap}) throw new Error('Live cap exceeded');
    }`, { timeout: 2000 });
    assert.ok(game.enemies().length > 0, 'Late-wave reinforcements still arrive');
  });
}

test('wave event windows are deterministic, temporary, and change the spawn mix', () => {
  function oppositeLanes(pack) {
    return pack.some((a, i) => pack.slice(i + 1).some(b => a.x * b.x + a.z * b.z < 0));
  }
  function sampleEvents(site, seed) {
    const game = harness(site, seed);
    const windows = new Map();
    const counts = new Map();
    const approaches = new Map();
    const cost = game.run('kind => combatKinds[kind]?.cost');
    for (let wave = 0; wave < 12; wave++) {
      for (let second = 1; second < waveSeconds; second++) {
        const enemies = game.sample(second);
        const event = game.run('combat.event');
        const budget = game.run('combat.tuning.budget');
        const spent = enemies.reduce((total, e) => total + cost(kindOf(e)), 0);
        assert.ok(spent <= budget, `${event ?? 'ordinary'} spawns must fit the wave's weighted threat budget`);
        if (!windows.has(event)) windows.set(event, []);
        windows.get(event).push(wave * waveSeconds + second);
        if (!counts.has(wave)) counts.set(wave, new Map());
        const byEvent = counts.get(wave);
        if (!byEvent.has(event)) byEvent.set(event, []);
        byEvent.get(event).push(...enemies.map(kindOf));
        if (!approaches.has(wave)) approaches.set(wave, new Map());
        const lanes = approaches.get(wave);
        if (!lanes.has(event)) lanes.set(event, []);
        lanes.get(event).push(oppositeLanes(enemies));
      }
      game.advance();
    }
    return { windows, counts, approaches };
  }
  const range = sampleEvents('range', 37);
  const flats = sampleEvents('flats', 91);
  const { windows, counts } = range;
  assert.deepEqual(windows, flats.windows, 'Windows follow the clock, not geography or the RNG');
  for (const id of ['stampede', 'encirclement', 'barrage', 'breeding-season']) {
    const starts = windows.get(id);
    assert.ok(starts?.length > 1, `${id} should last long enough to affect several spawns`);
    assert.ok(starts.some(time => time % waveSeconds < waveSeconds - 1 && !starts.includes(time + 1)),
      `${id} must leave its active window before a wave ends`);
  }
  assert.ok(windows.has(null), 'Leave ordinary combat between events');
  function proportion(kinds, eligible) {
    assert.ok(kinds.length, 'A spawn sample cannot be empty');
    return kinds.filter(kind => eligible.includes(kind)).length / kinds.length;
  }
  for (const [site, { approaches }] of [['range', range], ['flats', flats]]) {
    const comparable = [...approaches.values()].filter(events => events.has('encirclement') && events.has(null));
    assert.ok(comparable.length > 0, `${site}: observe ordinary and Encirclement approaches in the same wave`);
    const combine = event => comparable.flatMap(events => events.get(event));
    assert.ok(proportion(combine('encirclement'), [true]) > proportion(combine(null), [true]),
      `${site}: Encirclement should send more packs from opposing directions against the centered player`);
  }
  for (const [id, favored] of [
    ['barrage', ['artillery']],
    ['stampede', ['charger']],
    ['breeding-season', ['broodmother', 'splitter', 'mite']],
  ]) {
    const comparable = [...counts.values()].filter(events => events.has(id) && events.has(null));
    assert.ok(comparable.length > 0, `Observe ordinary and ${id} spawns in the same wave`);
    const combine = event => comparable.flatMap(events => events.get(event));
    assert.ok(proportion(combine(id), favored) > proportion(combine(null), favored),
      `${id} should favor ${favored.join('/')} instead of just increasing volume`);
  }

  const restarted = harness('range');
  const duringEvent = windows.get('barrage')[0];
  while (restarted.run('combat.wave') < Math.floor(duringEvent / waveSeconds)) restarted.advance();
  restarted.sample(duringEvent % waveSeconds);
  assert.equal(restarted.run('combat.event'), 'barrage');
  restarted.reset();
  assert.equal(restarted.run('combat.event'), null, 'Reset must clear an active event');
});
