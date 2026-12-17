const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// The game is a standalone browser page. Evaluate the production rules without
// starting the frame, renderer, or a real browser profile.
const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Expected game source between ${start} and ${end}`);
  return source.slice(from, to);
}
const rules = [
  section('const LAB_KITS', '// Test Range 07:'),
  section('function inventionName', 'function recipeText'),
  section('let latestPartsReceipt', 'function finish(won)'),
].join('\n');

function storage(initial) {
  let raw = initial === undefined ? null : JSON.stringify(initial);
  return {
    reads: 0, writes: 0, failRead: false, failWrite: false,
    getItem() {
      this.reads++;
      if (this.failRead) throw new Error('read denied');
      return raw;
    },
    setItem(key, value) {
      assert.equal(key, 'omarchy-game:excessive-measures:procurement');
      this.writes++;
      if (this.failWrite) throw new Error('write denied');
      raw = value;
    },
    record: () => JSON.parse(raw),
  };
}

function serialLock() {
  let previous = Promise.resolve();
  return {
    request(name, fn) {
      assert.equal(name, 'omarchy-game:excessive-measures:procurement');
      const requested = previous.then(fn);
      previous = requested.catch(() => {});
      return requested;
    },
  };
}

function harness({ store = storage(), locks = serialLock(), seed = false, records = null, kit = 0 } = {}) {
  const elements = {};
  const legacyReads = [];
  const warnings = [];
  const context = vm.createContext({
    NAME: 'excessive-measures',
    FIXED_SEED: seed,
    localStorage: store,
    navigator: { locks },
    saved: { get(key) { legacyReads.push(key); return key === 'custom-kits' ? records : kit; } },
    console: { warn(message) { warnings.push(message); } },
    $: id => elements[id] ??= { textContent: '' },
    paintCatalog() {},
    score: 0,
    combat: { wave: 0 },
  });
  vm.runInContext(rules, context);
  const run = code => vm.runInContext(code, context);
  return {
    run, elements, legacyReads, warnings,
    buy: id => run(`transactProcurement(wallet => buyPart(wallet, ${JSON.stringify(id)}))`),
    value: code => JSON.parse(run(`JSON.stringify(${code})`)),
  };
}

test('a missing wallet starts empty, and debrief credits only completed waves', async () => {
  const store = storage();
  const game = harness({ store });
  assert.deepEqual(game.value('procurement'), { credits: 0, owned: [] });
  assert.deepEqual(game.value('creditAward(9, 0, false)'), { killsCredit: 0, waveCredit: 0, extractionCredit: 0, total: 0 });
  await game.run('score = 159; combat.wave = 2; filePartsReceipt(false)');
  assert.deepEqual(store.record(), { credits: 25, owned: [] });
  assert.equal(game.elements['parts-earned'].textContent, '+25 credits');
  assert.equal(game.elements['parts-breakdown'].textContent, 'Kills +15 · Waves +10 · Extraction +0');
  await game.run('score = 459; combat.wave = 2; filePartsReceipt(true)');
  assert.deepEqual(store.record(), { credits: 105, owned: [] });
  assert.equal(game.elements['parts-breakdown'].textContent, 'Kills +45 · Waves +15 · Extraction +20');
});

test('seeded games use a 95-credit sandbox without reading or writing real parts or kits', async () => {
  const store = storage({ credits: 1, owned: [] });
  const game = harness({ store, seed: true });
  assert.deepEqual(game.value('procurement'), { credits: 95, owned: [] });
  for (const id of ['cryo-fan', 'bank-shot', 'splinter-pack']) assert.equal((await game.buy(id)).outcome, 'ok');
  assert.equal(game.run('procurement.credits'), 0);
  await game.run('score = 19; filePartsReceipt(false)');
  assert.equal(game.run('procurement.credits'), 1);
  assert.equal(game.elements['parts-receipt-status'].textContent, 'Sandbox balance: 1 credit. Not saved.');
  assert.deepEqual(game.legacyReads, []);
  assert.equal(store.reads, 0);
  assert.equal(store.writes, 0);
});

test('stale windows neither buy an owned part twice nor overspend the updated balance', async () => {
  const store = storage({ credits: 50, owned: [] });
  const locks = serialLock();
  const first = harness({ store, locks });
  const stale = harness({ store, locks });
  const results = await Promise.all([first.buy('cryo-fan'), stale.buy('cryo-fan'), first.buy('bank-shot'), stale.buy('splinter-pack')]);
  assert.deepEqual(results.map(result => result.outcome), ['ok', 'owned', 'ok', 'insufficient']);
  assert.deepEqual(store.record(), { credits: 0, owned: ['cryo-fan', 'bank-shot'] });
  assert.equal(store.writes, 2);
});

test('an award adds to the latest wallet atomically, and a missing lock fails closed', async () => {
  const store = storage({ credits: 35, owned: [] });
  const locks = serialLock();
  const first = harness({ store, locks });
  const stale = harness({ store, locks });
  const [purchase] = await Promise.all([first.buy('bank-shot'), stale.run('score = 150; filePartsReceipt(false)')]);
  assert.equal(purchase.outcome, 'ok');
  assert.deepEqual(store.record(), { credits: 15, owned: ['bank-shot'] });
  const unlocked = harness({ store, locks: null });
  assert.equal((await unlocked.buy('cryo-fan')).outcome, 'unavailable');
  assert.deepEqual(store.record(), { credits: 15, owned: ['bank-shot'] });
});

test('invalid records and storage failures never mint ownership or report a deposit', async () => {
  for (const record of [
    { credits: -1, owned: [] }, { credits: 32.5, owned: [] },
    { credits: 95, owned: ['bank-shot', 'bank-shot'] }, { credits: 95, owned: ['unknown'] },
  ]) {
    const store = storage(record);
    const game = harness({ store });
    assert.equal(game.run('procurement'), null);
    assert.equal((await game.buy('cryo-fan')).outcome, 'unavailable');
    assert.equal(store.writes, 0);
    assert.deepEqual(store.record(), record);
  }
  const store = storage({ credits: 95, owned: [] });
  const game = harness({ store });
  store.failRead = true;
  assert.equal((await game.buy('cryo-fan')).outcome, 'unavailable');
  assert.equal(store.writes, 0);
  store.failRead = false;
  store.failWrite = true;
  assert.equal((await game.buy('cryo-fan')).outcome, 'unavailable');
  await game.run('score = 15; filePartsReceipt(false)');
  assert.equal(game.elements['parts-earned'].textContent, 'Not credited');
  assert.deepEqual(game.value('procurement'), { credits: 95, owned: [] });
  assert.deepEqual(store.record(), { credits: 95, owned: [] });
  assert.ok(game.warnings.length > 0);
});

test('all eight legacy recipes migrate; new parts combine without enabling trail or arc', () => {
  for (const weapon of [0, 1]) for (const trail of [false, true]) for (const arc of [false, true]) {
    const old = { name: '  Field ７  ', weapon, trail, arc };
    const game = harness({ records: [old], kit: 2 });
    assert.deepEqual(game.value('buildAt(selectedBuild)'), {
      name: 'Field ７', weapon, payload: trail ? 'trail' : 'pool', reaction: arc ? 'arc' : 'blast',
    });
    assert.deepEqual(game.value('[kit, usesTrail(), usesArc(), usesCryo(), usesShards()]'), [weapon, trail, arc, false, false]);
  }
  const stocked = { name: 'Cold fragments', weapon: 2, payload: 'cryo', reaction: 'shards' };
  const game = harness({
    store: storage({ credits: 0, owned: ['bank-shot', 'cryo-fan', 'splinter-pack'] }),
    records: [stocked], kit: 2,
  });
  assert.deepEqual(game.value('buildAt(selectedBuild)'), stocked);
  assert.deepEqual(game.value('[kit, usesTrail(), usesArc(), usesCryo(), usesShards()]'), [2, false, false, true, true]);
  const unowned = harness({ records: [stocked], kit: 2 });
  assert.equal(unowned.run('selectedBuild'), 0);
  assert.equal(unowned.run('buildAvailable(buildAt(2))'), false);
});
