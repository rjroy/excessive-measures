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

// Keep persistence, deployment and debrief logic real. No renderer or combat
// loop is needed to test the research earned by a particular run.
const rules = [
  section('const saved =', '// Seeded randomness'),
  section('const LAB_KITS', '// Test Range 07:'),
  section('function inventionName', 'function recipeText'),
  section('const researchFileIds', 'function paintProtocolSummary'),
  section('function fileResearchResults', 'function resized()'),
  section('function finish(won)', '// THE FRAME, PART TWO:'),
].join('\n');
const prefix = 'omarchy-game:excessive-measures:';
const oldCascadeGoal = 25;
const oldDisciplineGoals = { gravity: 20, thermal: 12, electrical: 15 };

function profile(records = {}) {
  const stored = new Map(Object.entries(records).map(([key, value]) => [prefix + key, JSON.stringify(value)]));
  return {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  };
}

function harness(localStorage = profile()) {
  const elements = new Map();
  const context = vm.createContext({
    NAME: 'excessive-measures',
    FIXED_SEED: false,
    localStorage,
    $(id) {
      if (!elements.has(id)) elements.set(id, { querySelector: () => ({}) });
      return elements.get(id);
    },
    labSitePicker: { value: 'range' },
    rangeArt: { effects: [] },
    ensureAvailableKit() {},
    resetCombat() {},
    paintProtocolSummary() {},
    paintLabResearchSummaries() {},
    filePartsReceipt() {},
    recipeText() {},
    paintFieldModRecord() {},
    formatScore: String,
    fieldClock: String,
    fieldWave: () => 1,
    sim: { time: 10, chains: 0, site: { name: 'Test Range 07' } },
    endRound() {},
  });
  const run = code => vm.runInContext(code, context);
  run(rules);
  const value = code => JSON.parse(run(`JSON.stringify(${code})`));
  return {
    goals: value('({ cascade: CASCADE_KILL_GOAL, disciplines: DISCIPLINE_GOALS })'),
    deploy() {
      run('reset()');
      return value(`({
        kills: research,
        progress: disciplineProgress,
        cascade,
        activeProtocol,
        unlocked: researchFileIds.filter(id => protocolUnlocked(id, disciplineProgress)),
      })`);
    },
    conclude(kills, observations, extracted = false) {
      Object.assign(context, { state: 'playing', score: kills, observations });
      run(`finish(${extracted})`);
    },
  };
}

test('new research goals require five times as many kills and observations', () => {
  const { goals } = harness();
  assert.equal(goals.cascade, oldCascadeGoal * 5);
  assert.deepEqual(goals.disciplines, {
    gravity: oldDisciplineGoals.gravity * 5,
    thermal: oldDisciplineGoals.thermal * 5,
    electrical: oldDisciplineGoals.electrical * 5,
  });
});

test('legacy completed research keeps Cascade and all protocols unlocked, including equipped Fusion', () => {
  const save = profile({
    research: oldCascadeGoal,
    disciplines: { ...oldDisciplineGoals, extracted: true, equipped: 'fusion' },
  });
  const game = harness(save);
  const expected = {
    kills: game.goals.cascade,
    progress: { extracted: true, ...game.goals.disciplines },
    cascade: true,
    activeProtocol: 'fusion',
    unlocked: ['gravity', 'thermal', 'electrical', 'fusion'],
  };
  assert.deepEqual(game.deploy(), expected);
  save.setItem(`${prefix}disciplines`, JSON.stringify({ ...oldDisciplineGoals, extracted: true, equipped: 'gravity' }));
  assert.deepEqual(harness(save).deploy(), expected);
});

test('legacy partial progress carries over without multiplying counts or unlocking protocols', () => {
  const partial = { gravity: 19, thermal: 5, electrical: 14 };
  const save = profile({ research: 24, disciplines: { ...partial, extracted: true, equipped: 'none' } });
  const expected = {
    kills: 24,
    progress: { extracted: true, ...partial },
    cascade: false,
    activeProtocol: 'none',
    unlocked: [],
  };
  const game = harness(save);
  assert.deepEqual(game.deploy(), expected);

  game.conclude(1, { gravity: 1, thermal: 0, electrical: 1 });
  assert.deepEqual(harness(save).deploy(), {
    ...expected,
    kills: oldCascadeGoal,
    progress: { ...expected.progress, gravity: oldDisciplineGoals.gravity, electrical: oldDisciplineGoals.electrical },
  });
});

test('fresh recordings at old caps stay locked after reload, then unlock at the new caps', () => {
  const save = profile();
  const game = harness(save);
  assert.deepEqual(game.deploy(), {
    kills: 0,
    progress: { extracted: false, gravity: 0, thermal: 0, electrical: 0 },
    cascade: false,
    activeProtocol: 'none',
    unlocked: [],
  });
  game.conclude(oldCascadeGoal, oldDisciplineGoals, true);

  const reloaded = harness(save);
  assert.deepEqual(reloaded.deploy(), {
    kills: oldCascadeGoal,
    progress: { extracted: true, ...oldDisciplineGoals },
    cascade: false,
    activeProtocol: 'none',
    unlocked: [],
  });
  const { goals } = reloaded;
  reloaded.conclude(goals.cascade - oldCascadeGoal, {
    gravity: goals.disciplines.gravity - oldDisciplineGoals.gravity,
    thermal: goals.disciplines.thermal - oldDisciplineGoals.thermal,
    electrical: goals.disciplines.electrical - oldDisciplineGoals.electrical,
  });
  assert.deepEqual(harness(save).deploy(), {
    kills: goals.cascade,
    progress: { extracted: true, ...goals.disciplines },
    cascade: true,
    activeProtocol: 'none',
    unlocked: ['gravity', 'thermal', 'electrical', 'fusion'],
  });
});

test('a stale legacy tab cannot roll back or prematurely unlock new research', () => {
  const save = profile({ research: 3, disciplines: { gravity: 2, thermal: 1, electrical: 3 } });
  const game = harness(save);
  game.deploy();
  game.conclude(8, { gravity: 5, thermal: 4, electrical: 6 }, true);
  const expected = {
    kills: 11,
    progress: { extracted: true, gravity: 7, thermal: 5, electrical: 9 },
    cascade: false,
    activeProtocol: 'none',
    unlocked: [],
  };

  save.setItem(`${prefix}research`, JSON.stringify(4));
  save.setItem(`${prefix}disciplines`, JSON.stringify({ gravity: 3, thermal: 2, electrical: 4 }));
  assert.deepEqual(harness(save).deploy(), expected);

  save.setItem(`${prefix}research`, JSON.stringify(oldCascadeGoal));
  save.setItem(`${prefix}disciplines`, JSON.stringify({ ...oldDisciplineGoals, extracted: true, equipped: 'fusion' }));
  assert.deepEqual(game.deploy(), expected);
  assert.deepEqual(harness(save).deploy(), expected);
});

test('empty v2 research does not fall back to completed legacy data', () => {
  const save = profile({
    research: oldCascadeGoal,
    disciplines: { ...oldDisciplineGoals, extracted: true, equipped: 'fusion' },
    'research-v2': { version: 2, kills: 0 },
    'disciplines-v2': { version: 2, gravity: 0, thermal: 0, electrical: 0, extracted: false, equipped: 'none' },
  });
  const expected = {
    kills: 0,
    progress: { extracted: false, gravity: 0, thermal: 0, electrical: 0 },
    cascade: false,
    activeProtocol: 'none',
    unlocked: [],
  };
  assert.deepEqual(harness(save).deploy(), expected);
  save.setItem(`${prefix}research-v2`, 'null');
  save.setItem(`${prefix}disciplines-v2`, 'null');
  assert.deepEqual(harness(save).deploy(), expected);
});
