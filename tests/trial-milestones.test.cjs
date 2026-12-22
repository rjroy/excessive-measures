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
  section('const formatScore =', 'const KEY_REPEAT'),
  section('const garageRanks =', 'let garageSlot'),
  section('function garageProgress(', 'function garageControl('),
  section('let trialNoticeRun', 'let benchSource'),
  section('function paintTrialNotice(', 'function bindBench()'),
  section('function fieldText(', 'function paintFieldOffer('),
  section('function readout(', 'const BOSS_ACTION'),
].join('\n'));
const dt = 1 / 60;

function harness({ store = new Map(), fixedSeed = false, storage = true, locks, beforeWrite } = {}) {
  const writes = [];
  const elements = new Map();
  const node = () => ({
    textContent: '', children: [], dataset: {}, style: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  function element(id) {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  }
  const context = vm.createContext({
    NAME: 'excessive-measures', score: 0, shake: 0, state: 'playing', dt,
    launchParam: id => id === 'seed' && fixedSeed ? '37' : null,
    Date: { now: () => 37 },
    document: { createElement: node }, $: element,
    isHeld: () => false, wasPressed: () => false,
    fx() {}, sound() {}, noise() {},
  });
  if (locks) context.navigator = { locks };
  if (storage) context.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem(key, value) {
      writes.push(key);
      beforeWrite?.();
      store.set(key, String(value));
    },
  };
  rules.runInContext(context);
  const run = code => vm.runInContext(code, context);
  return {
    run, writes,
    reset: run(`(site = 'range') => {
      resetCombat(site);
      combat.fire = combat.special = Infinity;
      sim.p.inv = Infinity;
    }`),
    step: run('() => stepCombat(dt)'),
    player: run('sim.p'),
    enemies: run('sim.enemies'),
    damage: run('(enemy, amount) => combatDamage(enemy, amount)'),
    award: (id, amount) => run('(id, amount) => trialAward(id, amount)')(id, amount),
    rank: id => run('id => trialRank(id)')(id),
    progress: id => run('id => trialProgress(id)')(id),
    best: () => run('trialBestStreak()'),
    notices: () => Array.from(run('trialRun.notices')),
    items: () => Array.from(run('trialItems()')),
    unlocked: id => run('id => trialUnlocked(id)')(id),
    equip: (id, slot) => run('(id, slot) => trialEquip(id, slot)')(id, slot),
    equipped: slot => run('slot => trialLoadout[slot]')(slot),
    flush: () => run('trialFlush()'),
    paintTrialNotice() {
      run('paintTrialNotice(dt)');
      return element('hud-trial-notice').textContent;
    },
    pausedTrialMap() {
      run('paintPausedTrials()');
      return element('paused-trial-map').children
        .filter(marker => marker.dataset.visited !== undefined)
        .map(marker => marker.dataset.visited === 'true');
    },
    debrief() {
      run('paintDebriefTrials()');
      return {
        status: element('over-trial-status').textContent,
        rows: element('over-trial-list').children.map(row => row.children.map(child => child.textContent)),
      };
    },
  };
}

function goTo(game, wave) {
  game.player.inv = Infinity;
  // Skip unrelated wave cleanup and offers, not milestone boss deployment.
  game.run(`wave => {
    while (combat.wave + 1 < wave) {
      sim.enemies.length = sim.strikes.length = 0;
      combatOffer();
      resolveOffer('skip');
    }
  }`)(wave);
  assert.equal(game.run('combat.wave + 1'), wave);
}

function openingBoss(game, wave) {
  for (let frame = 0; frame < 8 / dt; frame++) {
    game.step();
    const boss = game.enemies.find(enemy => enemy.bossId);
    if (boss) {
      assert.ok(boss.hp > 0, `Wave ${wave} deployed a live boss`);
      game.enemies.splice(0, game.enemies.length, boss);
      return boss;
    }
  }
  assert.fail(`Wave ${wave} did not deploy its boss`);
}

function defeat(game, boss) {
  assert.equal(game.damage(boss, boss.hp * 1000), true);
  game.run('combatDeaths(); combatDeaths();');
  assert.ok(!game.enemies.includes(boss));
}

function contact(game, expectedLoss) {
  const hp = game.player.hp;
  game.player.inv = 0;
  const escort = game.run(`combatAddEnemy(combat.tuning, 'normal', sim.p.x + .1, sim.p.z)`);
  game.step();
  assert.equal(game.player.hp, hp - expectedLoss);
  assert.ok(game.player.inv > 0, 'The contact reached the rig, even if absorbed');
  game.player.inv = Infinity;
  const index = game.enemies.indexOf(escort);
  if (index >= 0) game.enemies.splice(index, 1);
}

test('Precision Gold jumps Silver: only hull loss between actual boss arrival and defeat counts', () => {
  const store = new Map();
  const game = harness({ store });
  game.reset();
  goTo(game, 5);
  contact(game, 1); // Boss wave has begun, but the boss has not entered.
  assert.ok(!game.enemies.some(e => e.bossId));
  defeat(game, openingBoss(game, 5));
  assert.equal(game.progress('precision'), 1);
  assert.equal(game.rank('precision'), 1);

  goTo(game, 10);
  const second = openingBoss(game, 10);
  game.run(`fieldMods.push({ ...fieldModCatalog.universal.find(mod => mod.id === 'barrier'), rank: 1 });`);
  contact(game, 0); // The real barrier absorbs the hit.
  defeat(game, second);
  assert.equal(game.progress('precision'), 2);
  assert.equal(game.rank('precision'), 1);
  contact(game, 1); // The boss is gone, but we're still on its wave.

  goTo(game, 15);
  defeat(game, openingBoss(game, 15));
  assert.equal(game.progress('precision'), 3);
  assert.equal(game.best(), 3);
  assert.equal(game.rank('precision'), 3);
  for (const rank of [1, 2, 3]) assert.equal(game.unlocked(`precision-${rank}`), true);
  game.flush();
  const reload = harness({ store });
  reload.reset();
  assert.equal(reload.progress('precision'), 3);
  assert.equal(reload.best(), 3);
  assert.equal(reload.rank('precision'), 3);
});

test('Precision hull loss breaks the streak and redeployment cannot join two streaks for Gold', () => {
  const game = harness();
  game.reset();
  for (const wave of [5, 10, 15, 20]) {
    goTo(game, wave);
    const boss = openingBoss(game, wave);
    if (wave === 10) {
      contact(game, 1);
      game.player.hp++; // Restoring the hull must not erase the failed encounter.
    }
    defeat(game, boss);
    if (wave === 10) assert.equal(game.progress('precision'), 1);
  }
  assert.equal(game.progress('precision'), 3);
  assert.equal(game.best(), 2);
  assert.equal(game.rank('precision'), 1);

  game.reset();
  for (const wave of [5, 10]) {
    goTo(game, wave);
    defeat(game, openingBoss(game, wave));
  }
  assert.equal(game.progress('precision'), 5);
  assert.equal(game.best(), 2);
  assert.equal(game.rank('precision'), 2);
  assert.equal(game.unlocked('precision-3'), false);
  goTo(game, 15);
  defeat(game, openingBoss(game, 15));
  assert.equal(game.rank('precision'), 3);
});

test('two Canyon Surveyor circuits reward one deployment and show completion without another rank', async () => {
  const store = new Map();
  const game = harness({ store });
  game.reset('narrows');
  game.run('combat.spawn = Infinity');
  const zones = Array.from(game.run('trialZones.survey'));
  const visit = ({ x, z }) => {
    Object.assign(game.player, { x, z });
    game.step();
  };
  const hudNotices = () => Array.from({ length: 8 / dt }, () => game.paintTrialNotice());

  for (const zone of zones.slice(0, -1)) visit(zone);
  assert.deepEqual(game.pausedTrialMap(), [true, true, true, true, true, true, false]);
  visit(zones.at(-1));
  assert.deepEqual(game.pausedTrialMap(), Array(7).fill(false), 'The pause map resets for the next circuit');
  assert.equal(game.rank('survey'), 1);
  assert.equal(game.unlocked('survey-1'), true);
  assert.ok(hudNotices().some(message => /Canyon Surveyor.*Bronze.*unlocked/i.test(message)),
    'The first circuit still announces the normal Bronze milestone');
  assert.equal(game.paintTrialNotice(), '', 'The first circuit’s notices have cleared');

  for (const zone of zones) visit(zone);
  assert.equal(game.rank('survey'), 1, 'Two circuits are still below Silver');
  const completedSurvey = /(?=.*\b(?:survey|surveyor|circuit)\b)(?=.*\bcomplet(?:e|ed|ion)\b)/i;
  assert.ok(hudNotices().some(message => completedSurvey.test(message)),
    'The HUD shows the second circuit’s completion even without a new rank');
  assert.equal(game.run("trialRun.earned.get('survey')"), 2);
  const { rows } = game.debrief();
  assert.equal(rows.length, 1);
  assert.match(rows[0][0], /Canyon Surveyor.*Bronze unlocked/);
  assert.match(rows[0][1], /\+2 this deployment/);

  await game.flush();
  assert.equal(harness({ store }).progress('survey'), 2, 'Both circuits persist to career progress');
});

const scrapyardTrials = {
  cascade: ['Cascade Failure', 'destruction', 'Sympathetic Detonation', [2, 4, 6]],
  occupational: ['Occupational Hazard', 'finish', 'Hazard Stripes', [2, 4, 7]],
  warranty: ['Warranty Void', 'armor', 'Salvaged Plating', [1, 5, 15]],
  takeover: ['Hostile Takeover', 'dash', 'Afterburner', [1, 5, 15]],
  everything: ['Everything Must Go', 'equipment', 'Hydraulic Claws', [40, 70, 95]],
};
const bestSampleTrials = new Set(['endurance', 'cascade', 'occupational', 'everything']);
const siteGold = {
  range: { precision: null, stand: 15, minimal: 50, chain: 1000, endurance: 50 },
  flats: { drums: 100, circuit: 10, pads: 300, shield: 75, cold: 500 },
  narrows: { crash: 40, indirect: 300, choke: 750, evade: 30, survey: 10 },
  ice: { gap: 300, borrowed: 100, skipping: 40, drift: 300, weight: 8 },
  freight: { bulk: 40, fine: 30, insurance: 6, business: 75, terminal: 5 },
  scrapyard: Object.fromEntries(Object.entries(scrapyardTrials).map(([id, [, , , goals]]) => [id, goals[2]])),
};

const scrapyardId = (game, name) =>
  game.run('name => trialCatalog.find(trial => trial.site === "scrapyard" && trial.name === name)?.id')(name);

test('Scrapyard career saves keep preexisting fields and merge stale bests by max, counters by addition', async () => {
  const key = 'omarchy-game:excessive-measures:field-trials-v1';
  const previous = {
    progress: { precision: 4, endurance: 25, drums: 6, survey: 1, skipping: 1, terminal: 2 },
    bestStreak: 3,
    loadout: { finish: 'terminal-2', dash: 'skipping-1', equipment: 'survey-1' },
  };
  const store = new Map([[key, JSON.stringify(previous)]]);
  const better = harness({ store });
  const locks = controlledLocks();
  const weaker = harness({ store, locks: locks.client('weaker') });
  better.reset('scrapyard');
  weaker.reset('scrapyard');

  const records = [
    ['Cascade Failure', 5, 2, 5],
    ['Occupational Hazard', 6, 4, 6],
    ['Everything Must Go', 92, 70, 92],
    ['Warranty Void', 3, 2, 5],
    ['Hostile Takeover', 2, 3, 5],
  ];
  for (const [name, , low] of records) {
    const id = scrapyardId(better, name);
    assert.ok(id);
    assert.equal(weaker.progress(id), 0, 'A v1 save without Scrapyard data starts its trials clean');
    weaker.award(id, low);
  }
  const staleFlush = weaker.flush();
  for (const [name, high] of records) {
    const id = scrapyardId(better, name);
    better.award(id, high);
  }
  await better.flush();
  await new Promise(setImmediate);
  await locks.grantNext();
  await staleFlush;
  await weaker.flush();
  await weaker.flush();
  const reload = harness({ store });
  for (const [name, , , expected] of records) {
    assert.equal(reload.progress(scrapyardId(reload, name)), expected, name);
  }
  for (const [id, value] of Object.entries(previous.progress)) assert.equal(reload.progress(id), value, id);
  for (const [slot, id] of Object.entries(previous.loadout)) assert.equal(reload.equipped(slot), id, slot);
  assert.equal(reload.best(), previous.bestStreak);
});

test('mastery needs all five Golds at its own site, not Silvers or other site Golds', async () => {
  const store = new Map();
  const game = harness({ store });
  game.reset();
  game.award('drums', 100);
  game.award('gap', siteGold.ice.gap);
  game.award('terminal', siteGold.freight.terminal);
  assert.equal(game.progress('drums'), 0, 'A trial only awards credit at its own site');
  assert.equal(game.progress('gap'), 0, 'The Ice Shelf cannot earn credit on the Range');
  assert.equal(game.progress('terminal'), 0, 'Freight cannot earn credit on the Range');
  for (const wave of [5, 10, 15]) {
    game.run('wave => combatStartWave(wave - 1)')(wave);
    defeat(game, openingBoss(game, wave));
  }
  const items = game.items();
  assert.equal(new Set(items.map(item => item.id)).size, items.length, 'Reward IDs are unique');
  assert.equal(new Set(items.map(item => item.slot)).size, 5, 'The catalog spans all five Garage slots');
  for (const [site, trials] of Object.entries(siteGold)) {
    game.reset(site);
    const masteryId = `${site}-master`;
    const mastery = items.find(item => item.id === masteryId);
    assert.ok(mastery, `Missing ${site} mastery reward`);
    assert.equal(mastery.site, site);
    if (site === 'scrapyard') {
      assert.equal(game.run('trialCatalog.filter(trial => trial.site === "scrapyard").length'), 5);
      assert.equal(mastery.name, 'Junkyard King');
      assert.equal(mastery.slot, 'finish');
    }
    assert.equal(game.unlocked(masteryId), false);
    for (const [id, threshold] of Object.entries(trials)) {
      const ranks = [1, 2, 3].map(rank => {
        const item = items.find(entry => entry.id === `${id}-${rank}`);
        assert.ok(item, `Missing reward for ${id} rank ${rank}`);
        assert.equal(item.site, site);
        assert.equal(item.trialId, id);
        assert.equal(item.rank, rank);
        assert.ok(item.name.trim());
        return item;
      });
      assert.ok(ranks.every(item => item.slot === ranks[0].slot), `${id} ranks must share a slot`);
      if (site === 'scrapyard') {
        const [name, slot, reward, goals] = scrapyardTrials[id];
        assert.equal(scrapyardId(game, name), id);
        assert.deepEqual(Array.from(game.run('id => trialById.get(id).goals')(id)), goals);
        for (const item of ranks) {
          assert.equal(item.slot, slot);
          assert.equal(item.name.toLowerCase(), reward.toLowerCase());
          assert.equal(game.unlocked(item.id), false);
        }
      }
      if (threshold !== null) game.award(id, threshold - 1);
      assert.equal(game.rank(id), id === 'precision' ? 3 : 2);
    }
    assert.equal(game.unlocked(masteryId), false);
    assert.equal(game.equip(masteryId), false, `${site}: mastery cannot be equipped before all five Golds`);
    const pending = Object.keys(trials).filter(id => trials[id] !== null);
    for (const id of pending) {
      assert.equal(game.unlocked(masteryId), false);
      game.award(id, bestSampleTrials.has(id) ? trials[id] : 1);
      assert.equal(game.rank(id), 3);
    }
    assert.equal(game.unlocked(masteryId), true);
    assert.ok(game.debrief().status.includes(`${mastery.name} mastery finish unlocked. 5 / 5 Golds`));
  }
  for (const id of ['freight-master', 'scrapyard-master']) {
    assert.equal(game.equip(id), true);
    assert.equal(game.equipped('finish'), id);
    await game.flush();
    assert.equal(harness({ store }).equipped('finish'), id);
  }
  const reload = harness({ store });
  assert.equal(reload.unlocked('ice-master'), true);
  assert.equal(reload.unlocked('freight-master'), true);
  assert.equal(reload.unlocked('scrapyard-master'), true);
  for (const [id, credit] of Object.entries({ ...siteGold.ice, ...siteGold.freight, ...siteGold.scrapyard })) {
    assert.equal(reload.progress(id), credit, `${id}: Gold progress survives reload`);
  }
});

test('Garage retains earned ranks and per-slot selections across reload; stock clears only its slot', () => {
  const store = new Map();
  const game = harness({ store });
  const slotOf = id => game.items().find(item => item.id === id).slot;
  const finish = slotOf('drums-1');
  const armor = slotOf('crash-1');
  const stock = game.equipped(finish);
  assert.notEqual(finish, armor);
  game.reset('flats');
  game.award('drums', 100);
  game.reset('narrows');
  game.award('crash');
  game.equip('drums-3');
  game.equip('crash-1');
  assert.equal(game.equipped(finish), 'drums-3');
  assert.equal(game.equipped(armor), 'crash-1');

  game.equip('precision-3');
  game.equip('not-a-reward');
  assert.equal(game.equipped(finish), 'drums-3', 'Locked and unknown items cannot replace equipped gear');
  game.equip('drums-1');
  assert.equal(game.equipped(finish), 'drums-1', 'Gold does not lock out earlier ranks');
  game.flush();
  const reload = harness({ store });
  assert.equal(reload.rank('drums'), 3);
  assert.equal(reload.progress('crash'), 1);
  assert.equal(reload.equipped(finish), 'drums-1');
  assert.equal(reload.equipped(armor), 'crash-1');
  reload.equip(null, finish);
  reload.flush();

  const stockReload = harness({ store });
  assert.equal(stockReload.equipped(finish), stock);
  assert.equal(stockReload.equipped(armor), 'crash-1');
  assert.equal(stockReload.unlocked('drums-3'), true);
});

test('invalid or unavailable storage starts clean and leaves trial progression usable', () => {
  const store = new Map();
  const career = harness({ store });
  career.reset('flats');
  career.award('drums', 100);
  career.equip('drums-3');
  career.flush();
  assert.ok(store.size > 0, 'Capture real garage and trial storage keys');
  const slot = career.items().find(item => item.id === 'drums-3').slot;
  const stock = harness().equipped(slot);

  for (const payload of ['not JSON', '42']) {
    const corrupt = new Map(Array.from(store.keys(), key => [key, payload]));
    const game = harness({ store: corrupt });
    assert.equal(game.progress('drums'), 0, payload);
    assert.equal(game.rank('drums'), 0, payload);
    assert.equal(game.equipped(slot), stock, payload);
    assert.equal(game.unlocked('drums-3'), false, payload);
    game.reset('flats');
    game.award('drums', 5);
    game.flush();
    assert.equal(harness({ store: corrupt }).rank('drums'), 1);
  }

  const unavailable = harness({ storage: false });
  unavailable.reset('flats');
  unavailable.award('drums', 5);
  unavailable.equip('drums-1');
  unavailable.flush();
  assert.equal(unavailable.rank('drums'), 1);
  assert.equal(unavailable.equipped(slot), 'drums-1');
});

test('fixed-seed Freight trials do not inherit, overwrite, or persist into career storage', async () => {
  const store = new Map();
  const career = harness({ store });
  career.reset('freight');
  career.award('terminal', 2);
  career.equip('terminal-2');
  await career.flush();
  assert.ok(store.size > 0);
  const before = new Map(store);
  const slot = 'finish';
  const seeded = harness({ store, fixedSeed: true });
  assert.equal(seeded.progress('terminal'), 0);
  assert.equal(seeded.unlocked('terminal-2'), false);
  assert.equal(seeded.equipped(slot), harness().equipped(slot));

  seeded.reset('freight');
  for (const [id, credit] of Object.entries(siteGold.freight)) seeded.award(id, credit);
  assert.match(seeded.debrief().status, /Night Shift mastery finish unlocked.*5 \/ 5 Golds.*Sandbox only/);
  assert.equal(seeded.unlocked('freight-master'), true, 'Sandbox progress can earn mastery within that session');
  seeded.equip('freight-master');
  assert.equal(seeded.equipped(slot), 'freight-master');
  await seeded.flush();
  assert.deepEqual(seeded.writes, []);
  assert.deepEqual(store, before);
  assert.equal(harness({ store, fixedSeed: true }).unlocked('freight-master'), false);
  const reload = harness({ store });
  assert.equal(reload.progress('terminal'), 2);
  assert.equal(reload.equipped(slot), 'terminal-2');
  assert.equal(reload.progress('bulk'), 0);
  assert.equal(reload.unlocked('freight-master'), false);
});

test('stale garage tabs merge earned deltas and changed slots exactly once', () => {
  const store = new Map();
  const first = harness({ store });
  const second = harness({ store });
  first.reset();
  second.reset();
  assert.equal(first.progress('stand'), 0);
  assert.equal(second.progress('stand'), 0);
  first.award('stand', 2);
  second.award('stand', 3);
  second.award('minimal', 3);
  first.equip('stand-1');
  second.equip('minimal-1');
  first.flush();
  second.flush();
  first.flush();
  second.flush();

  const reload = harness({ store });
  assert.equal(reload.progress('stand'), 5);
  assert.equal(reload.rank('stand'), 2);
  assert.equal(reload.progress('minimal'), 3);
  for (const id of ['stand-1', 'minimal-1']) {
    const item = reload.items().find(entry => entry.id === id);
    assert.equal(reload.equipped(item.slot), id);
  }
  assert.equal(second.notices().filter(notice => /Stand Your Ground.*Silver/.test(notice)).length, 1,
    'The tab whose merge unlocks Silver announces it once, even though its own award was below Silver');
});

function controlledLocks() {
  const pending = [];
  let active = null;
  return {
    pending,
    client(tab) {
      return {
        request(name, options, callback) {
          const operation = typeof options === 'function' ? options : callback;
          const { mode = 'exclusive', ifAvailable = false } = options ?? {};
          return new Promise((resolve, reject) => pending.push({
            tab, name, mode, ifAvailable, operation, resolve, reject,
          }));
        },
      };
    },
    async grantNext() {
      assert.equal(active, null, 'An exclusive lock must release before the next grant');
      active = pending.shift();
      assert.ok(active, 'Expected a queued lock request');
      const { name, operation, resolve, reject } = active;
      try {
        resolve(await operation({ name, mode: 'exclusive' }));
      } catch (error) {
        reject(error);
      } finally {
        active = null;
      }
    },
  };
}

test('browser trial flush serializes overlapping tab awards under one lock and retries without doubles', async () => {
  const store = new Map();
  const locks = controlledLocks();
  let failWrite = false;
  const first = harness({ store, locks: locks.client('first') });
  const second = harness({
    store, locks: locks.client('second'),
    beforeWrite() {
      if (failWrite) throw new Error('Simulated storage write failure');
    },
  });
  first.reset();
  second.reset();
  assert.equal(first.progress('stand'), 0);
  assert.equal(second.progress('stand'), 0);
  first.award('stand', 2);
  second.award('stand', 3);
  const flushes = [first.flush(), second.flush()];
  const settle = () => new Promise(setImmediate);
  await settle();
  assert.deepEqual([...first.writes, ...second.writes], [], 'No tab may write before a lock grant');
  assert.equal(store.size, 0);
  assert.deepEqual([...new Set(locks.pending.map(request => request.tab))], ['first', 'second']);
  assert.equal(new Set(locks.pending.map(request => request.name)).size, 1, 'Both tabs must queue on the same lock');
  assert.ok(locks.pending.every(request => request.mode === 'exclusive' && !request.ifAvailable),
    'Contending saves must wait for an exclusive lock');

  const drain = async () => {
    for (let grants = 0; grants < 8 && locks.pending.length; grants++) {
      await locks.grantNext();
      await settle();
    }
    assert.equal(locks.pending.length, 0, 'Pending flushes must settle without requeuing indefinitely');
  };
  await locks.grantNext();
  await settle();
  assert.equal(harness({ store }).progress('stand'), 2);
  assert.deepEqual(second.writes, [], 'The second tab still has not been granted the lock');
  await drain();
  await Promise.all(flushes);
  assert.equal(harness({ store }).progress('stand'), 5, 'The second tab reads the first tab’s committed award');

  failWrite = true;
  second.award('stand');
  const failed = second.flush();
  await settle();
  assert.equal(locks.pending[0]?.tab, 'second');
  await drain();
  await failed;
  assert.equal(harness({ store }).progress('stand'), 5, 'A failed write cannot change stored progress');

  failWrite = false;
  const retries = [second.flush(), second.flush(), first.flush()];
  await settle();
  await drain();
  await Promise.all(retries);
  assert.equal(harness({ store }).progress('stand'), 6, 'Retry saves the pending award exactly once');
});

test('a delayed Silver merge belongs to the earning deployment and is not reported in its replacement debrief', async () => {
  const store = new Map();
  const career = harness({ store });
  career.reset();
  career.award('stand', 3);
  career.flush();

  const locks = controlledLocks();
  const first = harness({ store, locks: locks.client('first') });
  const second = harness({ store, locks: locks.client('second') });
  first.reset();
  second.reset();
  assert.equal(first.progress('stand'), 3);
  assert.equal(second.progress('stand'), 3);
  const earningRun = second.run('trialRun');
  first.award('stand');
  second.award('stand');
  const firstFlush = first.flush();
  const secondFlush = second.flush();
  await new Promise(setImmediate);
  assert.deepEqual(locks.pending.map(request => request.tab), ['first', 'second']);
  assert.equal(second.rank('stand'), 1);

  second.reset();
  assert.notEqual(second.run('trialRun'), earningRun);
  assert.deepEqual(second.notices(), []);
  await locks.grantNext();
  await firstFlush;
  assert.equal(harness({ store }).progress('stand'), 4);
  assert.deepEqual(second.writes, []);
  await locks.grantNext();
  await secondFlush;
  assert.equal(harness({ store }).progress('stand'), 5);
  assert.equal(second.rank('stand'), 2);

  const silver = notices => notices.filter(notice => /Stand Your Ground.*Silver/.test(notice));
  assert.deepEqual(silver(second.notices()), [], 'The fresh deployment did not earn the Silver milestone');
  assert.equal(silver(Array.from(earningRun.notices)).length, 1, 'The captured earning deployment gets the Silver once');

  const noCredit = second.debrief();
  second.award('stand');
  const ownFlush = second.flush();
  await new Promise(setImmediate);
  assert.equal(locks.pending[0]?.tab, 'second');
  await locks.grantNext();
  await ownFlush;
  assert.equal(harness({ store }).progress('stand'), 6);
  second.debrief(); // Repainting must not duplicate a row.
  const ownCredit = second.debrief();

  assert.deepEqual({
    noCredit: noCredit.rows,
    ownCredit: ownCredit.rows.map(([title, detail]) => ({
      title,
      deploymentCredit: detail.match(/\+\d+ this deployment/g) ?? [],
    })),
  }, {
    noCredit: [],
    ownCredit: [{ title: 'Stand Your Ground', deploymentCredit: ['+1 this deployment'] }],
  }, 'The debrief shows only this deployment’s own progress, without the earlier Silver or foreign credit');
  assert.match(noCredit.status, /No new trial progress/);
});

test('a retry award queued before either lock grant does not take Silver from the earning deployment', async () => {
  const store = new Map();
  const career = harness({ store });
  career.reset();
  career.award('stand', 3);
  career.flush();

  const locks = controlledLocks();
  const first = harness({ store, locks: locks.client('first') });
  const second = harness({ store, locks: locks.client('second') });
  first.reset();
  second.reset();
  assert.equal(first.progress('stand'), 3);
  assert.equal(second.progress('stand'), 3);
  const earningRun = second.run('trialRun');
  first.award('stand');
  second.award('stand');
  const firstFlush = first.flush();
  const secondFlush = second.flush();
  await new Promise(setImmediate);
  assert.deepEqual(locks.pending.map(request => request.tab), ['first', 'second']);

  second.reset();
  const retryRun = second.run('trialRun');
  assert.notEqual(retryRun, earningRun);
  second.award('stand');
  const retryFlush = second.flush();
  assert.deepEqual([...first.writes, ...second.writes], [], 'The retry award precedes both lock grants');
  assert.equal(harness({ store }).progress('stand'), 3);
  await locks.grantNext();
  await firstFlush;
  assert.equal(harness({ store }).progress('stand'), 4);
  await locks.grantNext();
  await Promise.all([secondFlush, retryFlush]);
  assert.equal(harness({ store }).progress('stand'), 6);
  assert.equal(second.rank('stand'), 2);

  const silver = run => Array.from(run.notices).filter(notice => /Stand Your Ground.*Silver/.test(notice)).length;
  assert.deepEqual({
    earning: { silverNotices: silver(earningRun), unlockedSilver: earningRun.unlocked.has('stand-2') },
    retry: { silverNotices: silver(retryRun), unlockedSilver: retryRun.unlocked.has('stand-2') },
    retryRows: second.debrief().rows.map(([title, detail]) => ({
      title,
      deploymentCredit: detail.match(/\+\d+ this deployment/g) ?? [],
    })),
  }, {
    earning: { silverNotices: 1, unlockedSilver: true },
    retry: { silverNotices: 0, unlockedSilver: false },
    retryRows: [{ title: 'Stand Your Ground', deploymentCredit: ['+1 this deployment'] }],
  }, 'Replay crosses Silver with the earlier deployment’s award; the retry adds only its own +1');
});

test('queued replay credits the final Gold and field mastery to the deployment that first crosses them', async () => {
  const store = new Map();
  const career = harness({ store });
  career.reset('flats');
  for (const [id, threshold] of Object.entries(siteGold.flats)) {
    career.award(id, id === 'drums' ? 98 : threshold);
  }
  career.flush();

  const locks = controlledLocks();
  const first = harness({ store, locks: locks.client('first') });
  const second = harness({ store, locks: locks.client('second') });
  first.reset('flats');
  second.reset('flats');
  assert.equal(first.progress('drums'), 98);
  assert.equal(second.progress('drums'), 98);
  assert.equal(second.rank('drums'), 2);
  assert.equal(second.unlocked('flats-master'), false);
  const earningRun = second.run('trialRun');
  first.award('drums');
  second.award('drums');
  const firstFlush = first.flush();
  const secondFlush = second.flush();
  await new Promise(setImmediate);
  assert.deepEqual(locks.pending.map(request => request.tab), ['first', 'second']);

  second.reset('flats');
  const retryRun = second.run('trialRun');
  second.award('drums');
  const retryFlush = second.flush();
  assert.deepEqual([...first.writes, ...second.writes], []);
  await locks.grantNext();
  await firstFlush;
  assert.equal(harness({ store }).progress('drums'), 99);
  await locks.grantNext();
  await Promise.all([secondFlush, retryFlush]);
  assert.equal(harness({ store }).progress('drums'), 101);
  assert.equal(second.unlocked('drums-3'), true);
  assert.equal(second.unlocked('flats-master'), true);

  const rewards = run => ({
    goldNotices: Array.from(run.notices).filter(notice => /Unsafe Working Conditions.*Gold/.test(notice)).length,
    masteryNotices: Array.from(run.notices).filter(notice => /Field Mastery.*High Voltage/.test(notice)).length,
    unlockedGold: run.unlocked.has('drums-3'),
    unlockedMastery: run.unlocked.has('flats-master'),
  });
  const debrief = second.debrief();
  assert.deepEqual({
    earning: rewards(earningRun),
    retry: rewards(retryRun),
    retryRows: debrief.rows.map(([title, detail]) => ({
      title,
      deploymentCredit: detail.match(/\+\d+ this deployment/g) ?? [],
    })),
    retryMastery: /High Voltage mastery finish unlocked/.test(debrief.status),
  }, {
    earning: { goldNotices: 1, masteryNotices: 1, unlockedGold: true, unlockedMastery: true },
    retry: { goldNotices: 0, masteryNotices: 0, unlockedGold: false, unlockedMastery: false },
    retryRows: [{ title: 'Unsafe Working Conditions', deploymentCredit: ['+1 this deployment'] }],
    retryMastery: false,
  });
});
