const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
function section(start, end, after = 0) {
  const from = source.indexOf(start, after);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Expected ${start} before ${end}`);
  return source.slice(from, to);
}
const rules = new vm.Script(section('const combatWaves', 'const labKitPicker'));
const controls = new vm.Script([
  section('function queueFieldDecision(', 'function fieldButton('),
  section("document.addEventListener('keydown', event => {", 'function screenInput(', source.indexOf('function drawFieldOffer(')),
].join('\n'));
const dt = 1 / 60;
const slotLimit = 6;
const rankLimit = 10;
const tiers = ['common', 'uncommon', 'rare', 'epic', 'legendary'];

const deliveries = ['drift', 'reverse-rail', 'bank-shot', 'split-shell', 'crossfire', 'escort'];
const payloads = ['pool', 'trail', 'cryo', 'acid', 'charge', 'unstable'];
const payloadMods = ['splash', 'flare-trail', 'cold-front', 'etch', 'return-current', 'aftershock'];
const reactions = ['blast', 'arc', 'shards', 'mines', 'implosion', 'infection'];
const reactionMods = ['wide-pulse', 'third-arc', 'splinter', 'mine-shards', 'rebound', 'twin-culture'];
const legacy = new Set(['dash-arc', 'salvage', ...deliveries, ...payloadMods, ...reactionMods]);
const stock = { site: 'range', kit: 1, payload: 'pool', reaction: 'blast', seed: 37 };
const builds = deliveries.map((_, kit) => ({
  site: kit % 2 ? 'range' : 'flats', kit, payload: payloads[kit], reaction: reactions[kit], seed: 37,
}));

function harness({ site, kit, payload, reaction, seed }, withControls = false) {
  let entropy = seed, onKeyDown, held, pressed = false;
  const results = [];
  const context = vm.createContext({
    kit, score: 0, shake: 0, activeProtocol: 'none', dt,
    random() {
      entropy = (Math.imul(entropy, 1664525) + 1013904223) >>> 0;
      return entropy / 2 ** 32;
    },
    isHeld: action => action === held,
    wasPressed: action => action === 'action' && pressed,
    targetingMode: () => 'proximity',
    payloadMode: () => payload,
    reactionMode: () => reaction,
    usesCryo: () => payload === 'cryo',
    usesTrail: () => payload === 'trail',
    usesArc: () => reaction === 'arc',
    usesShards: () => reaction === 'shards',
    fx() {},
    sound() {},
    noise() {},
    finish: won => results.push(won),
    // Exercise the production keyboard listener without loading a DOM or renderer.
    fieldDialog: { hidden: true },
    state: 'playing',
    document: { addEventListener(type, listener) { if (type === 'keydown') onKeyDown = listener; } },
    HTMLElement: class {},
  });
  rules.runInContext(context);
  const run = code => vm.runInContext(code, context);
  const value = code => JSON.parse(run(`JSON.stringify(${code})`));
  const reset = run('site => resetCombat(site)');
  const resolve = run('action => resolveOffer(action)');
  const rank = run('id => combatModRank(id)');
  // These tests own the offer and controls, not the encounter's clear condition.
  const clearedOffer = run(`() => {
    sim.enemies.length = 0;
    combat.offerEntropy = random() * 4294967296;
    combatOffer();
  }`);
  const tick = run('frames => { for (let i = 0; i < frames; i++) stepCombat(dt); }');
  if (withControls) {
    run('let renderedFieldOffer = null, fieldDecision = null;');
    controls.runInContext(context);
  }
  reset(site);
  return {
    run, value, rank, resolve, reset, tick, results,
    offerAfterClear(wave) {
      assert.equal(run('combat.wave'), wave - 1, `Enter Wave ${wave} through real resolution`);
      clearedOffer();
      const offer = value('fieldOffer');
      assert.equal(offer?.wave, wave);
      assert.equal(offer.canExtract, wave >= 3);
      return offer.choices;
    },
    firstWave(newSeed) {
      entropy = newSeed;
      reset(site);
      run('sim.p.hp = 3;');
      return this.offerAfterClear(1);
    },
    dashRight() {
      held = 'right';
      pressed = true;
      tick(1);
      pressed = false;
      held = undefined;
    },
    walkRight(frames) {
      held = 'right';
      tick(frames);
      held = undefined;
    },
    key(code) {
      let handled = false;
      onKeyDown({ code, preventDefault() { handled = true; } });
      return handled;
    },
  };
}

function checkHand(choices, wave, owned, rarities) {
  const eligible = owned.size < slotLimit ? Infinity : [...owned.values()].filter(rank => rank < rankLimit).length;
  assert.equal(choices.length, Math.min(3, eligible), `Wave ${wave} has the wrong number of eligible options`);
  assert.equal(new Set(choices.map(choice => choice.id)).size, choices.length, `Wave ${wave} has duplicate options`);
  for (const choice of choices) {
    assert.ok(choice.id && choice.name && choice.detail, `Wave ${wave} needs usable experiment descriptions`);
    if (owned.size === slotLimit) assert.ok(owned.has(choice.id), `Wave ${wave} exceeds the six-effect limit`);
    assert.ok((owned.get(choice.id) ?? 0) < rankLimit, `Wave ${wave} reoffered maxed ${choice.id}`);
    assert.ok(tiers.includes(choice.rarity), `${choice.id} has an unknown rarity: ${choice.rarity}`);
    if (rarities.has(choice.id)) assert.equal(choice.rarity, rarities.get(choice.id), `${choice.id} changed rarity`);
    else rarities.set(choice.id, choice.rarity);
  }
}

const firstUnowned = (choices, owned) => choices.findIndex(choice => !owned.has(choice.id));

test('both sites pause combat for offers and repeat the same seeded offers', () => {
  function play(site) {
    const game = harness({ ...stock, site });
    const owned = new Map(), rarities = new Map();
    return [1, 2, 3, 4, 5, 6].map(wave => {
      const choices = game.offerAfterClear(wave);
      checkHand(choices, wave, owned, rarities);
      const now = game.run('sim.time');
      game.tick(60);
      assert.equal(game.run('sim.time'), now, 'An open offer pauses the combat clock');
      const index = (wave - 1) % choices.length;
      assert.ok(game.resolve(index));
      const { id } = choices[index];
      owned.set(id, (owned.get(id) ?? 0) + 1);
      return choices.map(({ id, rarity }) => [id, rarity]);
    });
  }
  for (const site of ['range', 'flats']) assert.deepEqual(play(site), play(site));
});

test('1/2/3 select just one experiment; C continues unchanged and X extracts from Wave 3', () => {
  const game = harness(stock, true);
  const present = wave => {
    const choices = game.offerAfterClear(wave);
    game.run('fieldDialog.hidden = false; renderedFieldOffer = fieldOffer;');
    return choices;
  };
  const first = present(1);
  assert.equal(game.key('KeyX'), false);
  assert.equal(game.key('Digit4'), false);
  assert.equal(game.key('Digit3'), true);
  assert.equal(game.key('Digit1'), false, 'A second key cannot replace the queued selection');
  game.run('update(dt);');
  assert.deepEqual(game.value('fieldMods.map(({ id, rank }) => [id, rank])'), [[first[2].id, 1]]);
  assert.equal(game.resolve(1), false, 'A consumed offer cannot be selected twice');
  present(2);
  assert.equal(game.key('KeyX'), false);
  assert.equal(game.key('KeyC'), true);
  game.run('update(dt);');
  assert.deepEqual(game.value('fieldMods.map(({ id, rank }) => [id, rank])'), [[first[2].id, 1]]);
  assert.equal(game.run('combat.wave'), 2);
  present(3);
  assert.equal(game.key('KeyX'), true);
  game.run('update(dt);');
  assert.deepEqual(game.results, [true]);
  assert.equal(game.run('combat.done'), true);
  assert.equal(game.run('fieldOffer'), null);
});

function sampleDiscoveries(build, count, observe) {
  const game = harness(build);
  for (let sample = 0; sample < count; sample++) {
    const seed = Math.imul(sample + 1, 0x9e3779b9) >>> 0;
    let choices = game.firstWave(seed);
    for (let wave = 1; wave <= 4; wave++) {
      observe(choices, wave, seed);
      if (wave < 4) {
        assert.ok(game.resolve('skip'));
        choices = game.offerAfterClear(wave + 1);
      }
    }
  }
}

test('fresh runs discover the original fitted effects and at least 18 new shared effects of static rarity', () => {
  const rarities = new Map();
  const pools = builds.map(build => {
    const fitted = new Set(['dash-arc', 'salvage', deliveries[build.kit],
      payloadMods[payloads.indexOf(build.payload)], reactionMods[reactions.indexOf(build.reaction)]]);
    const seen = new Set(), early = new Set();
    sampleDiscoveries(build, 256, (choices, wave) => {
      checkHand(choices, wave, new Map(), rarities);
      for (const { id } of choices) {
        assert.ok(!legacy.has(id) || fitted.has(id), `Kit ${build.kit} offered incompatible ${id}`);
        seen.add(id);
        if (wave === 1 && !legacy.has(id)) early.add(id);
      }
    });
    for (const id of fitted) assert.ok(seen.has(id), `Kit ${build.kit} lost its fitted ${id}`);
    return { seen, early };
  });
  const shared = key => [...pools[0][key]].filter(id => !legacy.has(id) && pools.every(pool => pool[key].has(id)));
  assert.ok(shared('early').length >= 6, 'Expected six new shared effects in the first-wave discovery pool');
  assert.ok(shared('seen').length >= 18, `Only ${shared('seen').length} new effects appeared across all six kits`);
  for (const id of ['satellite', 'repair']) assert.ok(shared('seen').includes(id), `${id} must be universal`);
  assert.deepEqual([...new Set(rarities.values())].sort(), [...tiers].sort());
});

test('rare discoveries have less weight per experiment in a seeded pool with no owned mods', () => {
  const rarities = new Map(), counts = new Map();
  sampleDiscoveries(stock, 1024, (choices, wave) => {
    if (wave !== 4) return;
    checkHand(choices, wave, new Map(), rarities);
    for (const { id } of choices) counts.set(id, (counts.get(id) ?? 0) + 1);
  });
  // Normalize by the number of effects in each band, not the size of the band.
  const mean = (...band) => {
    const ids = [...counts.keys()].filter(id => band.includes(rarities.get(id)));
    assert.ok(ids.length, `Did not sample the ${band.join('/')} band`);
    return ids.reduce((total, id) => total + counts.get(id), 0) / ids.length;
  };
  assert.ok(mean('common') > mean('legendary'), 'A common effect should be discovered more often than a legendary effect');
  assert.ok(mean('common', 'uncommon') > mean('epic', 'legendary'),
    'The more accessible rarity band should be sampled more often per effect');
});

for (const site of ['range', 'flats']) {
  test(`${site}: 60 picks max six effects, then allow continuing and extracting`, () => {
    const game = harness({ ...stock, site });
    const owned = new Map(), rarities = new Map();
    for (let wave = 1; wave <= slotLimit * rankLimit; wave++) {
      game.run('sim.p.hp = 3;');
      const choices = game.offerAfterClear(wave);
      checkHand(choices, wave, owned, rarities);
      const unowned = firstUnowned(choices, owned);
      // Max each owned upgrade when possible to exercise hands with only one or two eligible effects.
      const index = unowned >= 0 ? unowned : choices.reduce((best, choice, i) =>
        owned.get(choice.id) > owned.get(choices[best].id) ? i : best, 0);
      const { id } = choices[index];
      const rank = (owned.get(id) ?? 0) + 1;
      assert.equal(game.rank(id), rank - 1);
      assert.ok(game.resolve(index));
      assert.equal(game.resolve((index + 1) % 3), false, 'A completed wave cannot grant a second pick');
      owned.set(id, rank);
      assert.deepEqual(game.value('fieldMods.map(({ id, rank }) => [id, rank]).sort()'), [...owned].sort(),
        `Wave ${wave} must store one entry per effect, with no rank above ten`);
    }
    assert.equal(owned.size, slotLimit);
    assert.ok([...owned.values()].every(rank => rank === rankLimit));
    checkHand(game.offerAfterClear(61), 61, owned, rarities);
    assert.equal(game.resolve(0), false, 'There are no upgrades to authorize after maxing all six ranks');
    assert.ok(game.resolve('skip'), 'Maxed players can continue');
    checkHand(game.offerAfterClear(62), 62, owned, rarities);
    assert.ok(game.resolve('extract'), 'Maxed players can extract');
    assert.deepEqual(game.results, [true]);
    assert.equal(game.resolve('extract'), false);
    game.reset(site);
    assert.deepEqual(game.value('[sim.time, combat.wave, combat.done, fieldOffer, fieldMods.length]'), [0, 0, false, null, 0]);
    for (const id of owned.keys()) assert.equal(game.rank(id), 0, `A new run retained ${id}`);
    checkHand(game.offerAfterClear(1), 1, new Map(), rarities);
  });
}

function seek(game, id) {
  const nextWave = game.run('combat.wave + 1');
  for (let wave = nextWave; wave < nextWave + 256; wave++) {
    const choices = game.offerAfterClear(wave);
    const index = choices.findIndex(choice => choice.id === id);
    if (index >= 0) return { index, rarity: choices[index].rarity };
    assert.ok(game.resolve('skip'));
  }
  assert.fail(`Never offered ${id} at rank ${game.rank(id)}`);
}

test('a fitted legacy experiment can reach rank ten before the other five slots are filled', () => {
  const game = harness(stock);
  const id = 'reverse-rail';
  assert.equal(game.rank(id), 0);
  let rarity;
  for (let rank = 1; rank <= rankLimit; rank++) {
    const next = seek(game, id);
    rarity ??= next.rarity;
    assert.ok(tiers.includes(rarity));
    assert.equal(next.rarity, rarity);
    assert.ok(game.resolve(next.index));
    assert.equal(game.rank(id), rank);
    assert.deepEqual(game.value('fieldMods.map(({ id, rank }) => [id, rank])'), [[id, rank]]);
  }
  assert.ok(game.offerAfterClear(game.run('combat.wave + 1')).every(choice => choice.id !== id));
});

function addEnemy(game, x, z, properties = {}) {
  const enemy = {
    x, z, hp: 10_000, charger: false, angle: 0, phase: 'rest', timer: Infinity,
    chargeCD: Infinity, stride: 1, burn: 0, chill: 0, ...properties,
  };
  game.run('enemy => sim.enemies.push(enemy)')(enemy);
  return enemy;
}

function selectSerializedOffer(game, id, rank) {
  const { index } = seek(game, id);
  const offered = game.value(`fieldOffer.choices[${index}]`);
  assert.equal(offered.rank, rank);
  assert.ok(game.resolve(index));
  return offered.detail;
}

function assertPreviewSeconds(detail, actual, message) {
  const shown = [...detail.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b/gi)]
    .map(match => Number(match[1]));
  assert.ok(shown.includes(Number(actual.toFixed(2))), `${message}: expected ${actual}s in "${detail}"`);
}

test('Public Address Relay offers show the cooldown after a successful relay', () => {
  const game = harness(stock);
  for (const rank of [1, 2]) {
    const detail = selectSerializedOffer(game, 'relay', rank);
    const target = addEnemy(game, 2, 0);
    const cooldown = game.run(`(() => {
      experiments.relay = sim.time;
      combatRelay({ x: 0, z: 0 }, combatModStats('relay'));
      return experiments.relay - sim.time;
    })()`);
    assert.ok(target.burn > 0, 'Measure a successful relay, not the no-target retry');
    assertPreviewSeconds(detail, cooldown, `Relay rank ${rank}`);
  }
});

test('Recovery Winch offers show the successful pull interval and lower range bound', () => {
  const game = harness(stock);
  function attempt(distance) {
    game.run('sim.enemies.length = 0; experiments.harpoon = sim.time;');
    const target = addEnemy(game, distance, 0);
    game.run('combatHarpoon()');
    return { pulled: target.x < distance, interval: game.run('experiments.harpoon - sim.time') };
  }
  for (const rank of [1, 2]) {
    const detail = selectSerializedOffer(game, 'harpoon', rank);
    // Accept either a distance range or an explicitly labeled minimum.
    const lowerBound = detail.match(/(?:\b(?:min(?:imum)?(?:\s+(?:range|distance))?|at least)\s*:?\s*|≥\s*)(\d+(?:\.\d+)?)/i)
      ?? detail.match(/\b(\d+(?:\.\d+)?)\s*(?:(?:[-–—]|\bto\b)\s*\d|(?:units?\s+)?min(?:imum)?\b)/i);
    assert.ok(lowerBound, `Winch rank ${rank} needs a minimum distance in "${detail}"`);
    const minimum = Number(lowerBound[1]);
    // Probe live targeting rather than duplicating the distance or timer literals.
    assert.equal(attempt(minimum - 0.001).pulled, false, 'The winch cannot pull just inside its minimum distance');
    const atMinimum = attempt(minimum);
    assert.ok(atMinimum.pulled, 'The winch can pull at the displayed minimum distance');
    assertPreviewSeconds(detail, atMinimum.interval, `Winch rank ${rank}`);
  }
});

test('satellite changes real autonomous damage at ranks 1, 2, 5, and 10 without changing rarity', () => {
  const game = harness(stock);
  function damage() {
    game.run('combat.spawn = combat.fire = combat.special = Infinity;');
    const targets = [addEnemy(game, 2.25, 0), addEnemy(game, -2.25, 0)];
    game.tick(24 * 60);
    return targets.reduce((total, target) => total + 10_000 - target.hp, 0);
  }
  let previous = damage(), rarity;
  assert.equal(previous, 0);
  for (let rank = 1; rank <= rankLimit; rank++) {
    const next = seek(game, 'satellite');
    rarity ??= next.rarity;
    assert.ok(tiers.includes(rarity));
    assert.equal(next.rarity, rarity);
    assert.ok(game.resolve(next.index));
    assert.equal(game.rank('satellite'), rank);
    if ([1, 2, 5, 10].includes(rank)) {
      const current = damage();
      assert.ok(current > previous, `Rank ${rank} should increase damage dealt in the same autonomous combat window`);
      previous = current;
    }
  }
  assert.ok(game.offerAfterClear(game.run('combat.wave + 1')).every(choice => choice.id !== 'satellite'),
    'A rank-ten experiment cannot be upgraded even with free slots');
  game.reset('range');
  assert.equal(game.rank('satellite'), 0);
  assert.equal(damage(), 0, 'Reset must remove the installed autonomous effect, not only its displayed rank');
});

test('finding the same satellite on different seeds does not roll its potency', () => {
  function firstPulse(seed) {
    const game = harness({ ...stock, seed });
    const { index, rarity } = seek(game, 'satellite');
    assert.ok(game.resolve(index));
    game.run('combat.spawn = combat.fire = combat.special = Infinity;');
    const target = addEnemy(game, 2.25, 0);
    const before = target.hp;
    for (let frame = 0; frame < 24 * 60 && target.hp === before; frame++) game.tick(1);
    assert.ok(target.hp < before, 'The rank-one satellite should actually strike');
    return { rarity, damage: before - target.hp };
  }
  assert.deepEqual(firstPulse(37), firstPulse(841));
});

test('repair recovers hull at selection, not just from seeing or skipping the offer', () => {
  for (const select of [false, true]) {
    const game = harness(stock);
    const maxHp = game.run('sim.p.hp');
    game.run('sim.p.hp = 2;');
    const { index } = seek(game, 'repair');
    assert.equal(game.run('sim.p.hp'), 2, 'Seeing a repair offer must not heal the hull');
    assert.ok(game.resolve(select ? index : 'skip'));
    const hp = game.run('sim.p.hp');
    assert.equal(game.rank('repair'), Number(select));
    if (select) assert.ok(hp > 2 && hp <= maxHp, 'Selecting repair must heal without overfilling the hull');
    else assert.equal(hp, 2, 'Skipping repair must leave the hull unchanged');
  }
});

test('other new experiments change live movement, statuses, or ordnance beyond damage ranks', () => {
  function probe(game) {
    game.run('combat.spawn = Infinity; combat.fire = combat.special = 0; sim.p.hp = 3;');
    addEnemy(game, 2.5, 1, { charger: true, phase: 'pursue' });
    addEnemy(game, 5, -1);
    const marked = addEnemy(game, 4, 1, { hp: 0.1, charger: true, burn: 4 });
    const behavior = new Set();
    game.dashRight();
    for (let step = 0; step < 60; step++) {
      if (step === 2) marked.hp = 0;
      if (step === 10) addEnemy(game, game.run('sim.p.x'), game.run('sim.p.z'), { hp: 30 });
      game.tick(12);
      for (const state of game.value(`[
        'zones:' + sim.zones.map(zone => [zone.kind, zone.r].join(':')).sort().join('/'),
        'strikes:' + sim.strikes.map(strike => strike.kind).sort().join('/'),
        ...(sim.mines.length ? ['mine'] : []),
        ...sim.enemies.flatMap(e => [
          ...(e.burn > 0 ? ['burn'] : []), ...(e.chill > 0 ? ['chill'] : []),
          ...(e.acidUntil > sim.time ? ['acid'] : []), ...(e.infectedUntil > sim.time ? ['infection'] : []),
        ])
      ]`)) behavior.add(state);
      // Capture player movement and defense, not weapon damage or the experiment's labels.
      if (step < 18) behavior.add(`${step}:${game.value('[sim.p.x, sim.p.z, sim.p.hp, sim.p.dashCD, sim.p.inv]')}`);
    }
    return [...behavior].sort();
  }
  function play(id, { seed, wave }, select) {
    const game = harness(stock);
    let choices = game.firstWave(seed);
    for (let next = 2; next <= wave; next++) {
      assert.ok(game.resolve('skip'));
      choices = game.offerAfterClear(next);
    }
    const index = choices.findIndex(choice => choice.id === id);
    assert.ok(index >= 0, `Could not reproduce the offer for ${id}`);
    assert.ok(game.resolve(select ? index : 'skip'));
    return probe(game);
  }
  const candidates = new Map();
  sampleDiscoveries(stock, 32, (choices, wave, seed) => {
    for (const { id } of choices) {
      if (!legacy.has(id) && id !== 'satellite' && id !== 'repair' && !candidates.has(id)) {
        candidates.set(id, { seed, wave });
      }
    }
  });
  let changed = 0;
  for (const [id, origin] of candidates) {
    const before = play(id, origin, false);
    const after = play(id, origin, true);
    if (before.length !== after.length || before.some((state, i) => state !== after[i])) changed++;
    if (changed >= 2) break;
  }
  assert.ok(changed >= 2, 'At least two more new experiments should change live behavior in a dash, fight, or impact');
});

function isolatedCombat(mods, build = stock) {
  const game = harness(build);
  const equip = game.run(`(id, rank) => {
    const mod = eligibleFieldMods().find(candidate => candidate.id === id);
    if (!mod) return false;
    fieldMods.push({ ...mod, rank });
    return true;
  }`);
  for (const [id, rank] of Object.entries(mods)) assert.ok(equip(id, rank), `Missing fixture experiment ${id}`);
  game.run('combat.spawn = combat.fire = combat.special = Infinity;');
  return game;
}

function consecutiveDashes(game) {
  game.dashRight();
  game.tick(89);
  const secondOrigin = game.run('sim.p.x');
  game.dashRight(); // The first frame on which rank-ten Afterburn is ready again.
  assert.ok(game.run('sim.p.x') > secondOrigin, 'The second dash must start 1.5 seconds after the first');
  return secondOrigin;
}

test('consecutive Afterburn dashes let both decoys blast once at their own expiry', () => {
  const game = isolatedCombat({ afterburn: 10, decoy: 10 });
  const secondOrigin = consecutiveDashes(game);
  const first = addEnemy(game, 0, 1.8, { hp: 20 });
  const second = addEnemy(game, secondOrigin, 1.8, { hp: 20 });
  game.tick(6);
  assert.ok(first.hp < 20, 'The first decoy must still blast after the second dash starts');
  assert.equal(second.hp, 20, 'The second decoy has not reached its own expiry');
  const firstAfterBlast = first.hp;
  game.tick(96);
  assert.ok(second.hp < 20, 'The second decoy must also blast when it expires');
  const secondAfterBlast = second.hp;
  game.tick(30);
  assert.deepEqual([first.hp, second.hp], [firstAfterBlast, secondAfterBlast], 'Expired decoys must not blast again');
});

test('consecutive Afterburn dashes keep both tripwires until each expires', () => {
  const game = isolatedCombat({ afterburn: 10, tripwire: 10 });
  const secondOrigin = consecutiveDashes(game);
  game.tick(18); // Both dashes have finished, and both wires should still be live.

  const first = addEnemy(game, 2, 0, { hp: 20 });
  const second = addEnemy(game, secondOrigin + 2, 0, { hp: 20 });
  game.tick(1);
  assert.ok(first.hp < 20, 'Finishing the second dash must not cut short the first wire');
  assert.ok(second.hp < 20, 'The second dash must also lay a working wire');
  const firstHit = first.hp, secondHit = second.hp;
  first.x = secondOrigin + 4;
  game.tick(1);
  assert.ok(first.hp < firstHit, 'An enemy hit by the first wire can also trip the second');
  const bothHits = first.hp;
  first.x = 2;
  game.tick(1);
  assert.deepEqual([first.hp, second.hp], [bothHits, secondHit], 'Each wire can hit a given enemy only once');

  game.tick(120); // Past the first wire's expiry, but not the second's.
  const afterFirstExpiry = addEnemy(game, 1, 0, { hp: 20 });
  const stillLive = addEnemy(game, secondOrigin + 1, 0, { hp: 20 });
  game.tick(1);
  assert.equal(afterFirstExpiry.hp, 20, 'The first wire must expire independently');
  assert.ok(stillLive.hp < 20, 'The second wire must outlast the first');

  game.tick(90);
  const afterSecondExpiry = addEnemy(game, secondOrigin + 3, 0, { hp: 20 });
  game.tick(1);
  assert.equal(afterSecondExpiry.hp, 20, 'The second wire must also expire');
});

test('Loose Inventory movement-mine blasts and shards kill without adding chains', () => {
  const game = isolatedCombat({ 'scatter-cache': 10 });
  game.walkRight(100);
  const mines = game.value('sim.mines.map(({ x, z }) => ({ x, z }))');
  assert.equal(mines.length, 1, 'Walking must lay a Loose Inventory mine without any defeat');
  const [{ x, z }] = mines;
  const blastTarget = addEnemy(game, x - 1, z, { hp: 1 });
  const shardTarget = addEnemy(game, x, z + 4, { hp: 1 }); // Beyond the blast; in reach of the aimed shard.
  game.tick(30);
  assert.ok(blastTarget.dead, 'The mine blast must still kill and score normally');
  assert.ok(shardTarget.dead, 'The mine shards must still kill and score normally');
  assert.equal(game.run('score'), 2);
  assert.equal(game.run('sim.chains'), 0, 'Neither part of a movement mine is a defeat chain');
});

test('defeat-mine blast and shard kills still count as chains with Loose Inventory installed', () => {
  const game = isolatedCombat({ 'scatter-cache': 10, 'mine-shards': 1 }, { ...stock, reaction: 'mines' });
  const defeated = addEnemy(game, 5, 0, { hp: 0, burn: 2 });
  game.tick(1);
  assert.ok(defeated.dead, 'A marked defeat should lay the reaction mine');
  assert.equal(game.run('sim.mines.length'), 1);
  assert.deepEqual(game.value('[score, sim.chains]'), [1, 0]);
  const blastTarget = addEnemy(game, 5, 1, { hp: 1 });
  const shardTarget = addEnemy(game, 9, 0, { hp: 1 });
  game.tick(30);
  assert.ok(blastTarget.dead && shardTarget.dead, 'The reaction mine and its shard must each kill a target');
  assert.deepEqual(game.value('[score, sim.chains]'), [3, 2], 'Both defeat-mine kills must count as reactions');
});

test('Fusion pulls a survivor toward the marked defeat that triggered Relay', () => {
  function relaySurvivor(protocol) {
    const game = isolatedCombat({ relay: 1 }, { ...stock, reaction: 'mines' });
    game.run('protocol => { activeProtocol = protocol; }')(protocol);
    addEnemy(game, 5, 0, { hp: 0, burn: 2 });
    const survivor = addEnemy(game, 8, 0, { hp: 10 });
    game.tick(1);
    assert.ok(survivor.hp > 0 && survivor.hp < 10, `${protocol}: Relay must damage but not kill the target`);
    assert.ok(game.run('sim.mines.length === 1 && sim.time < sim.mines[0].arms'),
      'Measure the Relay hit before the defeat mine can affect the target');
    return survivor;
  }

  const stockSurvivor = relaySurvivor('none');
  assert.deepEqual([stockSurvivor.x, stockSurvivor.z], [8, 0], 'Relay alone does not pull');
  const fusionSurvivor = relaySurvivor('fusion');
  assert.ok(fusionSurvivor.x >= 5 && fusionSurvivor.x < 8, 'Fusion must pull the Relay target toward the defeat');
  assert.equal(fusionSurvivor.z, 0);
});
