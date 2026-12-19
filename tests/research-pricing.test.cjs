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
const v2CascadeGoal = 125;
const v2DisciplineGoals = { gravity: 100, thermal: 60, electrical: 75 };
const originalIds = Object.keys(oldDisciplineGoals);
const originalTierOneAndCrossovers = [...originalIds, 'fusion', 'plasma'].sort();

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
    paintDebriefTrials() {},
    formatScore: String,
    fieldClock: String,
    fieldWave: () => 1,
    combat: { bossFiles: new Set() },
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
        unlocked: researchFileIds.filter(id => protocolUnlocked(id, disciplineProgress)).sort(),
      })`);
    },
    conclude(kills, observations, extracted = false) {
      Object.assign(context, { state: 'playing', score: kills, observations });
      run(`finish(${extracted})`);
    },
  };
}

function progress(game, observations = {}, extracted = false) {
  return {
    extracted,
    ...Object.fromEntries(Object.keys(game.goals.disciplines).map(id => [id, observations[id] ?? 0])),
  };
}

function empty(game) {
  return { kills: 0, progress: progress(game), cascade: false, activeProtocol: 'none', unlocked: [] };
}

function assertV3(save) {
  for (const key of ['research', 'disciplines']) {
    assert.equal(JSON.parse(save.getItem(`${prefix}${key}-v3`))?.version, 3, `${key} must migrate to v3`);
  }
}

test('Cascade retains the v2 kill requirement', () => {
  const { goals } = harness();
  assert.equal(goals.cascade, v2CascadeGoal);
});

for (const [label, records] of Object.entries({
  legacy: {
    research: oldCascadeGoal,
    disciplines: { ...oldDisciplineGoals, extracted: true, equipped: 'fusion' },
  },
  v2: {
    'research-v2': { version: 2, kills: v2CascadeGoal },
    'disciplines-v2': { version: 2, ...v2DisciplineGoals, extracted: true, equipped: 'fusion' },
  },
})) {
  test(`${label} completions keep Cascade, the original first tiers and equipped Fusion, but not mastery`, () => {
    const save = profile(records);
    const game = harness(save);
    const tierOne = Object.fromEntries(originalIds.map(id => [id, game.goals.disciplines[id]]));
    const expected = {
      kills: game.goals.cascade,
      progress: progress(game, tierOne, true),
      cascade: true,
      activeProtocol: 'fusion',
      unlocked: originalTierOneAndCrossovers,
    };
    assert.deepEqual(game.deploy(), expected);
    assertV3(save);
    assert.deepEqual(harness(save).deploy(), expected);
  });
}

test('legacy partial progress carries over without multiplying counts or unlocking protocols', () => {
  const partial = { gravity: 19, thermal: 5, electrical: 14 };
  const save = profile({ research: 24, disciplines: { ...partial, extracted: true, equipped: 'none' } });
  const game = harness(save);
  const expected = {
    kills: 24,
    progress: progress(game, partial, true),
    cascade: false,
    activeProtocol: 'none',
    unlocked: [],
  };
  assert.deepEqual(game.deploy(), expected);

  game.conclude(1, { gravity: 1, thermal: 0, electrical: 1 });
  assert.deepEqual(harness(save).deploy(), {
    ...expected,
    kills: oldCascadeGoal,
    progress: { ...expected.progress, gravity: oldDisciplineGoals.gravity, electrical: oldDisciplineGoals.electrical },
  });
});

test('v2 partial progress takes precedence over legacy completions and preserves raw totals', () => {
  // These counts would all qualify as legacy completions, but not as v2 completions.
  const partial = { gravity: 30, thermal: 22, electrical: 23 };
  const save = profile({
    research: oldCascadeGoal,
    disciplines: { ...oldDisciplineGoals, extracted: true, equipped: 'fusion' },
    'research-v2': { version: 2, kills: 24 },
    'disciplines-v2': { version: 2, ...partial, equipped: 'fusion' },
  });
  const game = harness(save);
  const expected = { ...empty(game), kills: 24, progress: progress(game, partial) };
  assert.deepEqual(game.deploy(), expected, 'Invalid equipped Fusion must not pass through migration');
  assertV3(save);
  assert.deepEqual(harness(save).deploy(), expected);
});

test('fresh recordings below current first tiers stay locked after reload, then unlock at the goals', () => {
  const save = profile();
  const game = harness(save);
  assert.deepEqual(game.deploy(), empty(game));
  const { goals } = game;
  const below = Object.fromEntries(originalIds.map(id => [id, Math.min(oldDisciplineGoals[id], goals.disciplines[id] - 1)]));
  game.conclude(oldCascadeGoal, below, true);

  const reloaded = harness(save);
  assert.deepEqual(reloaded.deploy(), {
    ...empty(game), kills: oldCascadeGoal, progress: progress(game, below, true),
  });
  const remaining = Object.fromEntries(originalIds.map(id => [id, goals.disciplines[id] - below[id]]));
  reloaded.conclude(goals.cascade - oldCascadeGoal, remaining);
  assert.deepEqual(harness(save).deploy(), {
    kills: goals.cascade,
    progress: progress(game, Object.fromEntries(originalIds.map(id => [id, goals.disciplines[id]])), true),
    cascade: true,
    activeProtocol: 'none',
    unlocked: originalTierOneAndCrossovers,
  });
});

test('stale legacy and v2 writes cannot roll back or prematurely unlock v3 research', () => {
  const save = profile({ research: 3, disciplines: { gravity: 2, thermal: 1, electrical: 3 } });
  const game = harness(save);
  game.deploy();
  game.conclude(8, { gravity: 5, thermal: 4, electrical: 6 }, true);
  const expected = {
    kills: 11,
    progress: progress(game, { gravity: 7, thermal: 5, electrical: 9 }, true),
    cascade: false,
    activeProtocol: 'none',
    unlocked: [],
  };

  save.setItem(`${prefix}research`, JSON.stringify(4));
  save.setItem(`${prefix}disciplines`, JSON.stringify({ gravity: 3, thermal: 2, electrical: 4 }));
  save.setItem(`${prefix}research-v2`, JSON.stringify({ version: 2, kills: 4 }));
  save.setItem(`${prefix}disciplines-v2`, JSON.stringify({ version: 2, gravity: 3, thermal: 2, electrical: 4 }));
  assert.deepEqual(harness(save).deploy(), expected);

  save.setItem(`${prefix}research`, JSON.stringify(oldCascadeGoal));
  save.setItem(`${prefix}disciplines`, JSON.stringify({ ...oldDisciplineGoals, extracted: true, equipped: 'fusion' }));
  save.setItem(`${prefix}research-v2`, JSON.stringify({ version: 2, kills: v2CascadeGoal }));
  save.setItem(`${prefix}disciplines-v2`, JSON.stringify({
    version: 2, ...v2DisciplineGoals, extracted: true, equipped: 'fusion',
  }));
  assert.deepEqual(game.deploy(), expected);
  assert.deepEqual(harness(save).deploy(), expected);
});

for (const version of [2, 3]) {
  test(`empty or unreadable v${version} keys do not revive completed earlier saves`, () => {
    for (const kind of ['zero', 'null', 'malformed']) {
      const save = profile({
        research: oldCascadeGoal,
        disciplines: { ...oldDisciplineGoals, extracted: true, equipped: 'fusion' },
        'research-v2': { version: 2, kills: v2CascadeGoal },
        'disciplines-v2': { version: 2, ...v2DisciplineGoals, extracted: true, equipped: 'fusion' },
      });
      const fallback = kind === 'malformed' ? '{' : 'null';
      save.setItem(`${prefix}research-v${version}`, kind === 'zero' ? JSON.stringify({ version, kills: 0 }) : fallback);
      save.setItem(`${prefix}disciplines-v${version}`, kind === 'zero' ? JSON.stringify({ version }) : fallback);
      const game = harness(save);
      assert.deepEqual(game.deploy(), empty(game), kind);
      assert.deepEqual(harness(save).deploy(), empty(game), `${kind} after reload`);
    }
  });
}
