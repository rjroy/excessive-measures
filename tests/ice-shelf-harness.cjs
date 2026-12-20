const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

// Load the same production combat slice as the field-trials and encounters tests.
const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
const from = source.indexOf('const combatWaves');
const to = source.indexOf('const fieldMaxHP', from);
assert.ok(from >= 0 && to > from, 'Expected the standalone combat rules in index.html');
const rules = new vm.Script(source.slice(from, to));
const dt = 1 / 120;
const framesFor = seconds => Math.ceil(seconds / dt - 1e-9);

function harness(site = 'ice') {
  let held, pressed, entropy = 37;
  const sounds = [];
  const context = vm.createContext({
    kit: 0, score: 0, shake: 0, activeProtocol: 'none', dt,
    random() {
      entropy = (Math.imul(entropy, 1664525) + 1013904223) >>> 0;
      return entropy / 2 ** 32;
    },
    isHeld: action => Array.isArray(held) ? held.includes(action) : action === held,
    wasPressed: action => action === 'action' && pressed,
    flatsSpawnView: () => Object.assign(() => false, { bossVisible: () => false }),
    targetingMode: () => 'proximity',
    payloadMode: () => 'pool',
    reactionMode: () => 'blast',
    usesCryo: () => false,
    usesTrail: () => false,
    usesArc: () => false,
    usesShards: () => false,
    fx() {},
    sound(...args) { sounds.push(args); },
    noise(...args) { sounds.push(args); },
    finish() {},
  });
  rules.runInContext(context);
  const run = code => vm.runInContext(code, context);
  const sim = run('sim');
  const combat = run('combat');
  const rig = sim.p;
  const tick = run('() => stepCombat(dt)');
  const resetCombat = run('resetCombat');
  const offer = run('() => fieldOffer');
  const skip = run("() => resolveOffer('skip')");
  let plateAt;
  const reset = (id = site) => {
    held = pressed = undefined;
    resetCombat(id);
    combat.fire = combat.special = combat.spawn = combat.artilleryReady = Infinity;
  };
  const step = (frames = 1) => {
    for (let frame = 0; frame < frames; frame++) tick();
  };
  const wait = seconds => step(framesFor(seconds));
  const until = (seconds, reached) => {
    for (let frame = 0; frame < framesFor(seconds); frame++) {
      step();
      if (reached()) return true;
    }
    return false;
  };
  reset();

  return {
    run, sim, rig, combat, sounds, reset, step, wait, until,
    hold(direction) { held = direction; },
    dash(direction) {
      held = direction;
      pressed = true;
      step();
      pressed = held = undefined;
      assert.ok(rig.dashCD > 0, 'The stock action input started a dash');
    },
    place({ x, z }) { Object.assign(rig, { x, z, vx: 0, vz: 0 }); },
    plate({ x, z }) {
      plateAt ??= run('icePlateAt');
      return plateAt(x, z);
    },
    enemy: run('(kind, { x, z }) => combatAddEnemy(combat.tuning, kind, x, z)'),
    boss: run(`({ x, z }) => {
      combatEnterBoss(combatBossById.get('shear'), () => false, 0);
      const e = sim.enemies.at(-1);
      return Object.assign(e, { x, z, bossReady: Infinity });
    }`),
    advance() {
      combat.deployment.remaining = combat.deployment.available = 0;
      assert.ok(until(3, offer), 'The cleared wave opened a real offer');
      assert.equal(offer().wave, combat.wave + 1);
      assert.equal(skip(), true);
      combat.spawn = Infinity;
    },
  };
}

module.exports = { dt, harness };
