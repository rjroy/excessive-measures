const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
const from = source.indexOf('const combatWaves');
const to = source.indexOf('const fieldMaxHP', from);
assert.ok(from >= 0 && to > from, 'Expected the standalone combat rules in index.html');
const rules = source.slice(from, to);

function harness(mark, secondMarked) {
  const shardOrigins = [];
  const enemies = [true, secondMarked, false, true].map((marked, index) => ({
    // Adjacent targets are in shard range, but every other target is out of range.
    x: index * 5, z: 0, angle: 0, hp: 1, charger: false,
    burn: marked && mark === 'burn' ? 1 : 0,
    chill: marked && mark === 'chill' ? 1 : 0,
  }));
  const context = vm.createContext({
    score: 0, shake: 0, enemies, kit: 1, activeProtocol: 'none',
    targetingMode: () => 'proximity',
    payloadMode: () => mark === 'chill' ? 'cryo' : 'pool',
    reactionMode: () => 'shards',
    usesCryo: () => mark === 'chill',
    usesTrail: () => false,
    usesShards: () => true,
    usesArc: () => false,
    fx(kind, x, z) { if (kind === 'shard') shardOrigins.push([x, z]); },
    sound() {},
  });
  vm.runInContext(rules, context);
  const run = code => vm.runInContext(code, context);
  run('resetCombat(); sim.enemies.push(...enemies);');
  return {
    shardOrigins,
    resolve() {
      assert.equal(run('combatDamage(sim.enemies[0], 1)'), true);
      run('combatDeaths(); combatDeaths();');
    },
    accounting: () => JSON.parse(run('JSON.stringify({ score, chains: sim.chains, survivors: sim.enemies.map(e => [e.x, e.hp]) })')),
  };
}

for (const [element, mark] of [['fire', 'burn'], ['ice', 'chill']]) {
  test(`${element}: killing an already-marked enemy with a shard relays to a third enemy`, () => {
    const game = harness(mark, true);
    game.resolve();
    assert.deepEqual(game.accounting(), { score: 3, chains: 2, survivors: [[15, 1]] });
    assert.deepEqual(game.shardOrigins, [[0, 0], [0, 0], [0, 0], [5, 0], [5, 0], [5, 0]]);
  });

  test(`${element}: killing an unmarked enemy with a shard does not relay`, () => {
    const game = harness(mark, false);
    game.resolve();
    assert.deepEqual(game.accounting(), { score: 2, chains: 1, survivors: [[10, 1], [15, 1]] });
    assert.deepEqual(game.shardOrigins, [[0, 0], [0, 0], [0, 0]]);
  });
}
