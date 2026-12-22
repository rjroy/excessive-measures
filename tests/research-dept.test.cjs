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

// Run actual combat, deploy, equip and debrief logic. Replace only browser
// services, audio, and rendering, and keep unrelated weapons and spawning on cooldown.
const rules = new vm.Script([
  section('const saved =', '// Seeded randomness'),
  section('const LAB_KITS', '// Test Range 07:'),
  section('const combatWaves', 'const fieldMaxHP'),
  section('function inventionName', 'function recipeText'),
  section('const researchFileIds', 'function bindResearchDept'),
  section('function fileResearchResults', 'function resized()'),
  section('function fieldText(', 'function paintFieldOffer('),
  section('function isDebrief()', 'function screenInput('),
  section('function fieldWave()', 'function paintFieldModRecord'),
  section('let previousDrawState', 'let latestPartsReceipt'),
  section('function finish(won)', '// THE FRAME, PART TWO:'),
].join('\n'));

const prefix = 'omarchy-game:excessive-measures:';
const ids = ['gravity', 'thermal', 'electrical', 'cryo', 'chemical', 'kinetic', 'demolition', 'mobility'];
const tierTwoIds = ids.map(id => `${id}2`);
const cross = {
  fusion: ['gravity', 'electrical'],
  fracture: ['gravity', 'cryo'],
  plasma: ['thermal', 'electrical'],
  fallout: ['chemical', 'demolition'],
};
const allFiles = [...ids, ...tierTwoIds, ...Object.keys(cross)].sort();
const counts = fn => Object.fromEntries(ids.map(id => [id, fn(id)]));

function harness({ store = new Map(), recipe, fixedSeed = false, display = false } = {}) {
  let action = false;
  let held;
  if (recipe) {
    store.set(`${prefix}custom-kits`, JSON.stringify([{
      name: 'Research fixture', weapon: 1, payload: 'pool', reaction: 'blast', targeting: 'proximity',
      ...recipe,
    }]));
    store.set(`${prefix}kit`, '2');
    store.set(`${prefix}procurement`, JSON.stringify({
      credits: 0, owned: ['cryo-fan', 'acid', 'charge', 'bank-shot', 'mortar', 'orbital', 'drones'],
    }));
  }
  const elements = new Map();
  const element = () => ({
    dataset: {}, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  const context = vm.createContext({
    NAME: 'excessive-measures',
    FIXED_SEED: fixedSeed,
    localStorage: {
      getItem: key => store.get(key) ?? null,
      setItem: (key, raw) => store.set(key, raw),
    },
    $(id) {
      if (!elements.has(id)) elements.set(id, { ...element(), querySelector: () => ({}), focus() {} });
      return elements.get(id);
    },
    document: { createElement: element },
    labModalRequest: null,
    garage: { open: false },
    readout() {},
    paintHud() {},
    paintTrialNotice() {},
    paintPausedTrials() {},
    updateFreightAudio() {},
    updateScrapyardAudio() {},
    updateFoundryAudio() {},
    drawFieldOffer() {},
    drawWorld() {},
    labSitePicker: { value: 'range' },
    rangeArt: { effects: [] },
    ensureAvailableKit() {},
    filePartsReceipt() {},
    recipeText() {},
    paintFieldModRecord() {},
    paintDebriefTrials() {},
    formatScore: String,
    fieldClock: String,
    state: 'playing',
    score: 0,
    shake: 0,
    isHeld: key => key === held,
    wasPressed: key => key === 'action' && action,
    random() { assert.fail('Unexpected spawn in the research fixture'); },
    fx() {},
    sound() {},
    noise() {},
    endRound() {},
  });
  rules.runInContext(context);
  const run = code => vm.runInContext(code, context);
  const value = code => JSON.parse(run(`JSON.stringify(${code})`));
  run('paintResearchDept = () => {};');
  if (!display) run('paintProtocolSummary = paintLabResearchSummaries = () => {};');
  const goals = value('DISCIPLINE_GOALS');
  const mastery = value('MASTERY_GOALS');
  if (recipe) assert.deepEqual(value('buildAt(selectedBuild)'), {
    name: 'Research fixture', weapon: 1, payload: 'pool', reaction: 'blast', targeting: 'proximity', ...recipe,
  }, 'Fixture build must actually be fitted');
  const tick = run('(frames, dt = 1 / 60) => { while (frames-- > 0) stepCombat(dt); }');
  return {
    run, value, goals, mastery, tick,
    metric(surface, family) {
      const row = elements.get(`${surface}-disciplines`).children.find(item => item.dataset.researchFamily === family);
      return row?.children.map(child => child.textContent);
    },
    equip: run('id => equipResearchProtocol(id)'),
    enemy(x, z, options = {}) {
      const enemy = { x, z, hp: 30, phase: 'rest', charger: false, angle: 0, warning: false,
        burn: 0, chill: 0, timer: 0, chargeCD: 0, stride: 1, sx: 0, sz: 0, vx: 0, vz: 0, ...options };
      run('e => sim.enemies.push(e)')(enemy);
      return enemy;
    },
    kill(enemy) {
      assert.ok(run('e => combatDamage(e, e.hp)')(enemy), 'Fixture hit must be lethal');
      run('combatDeaths()');
    },
    mark: run('(e, cold) => combatMark(e, cold, 1)'),
    pulse(channel) {
      assert.ok(channel === 'fire' || channel === 'special');
      run(`combat.${channel} = 0;`);
      tick(1);
      run(`combat.${channel} = Infinity;`);
    },
    startDash() {
      held = 'right';
      action = true;
      try { tick(1); } finally { held = undefined; action = false; }
      assert.ok(run('combat.dash > 0'), 'Expected a dash to start');
    },
    walkRight(frames, dt) {
      held = 'right';
      try { tick(frames, dt); } finally { held = undefined; }
    },
    until(predicate, message) {
      for (let i = 0; i < 360 && !predicate(); i++) tick(1);
      assert.ok(predicate(), message);
    },
    land() {
      this.until(() => run('combat.dash === 0'), 'Expected the dash to finish');
    },
    deploy() {
      run('reset(); state = "playing"; combat.spawn = combat.fire = combat.special = Infinity;');
      return value('({ activeProtocol, cascade })');
    },
    finish: run('won => finish(won)'),
    conclude(sample, won = false, kills = 0) {
      run(`(sample, kills) => {
        Object.assign(observations, sample);
        sim.chains = sample.demolition ?? 0;
        score = kills;
      }`)(sample, kills);
      this.finish(won);
      return value('[...newlyUnlocked].sort()');
    },
    unlocked: () => value('researchFileIds.filter(id => protocolUnlocked(id, disciplineProgress)).sort()'),
    observations: () => value('observations'),
    progress: () => value('disciplineProgress'),
  };
}

test('the Research Dept retains twenty discipline and crossover files with higher cumulative mastery goals', () => {
  const game = harness();
  const files = game.value('[...researchFileIds].sort()');
  assert.equal(files.length, 39, 'Add nineteen boss files without replacing existing protocols');
  assert.ok(allFiles.every(id => files.includes(id)), 'Preserve every prior research file');
  assert.deepEqual(Object.keys(game.goals).sort(), [...ids].sort());
  assert.deepEqual(Object.keys(game.mastery).sort(), [...ids].sort());
  for (const id of ids) {
    assert.ok(Number.isSafeInteger(game.goals[id]) && game.goals[id] > 0, id);
    assert.ok(Number.isSafeInteger(game.mastery[id]) && game.mastery[id] > game.goals[id], id);
  }
});

test('kills sample active wells, burning chargers and lethal lightning rather than ordinary or nonlethal hits', () => {
  const game = harness({ recipe: { weapon: 0, payload: 'charge' } });
  game.deploy();
  game.run('combatZone("gravity", 5, 0, 2, 1); combatZone("gravity", -6, 0, 2, 0);');
  game.kill(game.enemy(5, 0));
  game.kill(game.enemy(-6, 0));
  game.kill(game.enemy(0, 4, { burn: 1 }));
  game.kill(game.enemy(0, -4, { burn: 1, charger: true }));
  game.kill(game.enemy(-4, -4, { charger: true }));
  const target = game.enemy(4, -3);
  game.pulse('fire');
  assert.ok(target.hp > 0 && target.hp < 30, 'Expected nonlethal lightning');
  assert.equal(game.observations().electrical, 0);
  target.hp = 0.1;
  game.pulse('fire');
  assert.ok(target.dead, 'Expected lethal lightning');
  game.finish(false);
  assert.deepEqual(game.progress(), { extracted: false, ...counts(() => 0), gravity: 1, thermal: 1, electrical: 1 });
});

test('cryo records a kill during an active chill, including a chill applied by the payload', () => {
  const game = harness({ recipe: { weapon: 0, payload: 'cryo' } });
  game.deploy();
  const cooled = game.enemy(3, 0, { charger: true });
  game.pulse('fire');
  assert.ok(cooled.chill > 0 && cooled.hp > 0);
  assert.equal(game.observations().cryo, 0, 'Applying chill alone does not count');
  game.kill(cooled);
  game.kill(game.enemy(-3, 0, { chill: 0, burn: 1, charger: true }));
  game.finish(false);
  assert.deepEqual(game.progress(), { extracted: false, ...counts(() => 0), cryo: 1 });
});

test('chemistry records a kill during live corrosion, not before application or after expiry', () => {
  const game = harness({ recipe: { weapon: 0, payload: 'acid' } });
  game.deploy();
  game.kill(game.enemy(-4, 0));
  const afflicted = game.enemy(4, 0);
  game.pulse('fire');
  assert.ok(afflicted.hp > 0 && afflicted.hp < 30);
  assert.equal(game.observations().chemical, 0, 'Applying acid alone does not count');
  game.kill(afflicted);
  const expired = game.enemy(4, 0);
  game.pulse('fire');
  assert.ok(expired.acidUntil > game.run('sim.time'), 'Expected the second target to be corroded before expiry');
  game.until(() => game.run('sim.time') > expired.acidUntil, 'Expected acid to wear off');
  game.kill(expired);
  game.finish(false);
  assert.deepEqual(game.progress(), { extracted: false, ...counts(() => 0), chemical: 1 });
});

test('ballistics counts kills with Rail, Bank Shot or Drones fitted, but not other deliveries', () => {
  for (const weapon of [0, 1, 2, 3, 4, 5]) {
    const game = harness({ recipe: { weapon } });
    game.deploy();
    // A kill need not come from the delivery itself. Fitting it is the condition.
    game.kill(game.enemy(4, 0));
    game.finish(false);
    assert.equal(game.progress().kinetic, [1, 2, 5].includes(weapon) ? 1 : 0, `delivery ${weapon}`);
  }
});

test('demolition counts defeat reactions but not the initial defeat or nonlethal splash', () => {
  const game = harness({ recipe: { weapon: 0 } });
  game.deploy();
  const marked = game.enemy(4, 0);
  const chained = game.enemy(4, 1, { hp: 0.5 });
  const survivor = game.enemy(4, -1);
  game.mark(marked, false);
  game.kill(marked);
  assert.ok(chained.dead);
  assert.ok(survivor.hp > 0 && survivor.hp < 30);
  assert.equal(game.run('sim.chains'), 1);
  game.finish(false);
  assert.deepEqual(game.progress(), { extracted: false, ...counts(() => 0), demolition: 1 });
});

test('mobility credits a completed dash once and discards a dash interrupted by debrief', () => {
  const game = harness();
  game.deploy();
  game.startDash();
  assert.equal(game.observations().mobility, 0);
  game.finish(false);
  assert.equal(game.progress().mobility, 0);
  game.deploy();
  game.startDash();
  game.land();
  game.tick(30);
  assert.equal(game.observations().mobility, 1);
  game.finish(false);
  game.deploy();
  assert.equal(game.progress().mobility, 1);
  assert.equal(game.observations().mobility, 0, 'Run samples must reset without clearing career totals');
});

test('first tier and mastery unlock automatically at exact cumulative boundaries across failed tests', () => {
  const store = new Map();
  let game = harness({ store });
  game.deploy();
  assert.deepEqual(game.conclude(counts(id => game.goals[id] - 1)), []);
  assert.deepEqual(game.unlocked(), []);

  game = harness({ store });
  game.deploy();
  assert.deepEqual(game.progress(), { extracted: false, ...counts(id => game.goals[id] - 1) });
  assert.deepEqual(game.conclude(counts(() => 1)), [...ids].sort());
  assert.deepEqual(game.unlocked(), [...ids].sort());
  assert.deepEqual(game.deploy(), { activeProtocol: 'none', cascade: false }, 'Unlocking never equips a protocol');
  assert.deepEqual(game.conclude(counts(id => game.mastery[id] - game.goals[id] - 1)), []);
  assert.deepEqual(game.unlocked(), [...ids].sort(), 'Tier one stays unlocked through mastery progress');
  game.deploy();
  assert.deepEqual(game.conclude(counts(() => 1)), [...tierTwoIds].sort());
  assert.deepEqual(game.unlocked(), [...ids, ...tierTwoIds].sort());
});

test('pause shows pending Thermal I completion; debrief advances the summary to Thermal II', () => {
  const store = new Map();
  const game = harness({ store, display: true });
  const goal = game.goals.thermal;
  game.deploy();
  game.conclude({ thermal: goal - 1 });
  game.deploy();
  const before = game.progress();
  const saved = [...store];
  game.kill(game.enemy(4, 0, { charger: true, burn: 1 }));

  game.run('state = "paused"; draw(0);');
  assert.deepEqual(game.metric('paused', 'thermal'), ['Thermal', `${goal}/${goal}`, '+1 pending']);
  assert.deepEqual(game.progress(), before);
  assert.deepEqual([...store], saved);
  assert.deepEqual(game.unlocked(), []);

  game.run('state = "playing"');
  game.finish(false);
  assert.equal(game.progress().thermal, goal);
  assert.deepEqual(game.unlocked(), ['thermal']);
  assert.deepEqual(game.metric('over', 'thermal'), ['Thermal II', `${goal}/${game.mastery.thermal}`, '+1 this test']);
});

for (const [id, [first, second]] of Object.entries(cross)) {
  test(`${id} requires both first tiers and one extraction in any order`, () => {
    for (const extractFirst of [false, true]) {
      const game = harness();
      const results = (observations, won) => {
        game.deploy();
        return game.conclude(observations, won);
      };
      const [early, late] = extractFirst ? [second, first] : [first, second];
      assert.deepEqual(results({ [early]: game.goals[early] }, extractFirst), [early]);
      assert.ok(!game.unlocked().includes(id));
      assert.deepEqual(results({ [late]: game.goals[late] }), (extractFirst ? [late, id] : [late]).sort());
      assert.equal(game.unlocked().includes(id), extractFirst);
      if (!extractFirst) assert.deepEqual(results({}, true), [id]);
      assert.ok(game.unlocked().includes(id));
      assert.deepEqual(results({}, true), [], 'Repeat extraction must not rediscover the same file');
    }
  });
}

test('one debrief can unlock all twenty files and observations cap at their mastery totals', () => {
  const store = new Map();
  const game = harness({ store });
  game.deploy();
  const surplus = counts(id => game.mastery[id] + 500);
  assert.deepEqual(game.conclude(surplus, true), allFiles);
  const expected = { extracted: true, ...game.mastery };
  assert.deepEqual(game.progress(), expected);
  const reloaded = harness({ store });
  assert.deepEqual(reloaded.deploy(), { activeProtocol: 'none', cascade: false });
  assert.deepEqual(reloaded.progress(), expected);
  assert.deepEqual(reloaded.unlocked(), allFiles);
  assert.deepEqual(reloaded.conclude(surplus), []);
  assert.deepEqual(reloaded.progress(), expected);
});

test('equip rejects locked files, keeps one choice for each deployment, and persists switch and clear', () => {
  const store = new Map();
  const game = harness({ store });
  game.deploy();
  game.equip('cryo2');
  assert.equal(game.deploy().activeProtocol, 'none');
  game.conclude({ cryo: game.goals.cryo, mobility: game.mastery.mobility });
  game.equip('cryo');
  assert.equal(game.deploy().activeProtocol, 'cryo');
  game.equip('cryo2');
  assert.equal(game.deploy().activeProtocol, 'cryo', 'A rejected choice does not unequip the current protocol');
  game.equip('mobility2');
  assert.equal(game.value('activeProtocol'), 'cryo', 'A deployed test retains its starting protocol');
  const reloaded = harness({ store });
  assert.equal(reloaded.deploy().activeProtocol, 'mobility2');
  reloaded.equip('none');
  assert.equal(harness({ store }).deploy().activeProtocol, 'none');
  assert.deepEqual(reloaded.unlocked(), ['cryo', 'mobility', 'mobility2']);
});

test('a seeded test neither imports nor writes career unlocks or equipment', () => {
  const store = new Map();
  const career = harness({ store });
  career.deploy();
  career.conclude({ cryo: career.goals.cryo }, false, 125);
  career.equip('cryo');
  assert.deepEqual(career.deploy(), { activeProtocol: 'cryo', cascade: true });
  const before = [...store];

  const seeded = harness({ store, fixedSeed: true });
  assert.deepEqual(seeded.deploy(), { activeProtocol: 'none', cascade: false });
  assert.deepEqual(seeded.progress(), { extracted: false, ...counts(() => 0) });
  assert.deepEqual(seeded.unlocked(), []);
  assert.deepEqual(seeded.conclude(seeded.mastery, true, 500), []);
  seeded.equip('mobility2');
  assert.deepEqual(seeded.deploy(), { activeProtocol: 'none', cascade: false });
  assert.deepEqual(seeded.progress(), { extracted: false, ...counts(() => 0) });
  assert.deepEqual([...store], before);

  const emptyStore = new Map();
  const fresh = harness({ fixedSeed: true, store: emptyStore });
  fresh.deploy();
  fresh.conclude({ mobility: fresh.goals.mobility }, true, 500);
  assert.deepEqual(fresh.unlocked(), []);
  assert.equal(emptyStore.size, 0, 'A seeded test must not create career records');
});

function deployWith(protocol, sample, extracted = false) {
  const game = harness({ recipe: { weapon: 0 } });
  game.deploy();
  if (protocol !== 'none') {
    game.conclude(sample(game), extracted);
    game.equip(protocol);
    assert.equal(game.deploy().activeProtocol, protocol);
  }
  return game;
}

test('Fallout detonates after its carrier dies and corrodes targets at the death site', () => {
  const game = deployWith('fallout', ({ goals }) => ({ chemical: goals.chemical, demolition: goals.demolition }), true);
  const carrier = game.enemy(4, 0);
  game.tick(1); // Let Fallout attach before moving the carrier and killing it.
  carrier.x = 8;
  game.kill(carrier);
  const nearby = game.enemy(8, 1);
  const atApplication = game.enemy(4, 0);
  game.tick(20);
  assert.equal(nearby.hp, 30, 'The blast must not detonate on death');
  game.tick(70); // Past the fuse, but before a second Fallout can be armed.
  assert.ok(nearby.hp < 30, 'The original blast must survive its carrier');
  assert.ok(nearby.acidUntil > game.run('sim.time'), 'The blast must apply active corrosion');
  assert.equal(atApplication.hp, 30, 'The blast must land at the death site, not the application site');
});

test('Second Notice lands two separate blasts after a defeat streak', () => {
  const game = deployWith('demolition2', ({ mastery }) => ({ demolition: mastery.demolition }));
  game.kill(game.enemy(4, 0));
  game.kill(game.enemy(5, 0));
  game.kill(game.enemy(6, 1, { angle: 0 }));
  // Each probe is in reach of only one of the two blasts.
  const first = game.enemy(6, 2);
  const second = game.enemy(6, -3);
  game.tick(12);
  assert.deepEqual([first.hp, second.hp], [30, 30], 'Neither blast should fire immediately');
  game.until(() => first.hp < 30, 'Expected the first blast');
  game.tick(1);
  assert.equal(second.hp, 30, 'The second blast must not land with the first');
  game.until(() => second.hp < 30, 'Expected the staggered second blast');
});

test('Cryogenics chills on landing and actually slows and thaws a target without Cryo Fan', () => {
  const game = deployWith('cryo', ({ goals }) => ({ cryo: goals.cryo }));
  const target = game.enemy(5.75, 1);
  assert.equal(game.run('payloadMode()'), 'pool');
  game.startDash();
  assert.equal(target.chill, 0, 'No chill should apply when the dash starts');
  game.land();
  const initialChill = target.chill;
  assert.ok(initialChill > 0 && target.hp > 0, 'A surviving target near the landing must be chilled');

  function movement() {
    target.x = game.run('sim.p.x + 4');
    target.z = game.run('sim.p.z');
    target.phase = 'pursue';
    const before = target.x;
    game.tick(1);
    target.phase = 'rest';
    return before - target.x;
  }
  const chilled = movement();
  assert.ok(target.chill < initialChill, 'Chill must decay on a fire-pool rig');
  game.until(() => target.chill === 0, 'The target must thaw without changing payloads');
  const thawed = movement();
  assert.ok(chilled >= 0 && thawed > chilled, 'Chill must reduce movement speed');
  assert.equal(game.run('payloadMode()'), 'pool');
});

test('Foot Traffic damages and snares a charger that crosses the trail between checks', () => {
  function crossing(protocol) {
    const game = deployWith(protocol, ({ goals }) => ({ mobility: goals.mobility }));
    const dt = 1 / 120;
    game.walkRight(65, dt);
    // This start offset takes the charger across the active wire between
    // discrete overlap checks, at the game's real simulation step.
    const x = game.run('sim.p.x') - 1.875833333333;
    const charger = game.enemy(x, 1.1, {
      charger: true, phase: 'charge', angle: Math.PI / 2, timer: 0.49,
    });
    let snared = false;
    for (let i = 0; i < 36; i++) {
      game.walkRight(1, dt);
      if (charger.snaredUntil > game.run('sim.time')) snared = true;
    }
    return { damage: 30 - charger.hp, snared, distance: charger.x - x };
  }

  const control = crossing('none');
  assert.ok(control.distance > 3, 'The control charger must keep traveling through the crossing');
  assert.equal(control.damage, 0, 'The fixture must not damage the charger without Foot Traffic');
  assert.equal(control.snared, false, 'The fixture must not snare the charger without Foot Traffic');
  const footTraffic = crossing('mobility');
  assert.ok(footTraffic.damage > 0, 'Crossing the trail must deal damage');
  assert.equal(footTraffic.snared, true, 'Crossing the trail must apply a snare');
});

test('Mobility mastery shocks enemies at dash start, before landing', () => {
  const baseline = deployWith('none');
  const game = deployWith('mobility2', ({ mastery }) => ({ mobility: mastery.mobility }));
  for (const [control, trial] of [[true, baseline], [false, game]]) {
    const behind = trial.enemy(-1, 0);
    trial.startDash();
    if (control) assert.equal(behind.hp, 30);
    else assert.ok(behind.hp < 30, 'Expected immediate damage near the departure point');
  }
});

test('Fracture creates a chilling well at landing which affects enemies arriving afterward', () => {
  const game = deployWith('fracture', ({ goals }) => ({ gravity: goals.gravity, cryo: goals.cryo }), true);
  game.startDash();
  game.land();
  const end = game.value('({ x: sim.p.x, z: sim.p.z })');
  const arrival = game.enemy(end.x, end.z + 1);
  game.until(() => arrival.chill > 0, 'Expected the well to chill a late arrival');
  assert.ok(Math.hypot(arrival.x - end.x, arrival.z - end.z) < 1, 'Expected the well to pull a resting foe inward');
});
