const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Expected ${start} before ${end}`);
  return source.slice(from, to);
}

const rules = new vm.Script([
  section('const saved =', '// Without WebGL'),
  section('const LAB_KITS', '// Test Range 07:'),
  section('const combatWaves', 'const fieldMaxHP'),
  section('function inventionName', 'function recipeText'),
  section('const researchFileIds', 'function bindResearchDept'),
  section('function fileResearchResults', 'function build()'),
  section('function fieldText(', 'function paintFieldOffer('),
  section('function fieldWave()', 'function paintFieldModRecord'),
  section('let latestPartsReceipt', '// THE FRAME, PART TWO:'),
].join('\n'));

const dt = 1 / 60;
const seconds = 60;
const sites = ['range', 'flats'];
const cap = 100;
const mutationIds = ['armored', 'regenerating', 'explosive', 'electrified', 'teleporting', 'volatile'];
const passive = new Set(['armored', 'regenerating']);
const eliteKinds = ['normal', 'charger', 'artillery', 'shepherd', 'splitter', 'broodmother'];
const specialistTraits = [
  ['charger', 'explosive'], ['artillery', 'armored'], ['splitter', 'teleporting'],
  ['broodmother', 'electrified'], ['shepherd', 'regenerating'], ['charger', 'regenerating'],
];
const mutationsOf = enemy => enemy.mutations ?? [];
const isBoss = enemy => Boolean(enemy.bossId);

function harness({ site = 'range', store = new Map(), fixedSeed = false, seed = 37 } = {}) {
  const elements = new Map();
  const node = () => ({
    dataset: {}, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute() {},
    querySelector() { return this; },
  });
  let onscreen = (x, z) => Math.hypot(x, z) < 12;
  let held, pressed;
  let pendingReceipt;
  const context = vm.createContext({
    NAME: 'excessive-measures', score: 0, shake: 0, state: 'playing', dt,
    launchParam: id => id === 'seed' && fixedSeed ? String(seed) : null,
    Date: { now: () => seed },
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    navigator: { locks: { request: (_, operation) => (pendingReceipt = Promise.resolve().then(operation)) } },
    document: { createElement: node },
    $(id) {
      if (!elements.has(id)) elements.set(id, node());
      return elements.get(id);
    },
    flatsSpawnView: () => onscreen,
    isHeld: action => action === held,
    wasPressed: action => action === pressed,
    fx() {},
    sound() {},
    noise() {},
    paintCatalog() {},
    paintFieldModRecord() {},
    paintDebriefTrials() {},
    recipeText() {},
    formatScore: String,
    fieldClock: String,
    endRound(won) { context.state = won ? 'won' : 'over'; },
  });
  rules.runInContext(context);
  const run = code => vm.runInContext(code, context);
  run('paintProtocolSummary = paintLabResearchSummaries = paintResearchDept = () => {};');
  const reset = run(`(site, seed) => {
    _seed = seed;
    state = 'playing';
    resetCombat(site);
    combat.fire = combat.special = Infinity;
  }`);
  const step = run('frameTime => stepCombat(frameTime)');
  const enemies = run('() => sim.enemies');
  const replace = run('list => sim.enemies.splice(0, sim.enemies.length, ...list)');
  const clearedOffer = run('() => combatOffer()');
  reset(site, seed);
  return {
    run, enemies, replace, store, elements,
    step(frameTime = dt, action) {
      pressed = action;
      try {
        step(frameTime);
      } finally {
        pressed = undefined;
      }
    },
    player: run('sim.p'),
    value: code => JSON.parse(run(`JSON.stringify(${code})`)),
    offer: run('() => fieldOffer'),
    resolve: run('action => resolveOffer(action)'),
    damage: run('(enemy, amount) => combatDamage(enemy, amount)'),
    deaths: run('() => combatDeaths()'),
    strikes: run('() => sim.strikes'),
    receipt: () => pendingReceipt,
    hold(direction) { held = direction; },
    setView(view) { onscreen = view; },
    reset() { reset(site, seed); },
    goTo(wave) {
      this.player.inv = Infinity;
      while (run('combat.wave + 1') < wave) {
        replace([]);
        run('sim.strikes.length = 0;');
        // Fast-forward only the unrelated waves. This suite exercises the
        // boss wave through actual deployment and combat.
        clearedOffer();
        const offer = this.offer();
        assert.equal(offer?.wave, run('combat.wave + 1'));
        assert.equal(offer.canExtract, offer.wave >= 3);
        assert.equal(offer.choices.length, 3);
        assert.equal(this.resolve('skip'), true);
      }
      run('combat.spawn = 0;');
    },
  };
}

function until(game, duration, predicate, message) {
  for (let i = 0; i <= Math.ceil(duration / dt); i++) {
    const result = predicate();
    if (result) return result;
    game.step();
  }
  assert.fail(message);
}

function openingBoss(game, wave, maxSeconds = 8) {
  return until(game, maxSeconds, () => {
    const bosses = game.enemies().filter(isBoss);
    assert.ok(bosses.length <= 1, `Wave ${wave} may have only one boss`);
    return bosses[0];
  }, `Wave ${wave} must introduce its boss in the opening seconds`);
}

const originalBoss = { 5: 'shear', 10: 'flywheel', 15: 'collector' };
function scheduleBosses(game, wave, ids) {
  game.run('(slot, ids) => { combat.bossSchedule[slot] = [...ids]; }')(wave / 5 - 1, ids);
}

function bossPlan(game, wave) {
  return game.run('wave => Array.from(combatBossesForWave(wave - 1), boss => boss.id).join(",")')(wave)
    .split(',').filter(Boolean);
}

test('the seeded boss schedule exhausts each tier, reserves Wave 60 for the Board, and cycles unordered pairs', () => {
  const game = harness({ seed: 37 });
  const catalog = game.value('combatBosses.map(({ id, tier }) => [id, tier])');
  const tiers = new Map(catalog);
  const regular = new Set(catalog.filter(([, tier]) => tier < 4).map(([id]) => id));
  assert.equal(tiers.size, 19, 'Every boss profile has its own ID');
  assert.equal(tiers.get('board'), 4);
  for (const tier of [1, 2, 3]) assert.equal(catalog.filter(([, value]) => value === tier).length, 6);
  for (const id of Object.values(originalBoss)) assert.equal(tiers.get(id), 1);

  function sample(run) {
    const singles = [];
    for (let wave = 1; wave < 100; wave++) {
      const ids = bossPlan(run, wave);
      if (wave % 5 !== 0) {
        assert.deepEqual(ids, []);
        continue;
      }
      assert.equal(ids.length, 1, `Wave ${wave} is a single-boss encounter`);
      const [id] = ids;
      if (wave <= 55) {
        const tier = wave <= 20 ? 1 : wave <= 40 ? 2 : 3;
        assert.equal(tiers.get(id), tier, `Wave ${wave} draws from tier ${tier}`);
      } else if (wave === 60) assert.equal(id, 'board');
      else assert.ok(regular.has(id), 'The remaining encounters use regular bosses');
      assert.equal(run.run('wave => combatBossForWave(wave - 1)?.id')(wave), id);
      singles.push(id);
    }
    assert.equal(new Set(singles).size, 19, 'All regular bosses appear once before dual overtime');

    const pairCount = regular.size * (regular.size - 1) / 2;
    const pairs = [];
    for (let i = 0; i < 2 * pairCount; i++) {
      const wave = 100 + i * 5;
      const ids = bossPlan(run, wave);
      assert.ok(ids.length === 2 && ids[0] !== ids[1] && ids.every(id => regular.has(id)),
        `Wave ${wave} must use two different regular bosses`);
      pairs.push(ids.sort().join(','));
    }
    assert.equal(new Set(pairs.slice(0, pairCount)).size, 153);
    assert.equal(new Set(pairs.slice(pairCount)).size, 153);
    assert.notDeepEqual(pairs.slice(0, pairCount), pairs.slice(pairCount), 'Shuffle the next cycle instead of replaying it');
    assert.notEqual(pairs[pairCount - 1], pairs[pairCount], 'Do not repeat the same unordered pair at a shuffle boundary');
    return { singles, pairs };
  }
  const first = sample(game);
  game.reset();
  assert.deepEqual(sample(game), first, 'Retry with the same seed repeats the schedule');
  assert.notDeepEqual(sample(harness({ seed: 91 })).singles, first.singles, 'A different seed changes the draft');
});

const early = [
  { charger: .10, chargerHP: 2.65, speed: 3.05, roster: 0 },
  { charger: .13, chargerHP: 2.85, speed: 3.20, roster: 1 },
  { charger: .16, chargerHP: 3.15, speed: 3.38, roster: 2 },
];
const baseHP = { normal: 1.05, artillery: 2.1, shepherd: 1.35, splitter: 1.3, broodmother: 1.95, mite: .44 };

for (const site of sites) {
  test(`${site}: opening tuning is unchanged and ordinary and specialist elites spend their full threat`, () => {
    const game = harness({ site });
    const sample = game.run(`second => {
      sim.time = combat.wave * ${seconds} + second;
      combat.deployment.elapsed = second;
      sim.enemies.length = 0;
      const ledger = combat.deployment;
      ledger.remaining = ledger.total;
      ledger.available = combat.tuning.budget;
      combatSpawn(combat.tuning, undefined, true);
      return { pack: sim.enemies, spent: ledger.total - ledger.remaining };
    }`);
    const cost = game.run('enemy => combatKinds[enemy.kind].cost');
    let eliteOnFour = false, doubleOnEight = false;
    const found = new Set(), kinds = new Set(), combinations = new Set();
    for (let wave = 1; wave <= 36; wave++) {
      game.goTo(wave);
      if (wave <= 3) {
        const keys = Object.keys(early[wave - 1]);
        assert.deepEqual(game.value(`Object.fromEntries(${JSON.stringify(keys)}.map(k => [k, combat.tuning[k]]))`),
          early[wave - 1]);
      }
      if (wave % 5 === 0) continue;
      const budget = game.run('combat.tuning.budget');
      for (let second = 1; second < seconds; second++) {
        const { pack, spent } = sample(second);
        for (const enemy of pack) {
          const mutations = mutationsOf(enemy);
          assert.equal(isBoss(enemy), false);
          assert.equal(enemy.threat, cost(enemy) + mutations.length, 'Charge each mutation on top of its host');
          if (wave <= 3) {
            assert.equal(mutations.length, 0);
            assert.equal(enemy.hp, enemy.charger ? early[wave - 1].chargerHP : baseHP[enemy.kind]);
          }
          if (!mutations.length) continue;
          assert.ok(eliteKinds.includes(enemy.kind));
          assert.ok(mutations.length <= 2);
          assert.equal(new Set(mutations).size, mutations.length, 'A double elite uses distinct mutations');
          assert.ok(mutations.every(id => mutationIds.includes(id)));
          if (wave === 4) eliteOnFour = true;
          if (wave < 8) assert.equal(mutations.length, 1, 'Double elites are not eligible before Wave 8');
          if (mutations.length === 2) {
            doubleOnEight ||= wave === 8;
            assert.equal(mutations.filter(id => passive.has(id)).length, 1,
              'A double elite pairs one passive with one active mutation');
          }
          if (enemy.kind === 'artillery') assert.ok(!mutations.includes('teleporting'));
          if (enemy.charger) assert.ok(mutations.every(id => passive.has(id) || id === 'explosive'),
            'Chargers only receive passive or death-triggered mutations, never a concurrent active warning');
          kinds.add(enemy.kind);
          for (const id of mutations) {
            found.add(id);
            combinations.add(`${enemy.kind}:${id}`);
          }
        }
        assert.ok(spent <= budget, 'Stay within the released deployment budget');
        assert.equal(spent, pack.reduce((sum, e) => sum + e.threat, 0), 'Spend exactly once per successful arrival');
      }
    }
    assert.ok(eliteOnFour, 'Elites are part of Wave 4 regular reinforcements');
    assert.ok(doubleOnEight, 'Wave 8 can produce a double elite');
    assert.deepEqual([...found].sort(), [...mutationIds].sort());
    assert.deepEqual([...kinds].sort(), [...eliteKinds].sort());
    for (const [kind, trait] of specialistTraits) assert.ok(combinations.has(`${kind}:${trait}`),
      `Sample a permitted ${trait} ${kind}`);
  });

  test(`${site}: the scheduled named boss appears once per early milestone`, () => {
    const game = harness({ site });
    const entered = [];
    for (let wave = 1; wave <= 20; wave++) {
      game.goTo(wave);
      if (wave % 5 !== 0) {
        for (let frame = 0; frame < 8 / dt; frame++) {
          game.step();
          assert.equal(game.enemies().some(isBoss), false);
          game.replace([]);
        }
        continue;
      }
      const boss = openingBoss(game, wave);
      assert.deepEqual(bossPlan(game, wave), [boss.bossId]);
      assert.ok(boss.bossName?.trim(), 'A boss has a visible name, not just an enemy kind');
      assert.equal(mutationsOf(boss).length, 0);
      assert.ok(Number.isSafeInteger(boss.threat) && boss.threat > 0, 'A boss carries its paid deployment charge');
      // The spawn and its first movement may share a tick.
      if (site === 'flats') assert.ok(Math.hypot(boss.x, boss.z) >= 12 - .25, 'Enter outside the live view');
      entered.push([boss.bossId, boss.bossName]);
      for (let frame = 0; frame < 42 / dt; frame++) {
        game.step();
        const bosses = Array.from(game.enemies()).filter(isBoss);
        assert.equal(bosses.length, 1, 'No duplicate encounter');
        assert.equal(bosses[0], boss, 'No replacement encounter');
        assert.equal(game.run('combat.event'), null, 'The boss replaces the regular wave event');
        assert.ok(game.enemies().length <= cap);
        game.replace([boss]);
      }
    }
    assert.equal(new Set(entered.map(([id]) => id)).size, 4);
    assert.equal(new Set(entered.map(([, name]) => name)).size, 4);
  });

  test(`${site}: the boss charge and early escorts draw from one smaller escort budget`, () => {
    const game = harness({ site });
    game.goTo(4);
    const regularTotal = game.run('combat.deployment.total');
    game.goTo(5);
    const boss = openingBoss(game, 5);
    const total = game.run('combat.deployment.total');
    assert.ok(total - boss.threat < regularTotal, 'The milestone has a smaller budget for escorts');
    assert.ok(until(game, 8, () => game.enemies().find(e => !isBoss(e) && e.threat > 0),
      'The opening boss wave should frontload paid escorts'));
    const paid = game.enemies().reduce((sum, enemy) => sum + enemy.threat, 0);
    assert.equal(total - game.run('combat.deployment.remaining'), paid,
      'The boss is charged once and escort spending uses the same finite budget');
  });

  test(`${site}: Wave 100 and 200 spend both boss charges and deploy only a small opening escort force`, () => {
    function opening(wave) {
      const game = harness({ site });
      game.run(`combatStartWave(${wave - 1}); sim.p.inv = Infinity;`);
      const total = game.run('combat.deployment.total');
      const bosses = new Map();
      let escortThreat = 0;
      for (let frame = 0; frame < Math.round(15 / dt); frame++) {
        game.step();
        for (const enemy of game.enemies()) {
          if (isBoss(enemy)) {
            if (!bosses.has(enemy.bossId)) bosses.set(enemy.bossId, enemy);
            assert.equal(enemy, bosses.get(enemy.bossId), `Wave ${wave} cannot redeploy a boss`);
            continue;
          }
          escortThreat += enemy.threat;
          assert.equal(game.damage(enemy, 1000), true, 'Clear each escort promptly so capacity cannot delay deployment');
        }
        game.deaths();
      }
      assert.equal(bosses.size, wave < 100 ? 1 : 2);
      assert.ok([...bosses.values()].every(boss => boss.hp > 0) && escortThreat > 0,
        `Wave ${wave} deploys its live bosses with paid escorts`);
      assert.equal(game.run('combat.deployment.remaining'), 0,
        `Wave ${wave} exhausts its escort budget in the first 15 seconds`);
      const bossThreat = [...bosses.values()].reduce((sum, boss) => sum + boss.threat, 0);
      assert.equal(bossThreat + escortThreat, total, `Wave ${wave} charges only the bosses and successfully deployed escorts`);

      for (let frame = 0; frame < Math.round(15 / dt); frame++) {
        game.step();
        const enemies = game.enemies();
        assert.ok(enemies.length === bosses.size && enemies.every(e => bosses.get(e.bossId) === e),
          `Wave ${wave} has no late escort trickle`);
      }
      assert.equal(game.offer(), null, 'The live boss still blocks the offer');
      return { total, escortThreat };
    }

    const early = opening(5), late = opening(100), later = opening(200);
    assert.ok(early.total < late.total && late.total < later.total, 'Total paid threat keeps rising in overtime');
    for (const { escortThreat } of [late, later]) {
      assert.ok(escortThreat <= 2 * early.escortThreat, 'Late escorts stay within twice the opening boss escort budget');
    }
  });
}

function isolatedElite(id) {
  const game = harness({ site: 'flats' });
  for (let wave = 4; wave <= 12; wave++) {
    game.goTo(wave);
    if (wave % 5 === 0) continue;
    for (let second = 1; second < seconds - 8; second++) {
      game.run(`sim.time = combat.wave * ${seconds} + ${second}; combat.deployment.elapsed = ${second};`);
      game.replace([]);
      game.run('combatSpawn(combat.tuning);');
      const elite = game.enemies().find(e => mutationsOf(e).length === 1 && mutationsOf(e)[0] === id);
      if (!elite) continue;
      game.replace([elite]);
      game.run('combat.spawn = Infinity;');
      Object.assign(elite, { x: 6, z: 0 });
      game.player.inv = 0;
      return { game, elite };
    }
  }
  assert.fail(`Missing a single ${id} elite in regular reinforcements`);
}

function specialistElite(kind, mutation, distance = 6) {
  const game = harness({ site: 'flats' });
  game.goTo(8);
  game.run('combat.spawn = Infinity;');
  const traits = Array.isArray(mutation) ? mutation : [mutation];
  const elite = game.run(`(kind, traits, x) =>
    combatAddEnemy(combat.tuning, kind, x, 0, false, 0, 0, traits)`)(kind, traits, distance);
  game.player.inv = 0;
  return { game, elite };
}

test('paid specialist elites share the live cap without spending threat on blocked deployments', () => {
  const game = harness({ site: 'flats' });
  game.goTo(8);
  game.setView(() => false);
  game.run('combat.deployment.total = combat.deployment.remaining = 600;');
  const seen = new Set();
  let sawSpecialist = false;
  const sample = () => {
    const enemies = game.enemies();
    assert.ok(enemies.length <= cap);
    for (const e of enemies) {
      if (e.threat > 0) seen.add(e);
      if (e.kind !== 'normal' && mutationsOf(e).length) sawSpecialist = true;
    }
    return enemies.length;
  };
  until(game, 35, () => sample() === cap, 'Fill the Flats roster through real paid deployments');
  const remaining = game.run('combat.deployment.remaining');
  assert.ok(remaining > 0 && sawSpecialist, 'Reach the cap with paid specialist elites and more threat waiting');
  for (let frame = 0; frame < 2 / dt; frame++) {
    game.step();
    assert.equal(sample(), cap);
  }
  assert.equal(game.run('combat.deployment.remaining'), remaining, 'A blocked purchase does not spend threat');
  assert.equal([...seen].reduce((sum, e) => sum + e.threat, 0), 600 - remaining,
    'Each paid arrival is charged once, including elites at the cap');
});

test('Armored artillery reduces hits without immunity or losing its shell attack', () => {
  const { game, elite } = specialistElite('artillery', 'armored');
  game.step();
  assert.ok(game.strikes().some(s => s.kind === 'artillery'), 'The elite still fires artillery');
  const before = elite.hp;
  assert.equal(game.damage(elite, before / 2), false);
  assert.ok(elite.hp < before && elite.hp > before / 2);
  assert.equal(game.damage(elite, before * 100), true);
  game.deaths();
  assert.equal(game.enemies().length, 0);
});

test('Regenerating Shepherds and chargers heal 25% max hull per second under repeated hits without overfilling', () => {
  for (const kind of ['shepherd', 'charger']) {
    const { game, elite } = specialistElite(kind, 'regenerating');
    game.player.inv = Infinity;
    const full = elite.hp;
    assert.equal(game.damage(elite, full * .6), false);
    for (let quarter = 0; quarter < 4; quarter++) {
      const before = elite.hp;
      assert.equal(game.damage(elite, full * .04), false);
      for (let i = 0; i < Math.round(.25 / dt); i++) game.step();
      assert.ok(Math.abs(elite.hp - before - full * (.25 * .25 - .04)) < 1e-8,
        'Healing is continuous even while shots keep landing');
    }
    for (let i = 0; i < 4 / dt; i++) {
      game.step();
      assert.ok(elite.hp <= full + 1e-8, 'Regeneration must never overfill');
    }
    assert.ok(Math.abs(elite.hp - full) < 1e-8, 'Regeneration caps at starting hull');
  }
});

test('an Explosive charger leaves a delayed threat on defeat; Volatile arms at 75% hull', () => {
  for (const id of ['explosive', 'volatile']) {
    const { game, elite } = specialistElite(id === 'explosive' ? 'charger' : 'normal', id);
    const originalHull = game.player.hp;
    Object.assign(elite, { x: 1.7, z: 0 });
    if (id === 'explosive') {
      // First exercise the live charger windup; a defeat must end that
      // threat before starting the distinct, delayed explosion.
      elite.x = 5;
      game.step();
      assert.equal(elite.phase, 'tell');
      assert.ok(!game.strikes().some(s => s.hostile));
      elite.x = 1.7;
      assert.equal(game.damage(elite, elite.hp * 100), true);
      game.deaths();
      assert.ok(!game.enemies().includes(elite));
    } else {
      assert.equal(game.damage(elite, elite.maxHP * .24), false);
      game.step();
      assert.ok(!game.strikes().some(s => s.kind === 'elite-vent'), 'Above 75% hull does not arm the vent');
      assert.equal(game.damage(elite, elite.hp - elite.maxHP * .75), false);
      game.step();
      assert.ok(game.enemies().includes(elite));
    }
    assert.equal(game.player.hp, originalHull, `${id} must warn before damaging hull`);
    const tell = until(game, 1, () => game.strikes().find(s => s.at > game.run('sim.time')),
      `${id} must schedule an avoidable threat`);
    if (id === 'volatile') assert.ok(Math.abs(tell.at - tell.start - .8) <= dt + 1e-8);
    // Stay inside the danger radius without overlapping a live host.
    Object.assign(game.player, { x: tell.x - Math.min(tell.r * .8, 1.25), z: tell.z });
    until(game, 4, () => {
      if (elite.hp > 0) Object.assign(elite, { x: game.player.x + 1.25, z: game.player.z });
      return game.player.hp < originalHull;
    }, `${id} threat must damage hull when not dodged`);
    assert.ok(game.run('sim.time') >= tell.at - dt, 'The warning cannot hit before it resolves');
  }
});

test('a Regenerating Volatile elite starts its vent when a hit leaves exactly 75% hull', () => {
  const { game, elite } = specialistElite('normal', ['regenerating', 'volatile'], 4);
  const threshold = elite.maxHP * .75;
  assert.equal(game.damage(elite, elite.hp - threshold), false);
  assert.equal(elite.hp, threshold, 'The hit lands exactly on the inclusive trigger');
  game.step();
  assert.ok(elite.hp > threshold, 'Continuous regeneration still heals on the next tick');
  const vent = game.strikes().find(s => s.kind === 'elite-vent' && s.owner === elite);
  assert.ok(vent && vent.at > game.run('sim.time'), 'Healing must not erase the earned warning');
});

test('artillery delays a Regenerating Volatile elite’s earned vent without consuming it', () => {
  const { game, elite } = specialistElite('normal', ['regenerating', 'volatile'], 4);
  Object.assign(elite, { phase: 'rest', timer: Infinity });
  const hull = game.player.hp;
  game.run('combatArtillery(combat.tuning, { x: -12, z: 0 });');
  const shell = game.strikes().find(s => s.kind === 'artillery');
  assert.ok(shell, 'Occupy the warning slot with a real artillery shell');
  const threshold = elite.maxHP * .75;
  assert.equal(game.damage(elite, elite.hp - threshold), false);
  assert.equal(elite.hp, threshold);
  const vents = () => game.strikes().filter(s => s.kind === 'elite-vent' && s.owner === elite);

  game.step();
  assert.ok(game.strikes().includes(shell));
  assert.equal(vents().length, 0, 'Do not vent while artillery owns the warning slot');
  assert.ok(elite.hp > threshold, 'Healing continues across the trigger while the slot is blocked');
  const vent = until(game, 4, () => {
    const live = vents();
    if (game.strikes().includes(shell)) assert.equal(live.length, 0, 'Do not warn early');
    assert.ok(live.length <= 1, 'One threshold crossing earns only one warning');
    return live[0];
  }, 'The earned vent still starts after the artillery clears');
  assert.ok(elite.hp > threshold && vent.start >= shell.at - 1e-8);
  assert.ok(Math.abs(vent.at - vent.start - .8) < 1e-8, 'A deferred vent gets its full warning');
  Object.assign(game.player, { x: vent.x - 1.5, z: vent.z });
  assert.equal(game.damage(elite, elite.hp * 100), true);
  game.deaths();
  assert.equal(vents().length, 0, 'Killing the elite cancels the deferred warning');
  until(game, 2, () => game.run('sim.time') > vent.at, 'Advance past the canceled impact');
  assert.equal(vents().length, 0);
  assert.equal(game.player.hp, hull);
});

test('defeating a Volatile elite during its warning cancels the vent instead of dealing hull damage', () => {
  const { game, elite } = specialistElite('normal', 'volatile', 2);
  const hull = game.player.hp;
  assert.equal(game.damage(elite, elite.hp * .26), false);
  game.step();
  const vent = game.strikes().find(s => s.kind === 'elite-vent' && s.owner === elite);
  assert.ok(vent && vent.at > game.run('sim.time'));
  assert.equal(game.damage(elite, elite.hp * 100), true);
  game.deaths();
  assert.ok(!game.strikes().includes(vent));
  until(game, 2, () => game.run('sim.time') > vent.at + dt, 'Advance beyond the canceled impact');
  assert.equal(game.player.hp, hull);
});

test('an occupied hostile warning slot does not silently discard an Explosive death', () => {
  const { game, elite } = isolatedElite('explosive');
  const hull = game.player.hp;
  Object.assign(elite, { x: 1.7, z: 0 });
  // A genuine warning that occupies the hostile lane without threatening the rig.
  game.run('combatArtillery(combat.tuning, { x: -12, z: 0 });');
  const shell = game.strikes().find(s => s.kind === 'artillery');
  assert.ok(shell && shell.at > game.run('sim.time'));
  assert.equal(game.damage(elite, elite.hp * 100), true);
  game.deaths();
  assert.ok(!game.enemies().includes(elite));
  assert.ok(game.strikes().includes(shell), 'An explosive defeat does not erase the already-visible warning');

  const tell = until(game, 5, () => {
    assert.equal(game.player.hp, hull, 'A blocked warning may be delayed, but never replaced with instant damage');
    const blasts = game.strikes().filter(s => s.kind === 'elite-burst');
    assert.ok(blasts.length <= 1, 'One defeat creates at most one blast warning');
    return blasts[0];
  }, 'The blast must warn promptly once there is room, or safely coexist with the shell');
  assert.ok(tell.at - game.run('sim.time') >= .5, 'The new warning leaves time to move');
  assert.deepEqual([tell.x, tell.z], [elite.x, elite.z], 'The new warning is fixed at the point of defeat');
  until(game, 3, () => {
    if (game.run('sim.time') < tell.at - 1e-8) assert.equal(game.player.hp, hull);
    return game.player.hp < hull;
  }, 'Standing in the warned area must still cost hull');
  assert.equal(game.player.hp, hull - 1);
});

for (const site of sites) {
  test(`${site}: both overtime bosses survive cap pressure and must die before extraction`, async () => {
    const game = harness({ site });
    game.goTo(100);
    scheduleBosses(game, 100, ['shear', 'flywheel']);
    const pair = until(game, 8, () => {
      const live = Array.from(game.enemies()).filter(isBoss);
      assert.ok(live.length <= 2);
      return live.length === 2 && live;
    }, 'Deploy both regular bosses into the same encounter');
    assert.deepEqual(pair.map(e => e.bossId).sort(), ['flywheel', 'shear']);

    game.replace(pair);
    game.setView(() => false);
    game.run(`for (let i = 2; i < ${cap}; i++) {
      combatAddEnemy(combat.tuning, 'normal', 13 + i % 3, i % 13 - 6);
    }`);
    if (site === 'flats') pair.forEach((e, i) => { e.x = 280 + i * 20; });
    for (let frame = 0; frame < Math.round(3 / dt); frame++) {
      game.step();
      assert.ok(game.enemies().length <= cap);
      assert.ok(pair.every(e => game.enemies().includes(e)), 'Neither boss can be retired to make room');
      assert.equal(game.enemies().filter(isBoss).length, 2);
    }
    assert.equal(game.run('score'), 0);

    const [first, second] = pair;
    game.replace(pair);
    game.run(`combat.deployment.remaining = combat.deployment.available = 0;
      combat.deployment.elapsed = 60 - dt / 2;
      sim.time = 100 * ${seconds} - dt / 2;
      sim.strikes.length = 0;`);
    const warn = game.run("e => combatHostileTell(e.bossId, 0, 0, 2, 10, e)");
    const firstWarning = warn(first), secondWarning = warn(second);
    game.step();
    assert.ok(game.enemies().includes(first) && game.enemies().includes(second));
    assert.equal(game.offer(), null, 'Time cannot clear a dual encounter');

    assert.equal(game.damage(first, first.hp * 1000), true);
    game.deaths();
    assert.ok(!game.strikes().includes(firstWarning), 'Cancel the defeated boss’s own warning');
    assert.ok(game.strikes().includes(secondWarning), 'Do not cancel the surviving boss’s warning');
    assert.equal(game.run('score'), 1);
    assert.deepEqual(game.value('[...combat.bossFiles]'), [first.bossId]);
    for (let frame = 0; frame < Math.round(3 / dt); frame++) game.step();
    assert.ok(game.enemies().includes(second) && !game.enemies().includes(first));
    assert.equal(game.offer(), null);
    assert.equal(game.resolve('extract'), false);

    assert.equal(game.damage(second, second.hp * 1000), true);
    game.deaths();
    game.deaths();
    assert.ok(!game.strikes().includes(secondWarning));
    assert.equal(game.run('score'), 2, 'Each boss is credited once');
    const offer = until(game, 5, () => game.offer(), 'Clearing both bosses opens the usual field offer');
    assert.equal(offer.wave, 100);
    assert.equal(offer.canExtract, true);
    assert.equal(game.resolve('extract'), true);
    await game.receipt();
    assert.equal(wallet(game), game.run('100 * PART_ECONOMY.wave + PART_ECONOMY.extraction') + 30);
    assert.deepEqual(game.value('[...newlyUnlocked].sort()'), ['flywheel', 'shear']);
  });
}

function isolateBoss(wave, options, id = originalBoss[wave]) {
  const game = harness(options);
  game.goTo(wave);
  if (id) scheduleBosses(game, wave, [id]);
  const boss = openingBoss(game, wave);
  if (id) assert.equal(boss.bossId, id, 'Deploy the test-owned boss through actual combat');
  game.replace([boss]);
  game.run('sim.strikes.length = 0; combat.spawn = Infinity;');
  return { game, boss };
}

function bossWarning(game, boss) {
  const pending = () => {
    game.replace([boss]); // Exclude contact, ordinary artillery and escorts from this probe.
    const shots = Array.from(game.strikes()).filter(s => s.kind !== 'artillery');
    return shots.length && shots;
  };
  const shots = until(game, 12, pending, `Expected a warning from ${boss.bossId}`);
  assert.ok(shots.every(s => s.at > game.run('sim.time')), 'A warning precedes its impact');
  return shots;
}

const regularBossWarningRange = 8.2;

function shearPursuit(site) {
  const { game, boss } = isolateBoss(5, { site });
  // The north wash is clear of Narrows ridges and Flats landmarks. Use
  // the same lane in both scrolling sites, and the center lane in the Range.
  const z = site === 'range' ? 0 : -38;
  Object.assign(game.player, { x: 0, z, inv: 0 });
  Object.assign(boss, { x: -9.5, z });
  const gap = () => Math.hypot(game.player.x - boss.x, game.player.z - boss.z);
  game.setView((x, z) => Math.hypot(x - game.player.x, z - game.player.z) < 22);
  return { game, boss, gap };
}

function retreatFromShear(site, dash = false) {
  const { game, boss, gap } = shearPursuit(site);
  const start = { rig: game.player.x, boss: boss.x, gap: gap() };
  const hull = game.player.hp;
  game.hold('right');
  for (let frame = 0; frame < 2 / dt; frame++) {
    game.step(dt, dash && frame === 0 ? 'action' : undefined);
    assert.ok(gap() > regularBossWarningRange, 'The moving rig keeps a lead outside warning range');
    assert.equal(game.strikes().length, 0, 'No warning while the rig stays out of range');
    assert.ok(Math.abs(boss.z + 38) < .01 && Math.abs(game.player.z + 38) < .01,
      'Neither body detours or clips out of the open lane');
  }
  game.hold(undefined);
  assert.equal(game.player.hp, hull);
  assert.equal(game.run('sim.boost'), 0, 'This retreat does not use a speed pad');
  return { game, boss, gap, start };
}

for (const site of ['flats', 'narrows']) {
  test(`${site}: the Shear nearly matches an unbuffed walking retreat in the open`, () => {
    const { game, boss, gap, start } = retreatFromShear(site);
    const rigTravel = game.player.x - start.rig, bossTravel = boss.x - start.boss;
    assert.ok(rigTravel >= 13 && rigTravel <= 15, 'The rig actually walks at its base pace for two seconds');
    assert.ok(bossTravel >= rigTravel * .9 && gap() >= start.gap - .25,
      `Walking should keep a small lead, not open a large gap (rig ${rigTravel.toFixed(2)}, ` +
      `boss ${bossTravel.toFixed(2)}, gap ${start.gap.toFixed(2)} → ${gap().toFixed(2)})`);
  });

  test(`${site}: stopping gives the Shear a warning opportunity, while dashing buys time`, () => {
    function timeToWarning(dash) {
      const { game, boss, gap } = retreatFromShear(site, dash);
      const stoppedAt = game.run('sim.time'), hull = game.player.hp;
      const stoppedGap = gap();
      const warning = until(game, 6, () => game.strikes().find(s => s.owner === boss && s.kind === 'shear'),
        'Stopping in the open must let the real boss scheduler issue a warning');
      assert.ok(gap() <= regularBossWarningRange && gap() >= regularBossWarningRange - .2,
        'The visible boss starts warning when it enters its normal attack range');
      assert.ok(warning.length > 5 && warning.r > 1,
        'The open lane keeps a substantial warning strip');
      assert.ok(warning.at - warning.start >= 1.5, 'Movement pressure does not shorten the windup');
      assert.equal(game.player.hp, hull, 'Approach and warning do not cause immediate damage');
      const warnedX = boss.x;
      for (let frame = 0; frame < .25 / dt; frame++) game.step();
      assert.ok(game.strikes().includes(warning));
      assert.equal(boss.x, warnedX, 'The boss holds position during the visible warning');
      assert.equal(game.player.hp, hull);
      return { delay: warning.start - stoppedAt, gap: stoppedGap };
    }

    const walk = timeToWarning(false), dash = timeToWarning(true);
    assert.ok(dash.gap - walk.gap >= 3,
      `Dashing the same retreat should buy real extra space (${walk.gap.toFixed(2)} → ${dash.gap.toFixed(2)})`);
    assert.ok(dash.delay - walk.delay >= .45,
      `Dashing should buy a usable pause before the next tell (${walk.delay.toFixed(2)}s → ${dash.delay.toFixed(2)}s)`);
    assert.ok(walk.delay <= 1, `A short stop should suffice to trigger pressure without a dash (waited ${walk.delay.toFixed(2)}s)`);
  });
}

test('range: bounded Shear approach retains its existing pace', () => {
  const { game, boss } = shearPursuit('range');
  const start = boss.x;
  game.hold('right');
  for (let frame = 0; frame < 1 / dt; frame++) game.step();
  assert.ok(Math.abs(boss.x - start - 3.15) < .01, 'Scrolling pursuit tuning does not speed up the Range');
  assert.equal(game.strikes().length, 0);
});

test('flats: frost still slows the Shear outside warning range', () => {
  function approach(chilled) {
    const { game, boss } = shearPursuit('flats');
    if (chilled) game.run('boss => combatMark(boss, true, 1)')(boss);
    const start = boss.x;
    game.hold('right');
    for (let frame = 0; frame < .5 / dt; frame++) game.step();
    assert.equal(game.strikes().length, 0);
    return boss.x - start;
  }
  const chilled = approach(true), normal = approach(false);
  assert.ok(chilled > 0 && chilled < normal * .75, 'A slowed boss still pursues, at a substantially reduced pace');
});

// These cases use the first Narrows ridge, independently of the game's collision helpers.
const narrowsWest = { x: 6, z: 0 };
const narrowsEast = { x: 14, z: 0 };
const insideFirstRidge = ({ x, z }) => x >= 7 && x <= 12 && Math.abs(z) <= 10;

test('narrows: a surviving boss rounds the ridge and threatens the rig during cleanup', () => {
  const { game, boss } = isolateBoss(5, { site: 'narrows' }, 'shear');
  Object.assign(game.player, narrowsWest);
  Object.assign(boss, narrowsEast, { bossReady: 5 * seconds });
  game.run(`combat.deployment.remaining = combat.deployment.available = 0;
    sim.time = ${5 * seconds}; combat.deployment.elapsed = ${seconds};`);
  game.setView(() => true);

  let roundedEnd = false;
  const warning = until(game, 25, () => {
    assert.ok(game.enemies().includes(boss), 'Cleanup cannot retire the hidden boss');
    assert.equal(game.offer(), null, 'The live boss still blocks the offer');
    assert.ok(!insideFirstRidge(boss), 'The boss cannot take a shortcut through the ridge');
    if (boss.x >= 7 && boss.x <= 12 && Math.abs(boss.z) > 10) roundedEnd = true;
    return boss.x < 7 && game.strikes().find(s => s.owner === boss && s.at > game.run('sim.time'));
  }, 'The boss must reach the rig’s side and issue a live warning without help from the player');
  assert.ok(roundedEnd, 'Follow an open route around either end of the ridge');
  assert.equal(warning.kind, 'shear');
});

test('narrows: the Shear keeps pursuing when the rig moves into a ridge junction', () => {
  const { game, boss } = isolateBoss(5, { site: 'narrows', seed: 37 }, 'shear');
  Object.assign(game.player, { x: -20, z: -17 });
  Object.assign(boss, { x: -20, z: -10 });
  game.setView((x, z) => Math.hypot(x - game.player.x, z - game.player.z) < 12);
  game.run("combatAddEnemy(combat.tuning, 'normal', -20, -9);");
  game.run('combat.deployment.remaining = combat.deployment.available = 0;');

  const adjoiningRidges = [[-26, -35, -21, -16], [-42, -16, -24, -11]];
  const clearance = 1.25;
  const frameTime = 1 / 120;
  const checkPursuit = () => {
    assert.ok(game.enemies().includes(boss) && boss.hp > 0, 'The same live boss stays in pursuit');
    assert.ok(Number.isFinite(boss.x) && Number.isFinite(boss.z));
    for (const [x1, z1, x2, z2] of adjoiningRidges) {
      assert.ok(boss.x <= x1 - clearance || boss.x >= x2 + clearance ||
        boss.z <= z1 - clearance || boss.z >= z2 + clearance,
      `Boss lost clearance at (${boss.x}, ${boss.z})`);
    }
  };
  for (const [direction, frames, dash] of [
    ['left', 140, true], ['down', 75], ['left', 100], ['up', 43],
  ]) {
    game.hold(direction);
    for (let frame = 0; frame < frames; frame++) {
      game.step(frameTime, dash && frame === 0 ? 'action' : undefined);
      checkPursuit();
    }
  }

  // The rig fits here even though its position falls within boss clearance of both ridges.
  assert.ok(Math.abs(game.player.x + 23.5) < .1 && Math.abs(game.player.z + 15.1333) < .1,
    'The input sequence must actually bring the rig into the junction');
  game.hold(undefined);
  const stoppedAt = game.run('sim.time');
  const canSeeRig = game.run('boss => canyonHit(boss.x, boss.z, sim.p.x, sim.p.z) === 1');
  let warning;
  for (let frame = 0; frame < 15 / frameTime && !warning; frame++) {
    game.step(frameTime);
    checkPursuit();
    if (canSeeRig(boss)) {
      warning = game.strikes().find(s => s.owner === boss && s.kind === 'shear' && s.start >= stoppedAt);
    }
  }
  assert.ok(warning, 'Once the rig stops, the boss reaches attacking line of sight and warns');
});

function resolveWarnedOrdnance(game, inspect = () => {}) {
  const tick = game.run('() => { sim.time += dt; combatStepOrdnance(dt); }');
  for (let frame = 0; frame < 4 / dt; frame++) {
    if (!game.strikes().length) return;
    tick();
    inspect();
  }
  assert.equal(game.strikes().length, 0, 'The staged warnings must reach resolution');
}

test('narrows: the Cathedral beam hits on open ground but not through the ridge', () => {
  for (const blocked of [false, true]) {
    const { game, boss } = isolateBoss(45, { site: 'narrows' }, 'cathedral');
    Object.assign(game.player, blocked ? narrowsWest : { x: 4, z: 0 }, { inv: 0 });
    Object.assign(boss, blocked ? narrowsEast : { x: 0, z: 0 }, { bossCycle: 1 });
    const hull = game.player.hp;
    game.run('boss => combatBossTell(boss)')(boss);
    if (!blocked) assert.ok(game.strikes().some(s => s.kind === 'nave-beam' && s.at > game.run('sim.time')));
    assert.equal(game.player.hp, hull, 'The beam warns before it damages hull');
    resolveWarnedOrdnance(game);
    assert.equal(game.player.hp, blocked ? hull : hull - 1,
      blocked ? 'The ridge shields the rig from the direct beam' : 'An exposed rig is still vulnerable');
  }
});

test('narrows: a Locomotive ride does not carry the boss or its hitbox through the ridge', () => {
  for (const blocked of [false, true]) {
    const { game, boss } = isolateBoss(25, { site: 'narrows' }, 'locomotive');
    Object.assign(game.player, blocked ? narrowsWest : { x: 3, z: 0 }, { inv: 0 });
    Object.assign(boss, blocked ? narrowsEast : { x: 0, z: 0 }, { bossCycle: 0 });
    const hull = game.player.hp;
    game.run('boss => combatBossTell(boss)')(boss);
    if (!blocked) assert.ok(game.strikes().some(s => s.kind === 'charge-track' && s.at > game.run('sim.time')));
    resolveWarnedOrdnance(game, () => {
      if (!blocked) return;
      assert.ok(!insideFirstRidge(boss) && boss.x > 12,
        'Resolving a charge cannot put the boss inside or beyond the intervening rock');
    });
    assert.equal(game.player.hp, blocked ? hull : hull - 1,
      blocked ? 'Rock stops the charge hitbox' : 'A warned charge still hits an exposed rig');
  }
});

test('narrows: the Architect places its barricades on open ground', () => {
  const { game, boss } = isolateBoss(25, { site: 'narrows' }, 'architect');
  Object.assign(game.player, { x: 5, z: 0 });
  Object.assign(boss, { x: 0, z: 0, bossCycle: 0 });
  game.run('boss => combatBossTell(boss)')(boss);
  const walls = game.enemies().filter(e => e.bossOwner === boss && e.bossAux === 'barricade');
  assert.ok(walls.length > 0, 'The Architect can still deploy support in the open approach');
  for (const wall of walls) {
    assert.ok(!insideFirstRidge(wall), `Barricade placed in rock at (${wall.x}, ${wall.z})`);
  }
});

test('narrows: a Teleporting elite warns and lands on open ground near the ridge', () => {
  const game = harness({ site: 'narrows' });
  game.goTo(8);
  game.run('combat.spawn = Infinity;');
  Object.assign(game.player, { x: 5, z: 0 });
  const elite = game.run("combatAddEnemy(combat.tuning, 'normal', 2, -5, false, 0, 0, ['teleporting'])");
  game.step();
  const marker = game.strikes().find(s => s.kind === 'elite-blink' && s.owner === elite);
  assert.ok(marker && marker.at > game.run('sim.time'), 'The elite still has a viable warned blink');
  assert.ok(!insideFirstRidge(marker), `Blink aimed into rock at (${marker.x}, ${marker.z})`);
  until(game, 2, () => !game.strikes().includes(marker), 'The warned blink must resolve');
  assert.ok(!insideFirstRidge(elite), 'The teleport cannot put the elite in rock');
  assert.deepEqual([elite.x, elite.z], [marker.x, marker.z], 'The elite lands at the warned destination');
});

test('narrows: both overtime bosses enter on open ground near the ridge end', () => {
  const game = harness({ site: 'narrows' });
  game.goTo(100);
  scheduleBosses(game, 100, ['shear', 'flywheel']);
  Object.assign(game.player, { x: 10, z: 13 });
  game.setView((x, z) => Math.hypot(x - game.player.x, z - game.player.z) < 12);
  const entered = new Map();
  until(game, 10, () => {
    for (const boss of game.enemies().filter(isBoss)) {
      if (entered.has(boss.bossId)) continue;
      assert.ok(!insideFirstRidge(boss), `${boss.bossId} entered in rock at (${boss.x}, ${boss.z})`);
      entered.set(boss.bossId, boss);
    }
    return entered.size === 2;
  }, 'Rejecting blocked entries must not discard either boss');
  assert.deepEqual([...entered.keys()].sort(), ['flywheel', 'shear']);
});

test('narrows: a lofted Director shell can still warn and hit across the ridge', () => {
  const { game, boss } = isolateBoss(45, { site: 'narrows' }, 'director');
  Object.assign(game.player, narrowsWest, { inv: 0 });
  Object.assign(boss, narrowsEast, { bossReady: 0 });
  const hull = game.player.hp;
  game.setView(() => false);
  game.step();
  assert.ok(!game.strikes().some(s => s.owner === boss), 'The lofted attack still needs the boss on camera');

  Object.assign(boss, narrowsEast);
  game.setView((x, z) => Math.hypot(x - game.player.x, z - game.player.z) < 12);
  game.step();
  const shell = game.strikes().find(s => s.kind === 'directive-shell' && s.owner === boss &&
    s.x === game.player.x && s.z === game.player.z);
  assert.ok(shell && shell.at > game.run('sim.time'), 'Rock does not block a lofted shell warning');
  assert.equal(game.player.hp, hull, 'The indirect attack still warns before damaging hull');
  resolveWarnedOrdnance(game);
  assert.equal(game.player.hp, hull - 1, 'The lofted shell still hits the warned position');
});

test('narrows: Event Horizon keeps warning and drifting on the rig’s side of the ridge', () => {
  const { game, boss } = isolateBoss(45, { site: 'narrows' }, 'event-horizon');
  const rig = { x: 5.5, z: 0 };
  Object.assign(game.player, rig, { inv: 0 });
  Object.assign(boss, { x: 5.5, z: -4 });
  game.setView((x, z) => Math.hypot(x - game.player.x, z - game.player.z) < 12);

  const hull = game.player.hp;
  const seen = new Set();
  until(game, 12, () => {
    // Keep posing the same target to each cycle, even after the singularity pulls.
    Object.assign(game.player, rig);
    const live = game.strikes();
    for (const strike of live) {
      if (strike.owner !== boss || strike.kind !== 'singularity' || seen.has(strike)) continue;
      const { x, z, endX, endZ, start, at, travel } = strike;
      assert.equal(strike.shape, 'drift');
      assert.ok(at > game.run('sim.time') && Math.abs(at - start - 1.16) < 1e-8,
        'Each cycle gives the full warning before the singularity becomes active');
      const distance = Math.hypot(endX - x, endZ - z);
      assert.ok(travel > 0 && Number.isFinite(distance) && distance > .5, 'The warned singularity must drift');
      for (let i = 0; i <= 20; i++) {
        const point = { x: x + (endX - x) * i / 20, z: z + (endZ - z) * i / 20 };
        assert.ok(!insideFirstRidge(point), 'The warned drift stays out of the ridge from start to end');
      }
      seen.add(strike);
    }
    return [...seen].filter(strike => !live.includes(strike)).length >= 2;
  }, 'The exposed boss must warn and resolve more than one singularity near the ridge');
  assert.ok(game.player.hp < hull && [...seen].some(strike => strike.hit),
    'An active singularity can hit the rig at its original position');
});

function assertLockedStrip(game, shot, target) {
  assert.equal(shot.shape, 'strip');
  const c = Math.cos(shot.angle), s = Math.sin(shot.angle);
  const dx = target.x - shot.x, dz = target.z - shot.z;
  assert.ok(Math.abs(dx * c + dz * s) <= shot.length, 'The warned strip reaches the locked target');
  assert.ok(Math.abs(dz * c - dx * s) < shot.r / 4, 'The warned centerline aims at the locked target');

  const bounds = game.value('sim.site');
  const away = [1, -1].map(sign => ({
    x: target.x - sign * s * (shot.r * 2 + .25),
    z: target.z + sign * c * (shot.r * 2 + .25),
  })).find(({ x, z }) => Math.abs(x) <= bounds.halfX && Math.abs(z) <= bounds.halfZ);
  assert.ok(away, 'There is a reachable step out of the warned strip');
  const impact = game.run(`(shot, point) => {
    sim.strikes.splice(0, sim.strikes.length, { ...shot });
    Object.assign(sim.p, point, { hp: fieldHull, inv: 0 });
    sim.time = shot.at - dt;
    combatStepOrdnance(dt);
    const stillWarned = sim.p.hp === fieldHull;
    sim.time = shot.at;
    combatStepOrdnance(dt);
    return [stillWarned, sim.p.hp < fieldHull];
  }`);
  assert.deepEqual(Array.from(impact(shot, target)), [true, true], 'The locked lane hurts if you stay, but not before its tell resolves');
  assert.deepEqual(Array.from(impact(shot, away)), [true, false], 'Stepping out of the same warned lane avoids the hit');
}

test('each Hydra head locks its link onto the rig from its own position', () => {
  const { game, boss } = isolateBoss(45, { site: 'range' }, 'hydra');
  Object.assign(boss, { x: -6, z: 0 });
  game.run('boss => combatBossTell(boss)')(boss);
  const links = game.strikes().filter(s => s.kind === 'hydra-link');
  assert.equal(links.length, 2);
  assert.equal(new Set(links.map(s => s.source)).size, 2);
  for (const link of links) assertLockedStrip(game, link, { x: 0, z: 0 });
});

test('a Cathedral turret aims its own warning at the rig instead of along the boss axis', () => {
  const { game, boss } = isolateBoss(45, { site: 'range' }, 'cathedral');
  Object.assign(boss, { x: -6, z: 0 });
  game.run('boss => combatBossTell(boss)')(boss);
  const turrets = game.enemies().filter(e => e.bossAux === 'turret');
  assert.ok(turrets.length > 0);
  for (const turret of turrets) {
    const shot = game.run(`unit => {
      sim.strikes.length = 0;
      Object.assign(sim.p, { x: 0, z: 0 });
      unit.auxReady = combat.bossAttackAt = sim.time;
      combatBossAuxStep(unit, Math.hypot(unit.x, unit.z));
      return sim.strikes.find(s => s.kind === 'turret-shot' && s.source === unit);
    }`)(turret);
    assert.ok(shot, 'The in-range off-axis turret schedules a locked shot');
    assertLockedStrip(game, shot, { x: 0, z: 0 });
  }
});

test('the Cathedral warns a damaging beam into a Flats corner from an exterior approach', () => {
  const { game, boss } = isolateBoss(45, { site: 'flats' }, 'cathedral');
  const { halfX, halfZ } = game.value('sim.site');
  Object.assign(game.player, { x: halfX, z: halfZ });
  Object.assign(boss, { x: halfX + 4, z: halfZ - 4, bossCycle: 0 });
  game.run('boss => combatBossTell(boss)')(boss);
  const beam = game.strikes().find(s => s.kind === 'nave-beam' && s.owner === boss);
  assert.ok(beam?.shape === 'strip' && beam.length > .5 && beam.r > 0,
    'Keep a nondegenerate warning when the exterior aim line meets only the corner');
  assert.ok(beam.at > game.run('sim.time'), 'The corner attack must still telegraph');
  const hull = game.player.hp;
  game.run(`beam => {
    sim.strikes.splice(0, sim.strikes.length, beam);
    sim.p.inv = 0;
    sim.time = beam.at;
    combatStepOrdnance(dt);
  }`)(beam);
  assert.ok(game.player.hp < hull, 'The warned beam reaches a rig that stays in the corner');
});

test('diagonal warnings still reach a rig against the Range boundary', () => {
  for (const [wave, id, bossZ, kind] of [
    [25, 'architect', -4, 'crush'],
    [60, 'board', -1, 'board-emergency'],
  ]) {
    const { game, boss } = isolateBoss(wave, { site: 'range' }, id);
    const target = { x: game.run('sim.site.halfX'), z: 0 };
    Object.assign(game.player, target);
    Object.assign(boss, { x: target.x - 4, z: bossZ });
    if (id === 'board') {
      boss.hp = boss.maxHP * .19;
      game.run('boss => combatBoardPhase(boss)')(boss);
      assert.equal(boss.bossPhase, 5);
    }
    game.run('boss => combatBossTell(boss)')(boss);
    const center = game.strikes().find(s => s.kind === kind && s.shape === 'strip');
    assert.ok(center, `${id} schedules a diagonal cut`);
    assertLockedStrip(game, center, target);
  }
});

test('the visible Board opens Emergency against a midrange Flats kite', () => {
  const { game, boss } = isolateBoss(60, { site: 'flats' }, 'board');
  Object.assign(boss, { x: -16, z: 0, hp: boss.maxHP * .19 });
  const visible = (x, z) => Math.hypot(x - game.player.x, z - game.player.z) <= 22;
  visible.bossVisible = visible;
  game.setView(visible);

  const warning = until(game, 2, () => {
    const distance = Math.hypot(boss.x - game.player.x, boss.z - game.player.z);
    assert.ok(distance >= 14 && distance <= 17 && visible(boss.x, boss.z),
      'Keep the Board visibly at midrange, outside its usual close-range initiation distance');
    game.hold(distance < 15.5 ? 'right' : undefined);
    return game.strikes().find(s => s.owner === boss && s.kind === 'board-emergency' && s.shape === 'strip');
  }, 'The exposed Board must issue a telegraphed opening within two seconds of entering Emergency');
  game.hold(undefined);
  assert.equal(boss.bossPhase, 5);
  assert.ok(warning.at > game.run('sim.time'), 'The opening still gives the rig a warning');
  assertLockedStrip(game, warning, { x: game.player.x, z: game.player.z });
});

test('the Locomotive does not deal untelegraphed body contact during a charge', () => {
  const { game, boss } = isolateBoss(25, { site: 'range' }, 'locomotive');
  Object.assign(boss, { x: -6, z: 0 });
  game.player.inv = 0;
  let hull = game.player.hp;
  game.run('boss => combatBossTell(boss)')(boss);
  const tracks = game.strikes().filter(s => s.kind === 'charge-track');
  const [track] = tracks;
  assert.ok(track && track.at > game.run('sim.time'));

  game.hold('down');
  for (let frame = 0; frame < 9; frame++) game.step();
  game.hold(undefined);
  assert.ok(game.player.z > 0, 'Walk sideways after the charge has locked');
  const end = track.at + track.travel;
  until(game, 5, () => {
    const now = game.run('sim.time');
    if (game.player.hp < hull) {
      assert.ok(tracks.some(lane => {
        const dx = game.player.x - lane.x, dz = game.player.z - lane.z;
        const c = Math.cos(lane.angle), s = Math.sin(lane.angle);
        return now >= lane.at && now <= lane.at + lane.travel + dt &&
          Math.abs(dx * c + dz * s) <= lane.length && Math.abs(dz * c - dx * s) <= lane.r;
      }), 'Only an active, advertised charge hitbox may damage the rig during this pass');
      hull = game.player.hp;
    }
    return now >= end;
  }, 'The Locomotive must finish its first charge pass');
});

function warnedChargePair(game, boss) {
  game.run('boss => combatBossTell(boss)')(boss);
  const tracks = Array.from(game.strikes()).filter(s => s.kind === 'charge-track' && s.owner === boss)
    .sort((a, b) => a.at - b.at);
  assert.equal(tracks.length, 2, 'Clipping the outward leg cannot discard its return leg');
  const endpoint = (track, sign) => ({
    x: track.x + sign * Math.cos(track.angle) * track.length,
    z: track.z + sign * Math.sin(track.angle) * track.length,
  });
  for (const track of tracks) {
    assert.ok(track.shape === 'strip' && track.length > .5 && track.r > 0 && track.travel > 0,
      'Each warning must describe a real, damaging travel lane');
    assert.ok(track.at > game.run('sim.time'), 'Warn the rig before either charge');
  }
  const [outbound, inbound] = tracks;
  assert.ok(inbound.at >= outbound.at + outbound.travel - 1e-8);
  const stop = endpoint(outbound, 1), resume = endpoint(inbound, -1);
  assert.ok(Math.hypot(stop.x - resume.x, stop.z - resume.z) < 1e-6,
    'The return must start at the warned end of the outward leg');
  return tracks.map(track => [endpoint(track, -1), endpoint(track, 1)]);
}

test('a first-cycle Locomotive near the Range wall warns two contiguous charge tracks', () => {
  const { game, boss } = isolateBoss(25, { site: 'range' }, 'locomotive');
  const { halfX, halfZ } = game.value('sim.site');
  Object.assign(game.player, { x: halfX, z: 0 });
  Object.assign(boss, { x: halfX - .3, z: -6, bossCycle: 0 });
  for (const { x, z } of warnedChargePair(game, boss).flat()) {
    assert.ok(Math.abs(x) <= halfX + 1e-6 && Math.abs(z) <= halfZ + 1e-6,
      'A Range charge centerline must stay in the arena');
  }
});

test('the Locomotive warns a contiguous inward return from a tangent Flats corner approach', () => {
  for (const bossCycle of [0, 1]) {
    const { game, boss } = isolateBoss(25, { site: 'flats' }, 'locomotive');
    const { halfX, halfZ } = game.value('sim.site');
    Object.assign(game.player, { x: halfX, z: halfZ });
    Object.assign(boss, { x: halfX + 4, z: halfZ - 4, bossCycle });
    const [, [, destination]] = warnedChargePair(game, boss);
    const { x, z } = destination;
    assert.ok(Math.abs(x) <= halfX + 1e-6 && Math.abs(z) <= halfZ + 1e-6,
      'The warning must direct the return into the playable field');
    assert.ok(halfX - x > .25 || halfZ - z > .25,
      'The return must end meaningfully inward from the corner');
  }
});

test('an inbound Locomotive begins its charge beyond the Flats player wall without snapping', () => {
  const { game, boss } = isolateBoss(25, { site: 'flats' }, 'locomotive');
  const wall = game.run('sim.site.halfX');
  Object.assign(game.player, { x: wall - 1, z: 0 });
  Object.assign(boss, { x: wall + 4, z: 0 });
  game.run('boss => combatBossTell(boss)')(boss);
  const track = game.strikes().find(s => s.kind === 'charge-track');
  assert.ok(track && track.travel > dt);
  until(game, 5, () => game.run('sim.time') >= track.at, 'Resolve the start of the inbound charge');
  assert.ok(boss.x > wall, 'A charge starting beyond the player wall cannot snap its boss onto that wall');
  assert.ok(boss.x <= wall + 4 + .25, 'Start at the warned origin before traveling inward');
});

test('Fusion with Electrical Charge damages a Switchboard pylon without moving its live arc source', () => {
  const { game, boss } = isolateBoss(25, { site: 'range' }, 'switchboard');
  Object.assign(boss, { x: -6, z: 0 });
  game.run("activeProtocol = 'fusion';");
  game.run('boss => combatBossTell(boss)')(boss);
  const arcs = game.strikes().filter(s => s.kind === 'pylon-arc' && s.source?.bossAux === 'pylon');
  const offAxis = unit => unit?.x > 0 && unit?.z > 0;
  const arc = arcs.find(s => offAxis(s.source) || offAxis(s.target)) ?? arcs[0];
  assert.ok(arc, 'Spawn a real pylon supporting a telegraphed arc');
  const pylon = offAxis(arc.target) ? arc.target : arc.source;
  const at = [pylon.x, pylon.z], hp = pylon.hp;
  const touch = game.run('enemy => combatChargeHit(sim.p.x, sim.p.z, enemy, 1)');
  touch(pylon);
  assert.ok(pylon.hp > 0 && pylon.hp < hp, 'An anchored support stays vulnerable to the attack');
  assert.deepEqual([pylon.x, pylon.z], at, 'Fusion cannot tug a stationary pylon off its warned arc');
  game.run('enemy => combatRepel(enemy, sim.p.x, sim.p.z, 1)')(pylon);
  assert.deepEqual([pylon.x, pylon.z], at, 'Repulsion does not move a stationary pylon either');
  assert.ok(game.strikes().includes(arc), 'The surviving pylon still supports the same warning');

  const grunt = game.run("combatAddEnemy(combat.tuning, 'normal', 0, 4)");
  touch(grunt);
  assert.ok(grunt.hp > 0 && grunt.z < 4, 'Fusion still pulls a movable enemy with the same hit');
});

test('boss tells create distinct, avoidable player damage footprints', () => {
  // Replay production impact resolution on a grid. This compares actual unsafe
  // positions, not the names of effects, without body contact or weapon damage.
  const silhouettes = [];
  for (const wave of [5, 10, 15]) {
    const { game, boss } = isolateBoss(wave, { site: 'flats' });
    const warnings = bossWarning(game, boss);
    const sampleImpact = game.run(`(shots, x, z) => {
      sim.strikes.splice(0, sim.strikes.length, ...shots.map(shot => ({ ...shot })));
      Object.assign(sim.p, { x, z, hp: fieldHull, inv: 0 });
      for (let i = 0; sim.strikes.length && i < 720; i++) {
        combatStepOrdnance();
        sim.time += dt;
      }
      return sim.p.hp < fieldHull;
    }`);
    const now = game.run('sim.time');
    const origin = warnings[0];
    const local = [];
    for (let z = -8; z <= 8; z++) {
      for (let x = -8; x <= 8; x++) {
        game.run(`sim.time = ${now}`);
        local.push(sampleImpact(warnings, origin.x + x, origin.z + z));
      }
    }
    assert.ok(local.includes(true), `${boss.bossId} can hit without contact`);
    assert.ok(local.includes(false), `${boss.bossId} has a safe path`);
    silhouettes.push(local.join());
  }
  assert.equal(new Set(silhouettes).size, 3, 'The three bosses must not merely rename the same damage footprint');
});

test('the Board changes its attacks at four hull thresholds and is exposed in its fifth phase', () => {
  const { game, boss } = isolateBoss(60, { site: 'range' }, 'board');
  const full = boss.maxHP;
  const attacks = new Set();
  let phaseFourDamage;
  const exhaustedHit = () => {
    Object.assign(boss, { damageAllowance: 0, damageTime: game.run('sim.time') });
    const before = boss.hp;
    assert.equal(game.damage(boss, 1.5), false);
    return before - boss.hp;
  };
  for (let phase = 1; phase <= 5; phase++) {
    if (phase > 1) {
      const boundary = full * [0.8, 0.6, 0.4, 0.2][phase - 2];
      // Start just above the threshold, then cross it with real hits.
      boss.hp = boundary + full * .01;
      game.step();
      assert.equal(boss.bossPhase, phase - 1, 'Do not enter the next phase early');
      for (let hit = 0; hit < 300 && boss.hp >= boundary; hit++) exhaustedHit();
      assert.ok(boss.hp < boundary, 'Damage crosses the hull threshold');
      if (phase === 5) {
        game.player.hp = game.run('fieldHull');
        game.player.inv = 0;
      }
      game.step();
    }
    assert.equal(boss.bossPhase, phase);
    if (phase === 4) phaseFourDamage = exhaustedHit();
    if (phase === 5) {
      assert.ok(game.player.hp > 0 && !game.run('combat.done'), 'Entering the emergency phase is not a forced loss');
      assert.ok(exhaustedHit() > phaseFourDamage + 1e-8, 'The exposed Board takes more damage from an identical hit');
    }
    Object.assign(boss, { x: 6, z: 0 });
    const warnings = bossWarning(game, boss);
    attacks.add(JSON.stringify(warnings.map(s => [
      s.kind, s.r, s.length, s.gap, s.travel, Math.round((s.at - s.start) * 100),
    ])));
    const end = Math.max(...warnings.map(s => s.at + (s.travel ?? 0)));
    until(game, 8, () => game.run('sim.time') >= end + .25,
      `The Board's phase ${phase} warned attack must reach resolution`);
    if (phase < 5) game.run('sim.strikes.length = 0;');
  }
  assert.equal(attacks.size, 5, 'Each phase brings a distinct attack pattern');
  assert.ok(game.player.hp > 0 && !game.run('combat.done'), 'The emergency attack is not an automatic wipe');
  assert.equal(game.damage(boss, boss.hp * 1000), true, 'The exposed final phase is beatable');
  game.deaths();
  assert.ok(!game.enemies().includes(boss));
});

test('sustained close-range damage lets the Collector resolve its attack but can still defeat it', () => {
  const { game, boss } = isolateBoss(15, { site: 'range' });
  assert.equal(boss.bossId, 'collector');
  const initialHP = boss.hp;
  const playerHull = game.player.hp;
  game.player.inv = 0;

  const grunt = game.run("combatAddEnemy(combat.tuning, 'normal', 0, -6)");
  const gruntHP = grunt.hp;
  assert.equal(game.damage(grunt, .25), false);
  assert.equal(grunt.hp, gruntHP - .25, 'Normal enemies take the full hit during a boss wave');
  assert.equal(game.damage(grunt, 3), true, 'The same burst can still kill a normal enemy immediately');
  game.deaths();

  let nextHit = game.run('sim.time');
  let tell, resolved, defeated;
  for (let frame = 0; frame < Math.round(12 / dt) && !defeated; frame++) {
    // Hold the boss in range and outside body contact, even after the pull.
    Object.assign(boss, { x: 6, z: 0 });
    const now = game.run('sim.time');
    if (now >= nextHit - 1e-8) {
      defeated = game.damage(boss, 3);
      if (defeated) assert.ok(resolved, 'Sustained fire must not kill the Collector before its first snap');
      game.deaths();
      nextHit += .19;
    }
    game.step();
    tell ??= game.strikes().find(s => s.kind === 'collector' && s.owner === boss);
    if (!resolved && game.player.hp < playerHull) {
      assert.ok(tell && game.run('sim.time') >= tell.at - 1e-8, 'Only a resolved signature attack should cost hull');
      assert.ok(Math.hypot(game.player.x, game.player.z) > .1, 'The signature attack pulls the rig before the snap');
      assert.ok(boss.hp > 0 && boss.hp < initialHP, 'The Collector still takes real damage before the attack resolves');
      resolved = true;
    }
  }
  assert.ok(resolved, 'The Collector must complete a tell, pull and snap under sustained fire');
  assert.ok(defeated && !game.enemies().includes(boss), 'The same sustained damage can win the encounter');
});

test('Final Disposition executes a low-hull boss without weakening an already lethal hit', () => {
  for (const equipped of [false, true]) {
    for (const hp of [.05, .10]) {
      const { game, boss } = isolateBoss(5);
      Object.assign(boss, { hp, damageAllowance: 0, damageTime: game.run('sim.time') });
      if (equipped) {
        game.run(`fieldMods.push({ ...fieldModCatalog.universal.find(mod => mod.id === 'guillotine'), rank: 1 });`);
      }
      // With no allowance, an ordinary 1.5 hit deals .075. At .10 hull
      // only the direct-hit execution should finish the non-charger boss.
      const lethal = hp === .05 || equipped;
      const description = `${hp} hull, Final Disposition ${equipped ? 'equipped' : 'unequipped'}`;
      assert.equal(game.damage(boss, 1.5), lethal, description);
      game.deaths();
      assert.equal(game.enemies().includes(boss), !lethal, description);
    }
  }
});

test('a full Flats roster can recycle ordinary enemies but not its boss', () => {
  const { game, boss } = isolateBoss(5, { site: 'flats' });
  game.setView(() => false);
  game.run(`for (let i = 1; i < ${cap}; i++) combatAddEnemy(combat.tuning, 'normal', 25 + i % 10, i % 13 - 6);
    combat.spawn = 0;
    combat.deployment.available = Math.min(3, combat.deployment.remaining);`);
  boss.x = 300;
  const previous = Array.from(game.enemies());
  for (let i = 0; i < 4 / dt; i++) {
    game.step();
    assert.ok(game.enemies().length <= cap, 'Boss, escorts and ordinary enemies share the cap');
    assert.ok(game.enemies().includes(boss), 'The farthest offscreen boss may not be recycled');
  }
  assert.ok(previous.some(e => e !== boss && !game.enemies().includes(e)), 'Exercise actual recycling');
  assert.equal(game.run('score'), 0);
});

function wallet(game) {
  const raw = game.store.get('omarchy-game:excessive-measures:procurement');
  return raw ? JSON.parse(raw).credits : 0;
}

test('a boss survives past 60 seconds and blocks extraction until defeated', async () => {
  const { game, boss } = isolateBoss(5);
  game.run('combat.deployment.remaining = combat.deployment.available = 0;');
  const warnings = bossWarning(game, boss);
  const strike = game.run(`combatScheduleStrike('mortar', 0, 0, 120, 1, 1)`);
  const full = boss.hp;
  assert.equal(game.damage(boss, full / 10), false);
  assert.ok(boss.hp > 0 && boss.hp < full, 'The live boss accepts nonlethal damage');
  game.run(`const deadline = 5 * ${seconds};
    const shift = deadline - dt / 2 - sim.time;
    for (const pending of sim.strikes) {
      pending.start += shift;
      pending.at += shift;
    }
    sim.time = deadline - dt / 2;
    combat.deployment.elapsed = 60 - dt / 2;`);
  game.step();
  assert.ok(game.run('sim.time') >= 5 * seconds, 'Cross the old absolute Wave 5 deadline');
  assert.ok(game.enemies().includes(boss), 'The old time boundary cannot retire the boss');
  assert.ok(warnings.every(warning => game.strikes().includes(warning)), 'Crossing 60 seconds does not cancel its attack');
  assert.ok(game.strikes().includes(strike), 'Crossing 60 seconds does not clear unrelated player ordnance');
  assert.equal(game.offer(), null);
  assert.equal(game.resolve('extract'), false);
  assert.equal(game.run('score'), 0);

  assert.equal(game.damage(boss, boss.hp * 1000), true);
  game.deaths();
  const offer = until(game, 5, () => game.offer(), 'Defeating the last hostile allows the field offer');
  assert.equal(offer?.wave, 5);
  assert.equal(offer.choices.length, 3);
  assert.equal(offer.canExtract, true);
  assert.ok(!game.enemies().includes(boss));
  assert.ok(warnings.every(warning => !game.strikes().includes(warning)));
  assert.equal(game.run('score'), 1);
  assert.equal(game.resolve('extract'), true);
  await game.receipt();
  assert.equal(wallet(game), game.run('5 * PART_ECONOMY.wave + PART_ECONOMY.extraction') + 15);
  assert.deepEqual(game.value('newlyUnlocked'), [boss.bossId]);
});

test('retry clears a live boss and pending attack, then schedules the same first encounter again', () => {
  const { game, boss } = isolateBoss(5);
  assert.ok(bossWarning(game, boss).length);
  game.reset();
  assert.equal(game.run('sim.time'), 0);
  assert.equal(game.run('combat.wave'), 0);
  assert.equal(game.enemies().length, 0);
  assert.equal(game.strikes().length, 0);
  assert.equal(game.run('score'), 0);
  game.goTo(5);
  scheduleBosses(game, 5, [boss.bossId]);
  const nextBoss = openingBoss(game, 5);
  assert.equal(nextBoss.bossId, boss.bossId);
  assert.notEqual(nextBoss, boss);
});

function defeatAndLose(game, boss) {
  assert.equal(game.damage(boss, boss.hp * 100), true, 'Ordinary combat damage can finish a boss');
  game.deaths();
  game.deaths();
  assert.ok(!game.enemies().includes(boss));
  game.run("combatAddEnemy(combat.tuning, 'normal', -12, -5);");
  game.run('combat.spawn = 0;');
  for (let i = 0; i < 8 / dt; i++) {
    game.step();
    assert.ok(!game.enemies().some(isBoss), 'A defeated boss does not respawn in its wave');
  }
  game.player.hp = 0;
  game.step();
  assert.equal(game.run('state'), 'over', 'File results through the genuine failed-run debrief');
}

test('each boss defeat pays once and unlocks exactly its own research file, even on a loss', async () => {
  const store = new Map();
  const discoveries = new Set();
  const first = Object.entries(originalBoss).map(([wave, id]) => [id, Number(wave)]);
  const others = harness().value(`combatBosses
    .filter(boss => boss.tier < 4 && !${JSON.stringify(Object.values(originalBoss))}.includes(boss.id))
    .map(({ id, tier }) => [id, { 1: 5, 2: 25, 3: 45 }[tier]])`);
  for (const [id, wave] of [...first, ...others]) {
    const { game, boss } = isolateBoss(wave, { store }, id);
    const previousWallet = wallet(game);
    assert.deepEqual(game.value('newlyUnlocked'), [], 'An encounter alone grants no research');
    defeatAndLose(game, boss);
    await game.receipt();
    const ordinary = game.run(`Math.floor(score / PART_ECONOMY.killsPerCredit) + combat.wave * PART_ECONOMY.wave`);
    assert.equal(wallet(game) - previousWallet - ordinary, 15, 'A boss defeat adds exactly 15 parts credits');
    const after = wallet(game);
    game.run('finish(false);');
    await game.receipt();
    assert.equal(wallet(game), after, 'Re-entering debrief cannot pay a second time');
    const files = game.value('newlyUnlocked');
    assert.equal(files.length, 1, `Only one file unlocks for ${boss.bossId}`);
    const [file] = files;
    assert.ok(!discoveries.has(file), 'Other encounters have distinct files');
    discoveries.add(file);
    game.run('buildResearchLedger()');
    const ledger = game.elements.get('research-ledger');
    const listed = ledger.children.flatMap(group => group.children.map(node => node.dataset.researchId));
    assert.ok(listed.includes(file), 'The new protocol appears in the Research Dept ledger');

    const reloaded = harness({ store });
    reloaded.run('syncDisciplines()');
    assert.deepEqual(reloaded.value('researchFileIds.filter(id => protocolUnlocked(id, disciplineProgress)).sort()'),
      [...discoveries].sort(), 'Only defeated bosses are unlocked after reload');
    reloaded.run('id => equipResearchProtocol(id)')(file);
    assert.equal(reloaded.run('equippedProtocol'), file, 'The discovery is an equippable protocol');
  }
  assert.equal(discoveries.size, 18);
});

test('seeded boss defeats cannot change career credits or discoveries', async () => {
  const store = new Map([['omarchy-game:excessive-measures:procurement', '{"credits":17,"owned":[]}']]);
  const snapshot = Array.from(store);
  const { game, boss } = isolateBoss(5, { store, fixedSeed: true });
  defeatAndLose(game, boss);
  await game.receipt();
  assert.deepEqual(Array.from(store), snapshot);
  assert.deepEqual(game.value('newlyUnlocked'), []);
});

function clearBoard(game, boss) {
  assert.equal(boss.bossId, 'board');
  game.run('combat.deployment.remaining = combat.deployment.available = 0;');
  boss.hp = boss.maxHP * .15;
  game.step();
  assert.equal(boss.bossPhase, 5);
  assert.equal(game.damage(boss, boss.hp * 1000), true);
  game.deaths();
  game.deaths();
  const offer = until(game, 5, () => game.offer(), 'Board defeat opens a victory offer after the clear');
  assert.equal(offer.wave, 60);
  assert.equal(offer.boardVictory, true);
  assert.equal(offer.canExtract, true);
  return offer;
}

test('Board victory pays 100 once and permanently unlocks Executive Privilege and optional plating', async () => {
  const store = new Map();
  const { game, boss } = isolateBoss(60, { store }, 'board');
  assert.equal(game.run('executiveUnlocked()'), false);
  game.run('setExecutivePlating(true);');
  assert.equal(game.run('executivePlating'), false, 'A career cannot equip the chassis before victory');
  clearBoard(game, boss);
  assert.equal(game.resolve('extract'), true);
  await game.receipt();

  const ordinary = game.run('60 * PART_ECONOMY.wave + PART_ECONOMY.extraction');
  assert.equal(wallet(game), ordinary + 100, 'The Board receives its own bonus, not a regular boss bonus');
  assert.deepEqual(game.value('newlyUnlocked'), ['executive']);
  assert.equal(game.run('RESEARCH_FILES.executive.title'), 'Executive Privilege');
  game.run('finish(true);');
  await game.receipt();
  assert.equal(wallet(game), ordinary + 100);

  const reloaded = harness({ store });
  reloaded.run('syncDisciplines();');
  assert.equal(reloaded.run('executiveUnlocked()'), true, 'The victory designation and chassis entitlement survive reload');
  assert.equal(reloaded.run('executivePlating'), false, 'The reward does not automatically change the chassis');
  reloaded.run('setExecutivePlating(true); equipResearchProtocol("executive");');

  const equipped = harness({ store });
  equipped.run('syncDisciplines();');
  assert.equal(equipped.run('equippedProtocol'), 'executive');
  assert.equal(equipped.run('executivePlating'), true, 'The optional chassis preference survives reload');
  const seeded = harness({ store, fixedSeed: true });
  assert.equal(seeded.run('executiveUnlocked()'), false, 'Seeded runs do not import the career victory');
  assert.equal(seeded.run('executivePlating'), false, 'Seeded runs do not import the career chassis setting');
  equipped.run('setExecutivePlating(false);');
  const reverted = harness({ store });
  reverted.run('syncDisciplines();');
  assert.equal(reverted.run('executivePlating'), false);
  assert.equal(reverted.run('executiveUnlocked()'), true, 'Reverting cosmetics does not revoke the victory');
});

test('a seeded Board victory can continue with an experiment without changing the career', async () => {
  const store = new Map([['omarchy-game:excessive-measures:procurement', '{"credits":17,"owned":[]}']]);
  const snapshot = Array.from(store);
  const { game, boss } = isolateBoss(60, { store, fixedSeed: true }, 'board');
  const offer = clearBoard(game, boss);
  const [choice] = offer.choices;
  assert.ok(choice);
  assert.equal(game.resolve(0), true, 'Use the usual field selection to continue');
  assert.equal(game.run('combat.wave + 1'), 61);
  assert.equal(game.run('state'), 'playing');
  assert.equal(game.offer(), null);
  assert.equal(game.run('id => combatModRank(id)')(choice.id), choice.rank);

  game.player.hp = 0;
  game.step();
  assert.equal(game.run('state'), 'over');
  await game.receipt();
  game.run('setExecutivePlating(true);');
  assert.equal(game.run('executiveUnlocked()'), false);
  assert.equal(game.run('executivePlating'), false);
  assert.deepEqual(game.value('newlyUnlocked'), []);
  assert.deepEqual(Array.from(store), snapshot, 'Seeded Board victory must not write the career');
});

test('Final Cut executes a spawned ordinary foe only below 30% hull', () => {
  const game = harness();
  game.run("activeProtocol = 'guillotine'; combat.spawn = Infinity;");
  const spawn = game.run("x => combatAddEnemy(combat.tuning, 'normal', x, 0)");
  const above = spawn(3), below = spawn(5);
  assert.equal(game.damage(above, above.hp * .69), false);
  assert.equal(game.damage(below, below.hp * .71), false);
  const aboveHP = above.hp;

  until(game, 4, () => !game.enemies().includes(below), 'Final Cut must execute the ordinary foe at 29% hull');
  assert.ok(game.enemies().includes(above), 'The nearer ordinary foe at 31% hull is not eligible');
  assert.equal(above.hp, aboveHP, 'Final Cut does not damage an ineligible target');
  assert.equal(game.run('score'), 1);
});

test('Executive Privilege absorbs one lethal hit per run, not one per wave', () => {
  const game = harness();
  const equip = game.run("() => { activeProtocol = 'executive'; combat.spawn = Infinity; }");
  const contact = game.run(`() => {
    const enemy = combatAddEnemy(combat.tuning, 'normal', sim.p.x, sim.p.z);
    Object.assign(enemy, { phase: 'rest', timer: Infinity });
    return enemy;
  }`);
  const ready = () => until(game, 8, () => game.player.inv === 0, 'Temporary hit protection must wear off');
  const restored = game.run('Math.min(3, fieldHull)');

  equip();
  game.player.hp = 2;
  contact();
  game.step();
  assert.equal(game.player.hp, 1, 'A nonlethal hit does not trigger the protocol');
  game.replace([]);
  ready();

  const last = contact();
  game.step();
  assert.equal(game.player.hp, restored, 'The lethal hit restores three hull, capped at maximum');
  assert.equal(game.run('combat.done'), false);
  assert.ok(game.player.inv > 0 && Number.isFinite(game.player.inv));
  game.step();
  assert.equal(game.player.hp, restored, 'The immediate follow-up contact is blocked');
  assert.equal(game.damage(last, 1000), true);
  game.deaths();

  game.run('combat.deployment.remaining = combat.deployment.available = 0;');
  const offer = until(game, 5, () => game.offer(), 'Clear Wave 1 using the real field offer');
  assert.equal(offer.wave, 1);
  assert.equal(game.resolve('skip'), true);
  assert.equal(game.run('combat.wave + 1'), 2);
  game.run('combat.spawn = Infinity;');
  ready();
  game.player.hp = 1;
  contact();
  game.step();
  assert.equal(game.player.hp, 0);
  assert.equal(game.run('state'), 'over', 'A wave transition does not refresh the save');

  game.reset();
  equip();
  game.player.hp = 1;
  contact();
  game.step();
  assert.equal(game.player.hp, restored, 'A fresh run restores the protocol use');

  game.reset();
  game.run("activeProtocol = 'none'; combat.spawn = Infinity;");
  game.player.hp = 1;
  contact();
  game.step();
  assert.equal(game.player.hp, 0);
  assert.equal(game.run('state'), 'over', 'Without the protocol, hull failure is unchanged');
});

test('an Electrified broodmother is ready inside five units and keeps the .82-second warning', () => {
  const { game, elite } = specialistElite('broodmother', 'electrified', 5.25);
  const hull = game.player.hp;
  game.step();
  assert.ok(!game.strikes().some(s => s.kind === 'elite-shock'));
  elite.x = 4.75;
  game.step();
  const tell = game.strikes().find(s => s.kind === 'elite-shock' && s.owner === elite);
  assert.ok(tell, 'A newly spawned elite warns on its first in-range tick');
  assert.ok(Math.abs(tell.at - tell.start - .82) <= dt + 1e-8);
  Object.assign(game.player, { x: tell.x - 2, z: tell.z });
  until(game, 2, () => game.player.hp < hull, 'A warned shock deals hull damage beyond contact range');
  assert.ok(game.run('sim.time') >= tell.at - 1e-8);
  assert.ok(elite.hp > 0);
});

test('a Teleporting splitter warns on its first in-range tick before blinking to a safe position', () => {
  const { game, elite } = specialistElite('splitter', 'teleporting', 12.25);
  game.player.inv = Infinity;
  game.step();
  assert.ok(!game.strikes().some(s => s.kind === 'elite-blink'));
  elite.x = 11.75;
  game.step();
  const tell = game.strikes().find(s => s.kind === 'elite-blink' && s.owner === elite);
  assert.ok(tell && tell.at > game.run('sim.time') + dt, 'A fresh splitter can warn from nearly twelve units out');
  const { halfX, halfZ } = game.value('sim.site');
  assert.ok(Math.abs(tell.x) <= halfX && Math.abs(tell.z) <= halfZ);
  assert.ok(Math.hypot(tell.x - game.player.x, tell.z - game.player.z) > 1, 'The warned arrival leaves the rig room');

  let previous = { x: elite.x, z: elite.z };
  until(game, 3, () => {
    const blinked = Math.hypot(elite.x - previous.x, elite.z - previous.z) > 1;
    if (blinked) assert.ok(game.run('sim.time') >= tell.at - 1e-8, 'Do not blink before the tell resolves');
    previous = { x: elite.x, z: elite.z };
    return blinked;
  }, 'The warned blink resolves as a discontinuity');
  assert.ok(elite.hp > 0 && Math.hypot(elite.x - tell.x, elite.z - tell.z) < .25,
    'The live splitter appears at the warned position');
});
