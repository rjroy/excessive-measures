const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../index.html'), 'utf8');
const from = source.indexOf('const combatWaves');
const to = source.indexOf('const fieldMaxHP', from);
assert.ok(from >= 0 && to > from, 'Expected standalone combat rules in index.html');
const rules = new vm.Script(source.slice(from, to));
const dt = 1 / 60;

function harness(site) {
  let held, pressed, entropy = 37;
  const finishes = [];
  const context = vm.createContext({
    kit: 1, score: 0, shake: 0, activeProtocol: 'none', dt,
    random() {
      entropy = (Math.imul(entropy, 1664525) + 1013904223) >>> 0;
      return entropy / 2 ** 32;
    },
    isHeld: action => action === held,
    wasPressed: action => action === pressed,
    flatsSpawnView: () => Object.assign(() => false, { bossVisible: () => true }),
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
    finish: extracted => finishes.push(extracted),
  });
  rules.runInContext(context);
  const run = code => vm.runInContext(code, context);
  const reset = run('site => { resetCombat(site); combat.fire = combat.special = Infinity; }');
  const step = run('() => stepCombat(dt)');
  const enemies = run('() => sim.enemies');
  const damage = run('enemy => combatDamage(enemy, 1000)');
  const deaths = run('() => combatDeaths()');
  const add = run('(kind, x, z) => combatAddEnemy(combat.tuning, kind, x, z)');
  const offer = run('() => fieldOffer');
  const until = (seconds, condition) => {
    for (let i = 0; i < Math.ceil(seconds / dt); i++) {
      step();
      const value = condition();
      if (value) return value;
    }
  };
  const wait = seconds => until(seconds, () => false);
  const rig = run('sim.p');
  if (site !== undefined) reset(site);
  return {
    run, rig, step, until, wait, enemies, damage, deaths, add, offer, reset, finishes,
    stopSpawns: run('() => { combat.spawn = Infinity; }'),
    exhaustDeployment: run('() => { combat.deployment.remaining = combat.deployment.available = 0; }'),
    skip: run("() => resolveOffer('skip')"),
    items: run('() => trialItems()'),
    rank: run('id => trialRank(id)'),
    progress: run('id => trialProgress(id)'),
    unlocked: run('id => trialUnlocked(id)'),
    equip: run('id => trialEquip(id)'),
    place(x, z) { Object.assign(rig, { x, z }); },
    walk(direction, seconds, reached) {
      held = direction;
      try {
        assert.ok(until(seconds, reached), `Walking ${direction} reaches the test position`);
      } finally {
        held = undefined;
      }
    },
    hold(direction) { held = direction; },
    dashRight() {
      held = 'right';
      pressed = 'action';
      try {
        step();
      } finally {
        held = pressed = undefined;
      }
      assert.ok(rig.dashCD > 0, 'The input starts a real dash');
    },
    target(x, z, hp = 20) {
      return Object.assign(add('normal', x, z), { phase: 'rest', timer: Infinity, hp, maxHP: hp });
    },
  };
}

const trials = [
  ['precision', 'range', 'Precision Engineering', 'Polished titanium'],
  ['stand', 'range', 'Stand Your Ground', 'Stabilizer legs'],
  ['minimal', 'range', 'Minimal Intervention', 'Blue ion exhaust'],
  ['chain', 'range', 'Controlled Demolition', 'Digital fragmentation'],
  ['endurance', 'range', 'Endurance Certification', 'Reactor assembly'],
  ['drums', 'flats', 'Unsafe Working Conditions', 'Hazard stripes'],
  ['circuit', 'flats', 'Full Circuit', 'Circuit panels'],
  ['pads', 'flats', 'Overclocked', 'Electrical trail'],
  ['shield', 'flats', 'Safety Compliance', 'Roll cage'],
  ['cold', 'flats', 'Cold Storage', 'Cryogenic vapor'],
  ['crash', 'narrows', 'Hard Stop', 'Impact plating'],
  ['indirect', 'narrows', 'Death From Above', 'Radar'],
  ['choke', 'narrows', 'Chokepoint', 'Sandstone fragments'],
  ['evade', 'narrows', 'Disappearing Act', 'Sandstorm trail'],
  ['survey', 'narrows', 'Canyon Surveyor', 'Expedition rack'],
  ['gap', 'ice', 'Mind the Gap', 'Survey pennants'],
  ['borrowed', 'ice', 'Borrowed Time', 'Fracture plating'],
  ['skipping', 'ice', 'Skipping Stones', 'Polar wake'],
  ['drift', 'ice', 'Drift Budget', 'Ice crystal burst'],
  ['weight', 'ice', 'Weight Limit', 'Pressure ridges'],
  ['bulk', 'freight', 'Bulk Freight', 'Coupler sparks'],
  ['fine', 'freight', 'Cutting It Fine', 'Signal flare'],
  ['insurance', 'freight', 'Railway Insurance', 'Rail wheels'],
  ['business', 'freight', 'Back in Business', 'Boxcar ribs'],
  ['terminal', 'freight', 'End of the Line', 'Locomotive black'],
  ['cascade', 'scrapyard', 'Cascade Failure', 'Sympathetic Detonation'],
  ['occupational', 'scrapyard', 'Occupational Hazard', 'Hazard Stripes'],
  ['warranty', 'scrapyard', 'Warranty Void', 'Salvaged Plating'],
  ['takeover', 'scrapyard', 'Hostile Takeover', 'Afterburner'],
  ['everything', 'scrapyard', 'Everything Must Go', 'Hydraulic Claws'],
];

test('the approved trial lineup and all 96 Garage rewards are previewable before unlock', () => {
  const game = harness();
  const catalog = game.run('trialCatalog');
  assert.deepEqual(Array.from(catalog, ({ id, site, name, reward }) => [id, site, name, reward]), trials);
  for (const { id, slot, goals, description } of catalog) {
    assert.ok(typeof slot === 'string' && slot.length > 0, `${id}: cosmetic slot`);
    assert.equal(goals.length, 3, `${id}: Bronze, Silver, and Gold goals`);
    assert.ok(typeof description === 'string' && description.length > 0, `${id}: player-facing description`);
    assert.equal(game.rank(id), 0, `${id}: initial rank`);
    assert.equal(game.progress(id), 0, `${id}: initial progress`);
  }
  assert.deepEqual(Array.from(catalog.filter(trial => trial.site === 'ice'), ({ id, slot, goals }) =>
    [id, slot, Array.from(goals)]), [
    ['gap', 'equipment', [10, 75, 300]],
    ['borrowed', 'armor', [3, 25, 100]],
    ['skipping', 'dash', [1, 10, 40]],
    ['drift', 'destruction', [10, 75, 300]],
    ['weight', 'finish', [1, 3, 8]],
  ]);
  assert.deepEqual(Array.from(catalog.filter(trial => trial.site === 'freight'), ({ id, slot, goals }) =>
    [id, slot, Array.from(goals)]), [
    ['bulk', 'destruction', [1, 10, 40]],
    ['fine', 'dash', [1, 10, 30]],
    ['insurance', 'equipment', [1, 3, 6]],
    ['business', 'armor', [3, 20, 75]],
    ['terminal', 'finish', [1, 2, 5]],
  ]);
  assert.deepEqual(Array.from(catalog.filter(trial => trial.site === 'scrapyard'), ({ id, slot, goals }) =>
    [id, slot, Array.from(goals)]), [
    ['cascade', 'destruction', [2, 4, 6]],
    ['occupational', 'finish', [2, 4, 7]],
    ['warranty', 'armor', [1, 5, 15]],
    ['takeover', 'dash', [1, 5, 15]],
    ['everything', 'equipment', [40, 70, 95]],
  ]);

  const items = game.items();
  assert.equal(items.length, 96);
  assert.equal(new Set(Array.from(items, item => item.id)).size, 96);
  for (const [site, finish] of [
    ['range', 'Project Zero'], ['flats', 'High Voltage'], ['narrows', 'Obsidian'], ['ice', 'Aurora'],
    ['freight', 'Night Shift'], ['scrapyard', 'Junkyard King'],
  ]) {
    const rewards = items.filter(item => item.site === site);
    assert.equal(rewards.length, 16, `${site}: three rewards per trial plus mastery`);
    const mastery = rewards.find(item => item.id === `${site}-master`);
    assert.equal(mastery?.name, finish, `${site}: preview mastery finish`);
    assert.equal(mastery?.slot, 'finish');
    assert.equal(mastery?.rank, 4);
  }
  const before = game.run('JSON.stringify(trialLoadout)');
  for (const item of items) {
    assert.equal(game.unlocked(item.id), false, item.name);
    game.equip(item.id);
  }
  assert.equal(game.run('JSON.stringify(trialLoadout)'), before, 'Locked previews cannot change the equipped cosmetics');
});

test('an ordinary Range wave still clears and awards center and no-dash credit exactly once', () => {
  const game = harness('range');
  let paidKills = 0;
  assert.equal(game.progress('stand'), 0, 'An active wave grants no center completion credit');
  const offer = game.until(70, () => {
    for (const enemy of game.enemies()) {
      if (game.damage(enemy) && enemy.threat > 0) paidKills++;
    }
    game.deaths();
    return game.offer();
  });
  assert.ok(paidKills > 0, 'The real deployment budget issued enemies');
  assert.equal(offer?.wave, 1);
  assert.equal(offer.canExtract, false, 'The trial does not change the extraction gate');
  assert.equal(game.progress('stand'), 1);
  assert.equal(game.rank('stand'), 1);
  assert.equal(game.progress('minimal'), 1);
  assert.equal(game.rank('minimal'), 0, 'One clean wave is not enough for Bronze');
  assert.equal(game.progress('chain'), 0, 'Ordinary direct kills are not chain kills');
  game.wait(1);
  assert.equal(game.progress('stand'), 1, 'Waiting on the offer cannot repeat the award');
  assert.equal(game.skip(), true);

  game.stopSpawns();
  game.hold('right');
  assert.ok(game.until(5, () => game.rig.x > 10), 'Walk well outside the center');
  game.hold(undefined);
  game.dashRight();
  game.wait(.5);
  Object.assign(game.rig, { x: 0, z: 0 });
  game.exhaustDeployment();
  assert.equal(game.until(5, game.offer)?.wave, 2);
  assert.equal(game.progress('stand'), 1, 'Returning before the clear does not undo leaving the center');
  assert.equal(game.progress('minimal'), 1, 'The wave remembers the dash after it ends');

  game.reset('range');
  game.stopSpawns();
  game.exhaustDeployment();
  assert.equal(game.until(5, game.offer)?.wave, 1);
  assert.equal(game.progress('stand'), 2, 'A new deployment forgets the last wave’s center violation but retains lifetime credit');
  assert.equal(game.progress('minimal'), 2, 'A new deployment forgets the last wave’s dash');
});

test('a Foundry wave clears without awarding another field’s trial credit', () => {
  const game = harness('foundry');
  assert.equal(game.run('sim.site.name'), 'The Foundry');
  game.place(0, 0);
  game.stopSpawns();
  game.exhaustDeployment();
  assert.equal(game.until(5, game.offer)?.wave, 1, 'The field still advances through the normal wave clear');
  assert.deepEqual(Array.from(game.run('trialRun.earned')), []);
  assert.equal(game.progress('stand'), 0, 'Foundry does not award Test Range center credit');
  assert.equal(game.items().some(item => item.site === 'foundry'), false, 'There are no Foundry rewards or mastery yet');
});

test('Relay Flats credits drum kills, not rack crossings, and retains the earned cosmetic on another site', () => {
  const game = harness('flats');
  game.stopSpawns();
  const rack = { x: -3, z: -25.3 };
  const victims = Array.from({ length: 5 }, (_, i) => game.target(rack.x - 2 + i, rack.z + 3, .05));
  const approach = () => Object.assign(game.rig, { x: rack.x - 3.25, z: rack.z });
  approach();
  game.hold('right');
  assert.ok(game.until(2, () => game.rig.x > rack.x + 3));
  game.hold(undefined);
  assert.equal(game.progress('drums'), 0, 'Walking through the rack cannot claim a kill');
  assert.ok(victims.every(enemy => game.enemies().includes(enemy)));

  approach();
  game.dashRight();
  game.wait(1);
  assert.ok(victims.every(enemy => !game.enemies().includes(enemy)), 'The dash-triggered blast killed all five targets');
  assert.equal(game.progress('drums'), 5);
  assert.equal(game.rank('drums'), 1);
  assert.equal(game.progress('chain'), 0, 'Flats drum kills are not Range chain kills');
  const items = game.items();
  const unlocked = items.filter(item => game.unlocked(item.id));
  assert.equal(unlocked.length, 1, 'Earning one Bronze trial unlocks only one item');
  const [bronze] = unlocked;
  assert.equal(bronze.site, 'flats');
  assert.equal(bronze.rank, 1);
  assert.equal(bronze.slot, game.run("trialCatalog.find(trial => trial.id === 'drums').slot"));
  const silver = items.find(item => item.site === bronze.site && item.slot === bronze.slot && item.rank === 2);
  assert.ok(silver && !game.unlocked(silver.id), 'The Silver cosmetic is still locked in this slot');
  game.equip(bronze.id);
  assert.equal(game.run('trialLoadout')[bronze.slot], bronze.id);

  game.wait(4);
  approach();
  const witness = game.target(rack.x, rack.z + 3, .05);
  game.dashRight();
  game.wait(1);
  assert.ok(game.enemies().includes(witness), 'Crossing the spent rack did not produce a kill');
  assert.equal(game.progress('drums'), 5);

  game.reset('range');
  assert.equal(game.progress('drums'), 5);
  assert.equal(game.rank('drums'), 1);
  assert.equal(game.run('trialLoadout')[bronze.slot], bronze.id, 'A field change does not remove a cosmetic');
  game.equip(silver.id);
  assert.equal(game.run('trialLoadout')[bronze.slot], bronze.id, 'A locked tier cannot replace the equipped reward');
});

test('Relay Flats counts actual pad activations, not standing on a pad or remaining inside one', () => {
  const game = harness('flats');
  game.stopSpawns();
  Object.assign(game.rig, { x: 6, z: 0 });
  game.step();
  assert.equal(game.progress('pads'), 0, 'Standing on the starter pad does not activate it');
  for (let activation = 1; activation <= 10; activation++) {
    game.place(6, 0);
    game.hold('right');
    game.step();
    assert.equal(game.progress('pads'), activation, 'Walking in the valid direction activates the starter pad');
    game.step();
    assert.equal(game.progress('pads'), activation, 'The next walking tick does not count the same contact again');
    game.hold(undefined);
    Object.assign(game.rig, { x: 0, z: 0 });
    game.step();
  }
  assert.equal(game.rank('pads'), 1);
  game.rig.hp = 1;
  game.target(game.rig.x, game.rig.z);
  game.step();
  assert.deepEqual(game.finishes, [false], 'The live contact ends the deployment in destruction');
  game.reset('flats');
  assert.equal(game.progress('pads'), 10, 'Destruction does not forfeit lifetime progress');
  assert.equal(game.rank('pads'), 1);
});

test('Relay Flats credits only a kill under active environmental cooling and a spent gantry shield', () => {
  const game = harness('flats');
  game.stopSpawns();
  const chiller = { x: -40, z: -25.2 };
  Object.assign(game.rig, { x: chiller.x - 4, z: chiller.z });
  const cooled = game.target(chiller.x, chiller.z - 4);
  const expired = game.target(chiller.x, chiller.z + 4);
  const warm = game.target(chiller.x, chiller.z + 8);
  game.step();
  assert.ok(cooled.cooledUntil > game.run('sim.time') && expired.cooledUntil > game.run('sim.time'));
  assert.ok(!(warm.cooledUntil > game.run('sim.time')));
  for (const target of [cooled, warm]) assert.equal(game.damage(target), true);
  game.deaths();
  game.deaths();
  assert.equal(game.progress('cold'), 1, 'Only the actively cooled victim counts, once');
  Object.assign(game.rig, { x: 0, z: 0 });
  game.wait(2);
  assert.equal(game.damage(expired), true);
  game.deaths();
  assert.equal(game.progress('cold'), 1, 'An expired slow does not qualify');

  Object.assign(game.rig, { x: -24, z: 6.6 });
  game.hold('down');
  assert.ok(game.until(2, () => game.rig.z >= 9.6), 'Walk under the western gantry crossbar');
  game.hold(undefined);
  assert.equal(game.progress('shield'), 0, 'Receiving a shield is not blocking damage');
  const hull = game.rig.hp;
  game.target(game.rig.x, game.rig.z);
  game.step();
  assert.equal(game.rig.hp, hull, 'The first contact spends the shield');
  assert.equal(game.progress('shield'), 1);
  assert.ok(game.until(3, () => game.rig.hp < hull), 'The unshielded second contact costs hull');
  assert.equal(game.progress('shield'), 1, 'An unshielded contact is not a block');
});

test('Narrows credits a live Charger ridge impact, not an enemy screened behind rock', () => {
  const game = harness('narrows');
  game.stopSpawns();
  game.rig.inv = Infinity;
  Object.assign(game.rig, { x: 6, z: 0 });
  const screened = game.add('charger', 13, 0);
  game.step();
  assert.notEqual(screened.phase, 'tell', 'The ridge prevents a warning through rock');
  assert.equal(game.progress('crash'), 0);

  game.place(3.9, 0);
  const charger = game.add('charger', 1.4, 0);
  game.step();
  assert.equal(charger.phase, 'tell', 'Away from rock the normal directional tell starts immediately');
  assert.equal(charger.timer, .68);
  assert.ok(game.until(1, () => charger.phase === 'charge'));
  assert.equal(game.progress('crash'), 0, 'A charge alone is not an impact');
  game.place(3.9, 4);
  assert.ok(game.until(.46, () => charger.phase === 'rest'), 'Rock ends the charge early');
  assert.ok(charger.x >= 5 && charger.x <= 7, 'The Charger comes to rest at the ridge face');
  assert.equal(game.progress('crash'), 1);
  assert.equal(game.rank('crash'), 1);
  game.wait(.25);
  assert.equal(game.progress('crash'), 1, 'Resting at the ridge cannot repeat the impact award');
});

test('Hard Stop extends Charger warning acquisition only near Narrows rock and with a clear lane', () => {
  for (const [name, site, rig, start, warns] of [
    ['inside both limits', 'narrows', [8.4, 12.4], [-.9, 12.4], true],
    ['outside extended range', 'narrows', [8.4, 12.4], [-1.1, 12.4], false],
    ['outside ridge proximity', 'narrows', [8.4, 12.6], [-.9, 12.6], false],
    ['blocked lane', 'narrows', [8.4, 12.4], [4.5, 4], false],
    ['Range', 'range', [5, 0], [-4.3, 0], false],
    ['Flats', 'flats', [5, 0], [-4.3, 0], false],
  ]) {
    const game = harness(site);
    game.stopSpawns();
    game.place(...rig);
    const charger = game.add('charger', ...start);
    game.step();
    assert.equal(charger.phase !== 'pursue', warns, name);
    assert.equal(game.progress('crash'), 0, `${name}: acquisition alone does not count`);
  }
});

test('Hard Stop: react to the windup, then bait the committed Charger into the ridge', () => {
  const game = harness('narrows');
  game.stopSpawns();
  game.place(8.7, 11.64);
  const charger = game.add('charger', 2.65, 8);
  const hasShot = game.run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)');
  const bearing = () => Math.atan2(game.rig.x - charger.x, game.rig.z - charger.z);
  const now = () => game.run('sim.time');
  const damage = game.run('(enemy, amount) => combatDamage(enemy, amount)');
  const checkDamage = (expected, label) => {
    const before = charger.hp;
    assert.equal(damage(charger, .4), false);
    assert.ok(Math.abs(before - charger.hp - expected) < 1e-9, label);
  };
  const hull = game.rig.hp;
  assert.equal(hasShot(charger, game.rig), true);
  game.step();
  assert.notEqual(charger.phase, 'pursue', 'The visible Charger starts winding up');
  const initialHeading = bearing();
  const reaction = .3;
  game.wait(reaction);
  assert.notEqual(charger.phase, 'charge', 'The rig waits 300ms before reacting');
  game.hold('up');
  const windupFrames = Math.ceil(.44 / dt);
  for (let i = Math.round(reaction / dt); i < windupFrames - 1; i++) game.step();
  assert.equal(hasShot(charger, game.rig), false, 'The rig walks behind the corner before commitment');
  checkDamage(.3, 'The last tracking frame reduces damage by 25%');
  game.step();
  const lockedAt = now();
  const heading = charger.angle;
  assert.ok(Math.abs(heading - initialHeading) > .1, 'The windup tracks the rig into cover');
  assert.ok(Math.abs(heading - bearing()) < .025, 'The commitment points at the covered rig');
  checkDamage(.4, 'Damage reduction is gone as soon as the heading locks');

  game.hold('down');
  assert.ok(game.until(.32 + 2 * dt, () => {
    assert.equal(charger.angle, heading, 'The arrow does not steer after commitment');
    return charger.phase === 'charge';
  }), 'The committed Charger launches');
  assert.ok(Math.abs(now() - lockedAt - .32) <= dt + 1e-9, 'The fixed heading warns for .32s');
  game.hold(undefined);
  assert.equal(hasShot(charger, game.rig), true, 'The rig moves back into sight without changing the aim');
  checkDamage(.4, 'A live charge also takes full damage');
  assert.equal(game.progress('crash'), 0, 'Launching does not count as a crash');
  assert.ok(game.until(.45, () => charger.phase === 'rest'), 'The live charge ends early against rock');
  assert.ok(charger.x > 6.3 && charger.x < 7 && charger.z < 10,
    'The Charger reaches the west ridge face and cannot cross it');
  assert.equal(game.rig.hp, hull, 'The rig avoids the charge without invulnerability');
  assert.equal(game.progress('crash'), 1);
  game.wait(.25);
  assert.equal(game.progress('crash'), 1, 'Resting at the face cannot award again');
});

test('Narrows counts mortar kills through cover, but not exposed mortar or direct kills', () => {
  const game = harness('narrows');
  game.stopSpawns();
  const hasShot = game.run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)');
  const launch = (kit, target) => {
    game.run('kitId => { kit = kitId; combat.special = 0; }')(kit);
    game.step();
    if (kit === 3) {
      assert.ok(game.run("sim.strikes.some(s => s.kind === 'mortar')"), 'The real mortar launches');
      assert.ok(game.enemies().includes(target), 'The mortar warns before impact');
    }
    assert.ok(!game.enemies().includes(target) || game.until(1, () => !game.enemies().includes(target)),
      'The weapon kills the target');
  };

  game.place(6, 0);
  const covered = game.target(13, 0, .05);
  assert.equal(hasShot(game.rig, covered), false);
  launch(3, covered);
  assert.equal(game.progress('indirect'), 1);

  const exposed = game.target(2, 0, .05);
  assert.equal(hasShot(game.rig, exposed), true);
  launch(3, exposed);
  assert.equal(game.progress('indirect'), 1, 'Lofting a shot does not qualify without intervening rock');

  game.reset('narrows');
  game.stopSpawns();
  // A flank drone has a clear shot around the ridge tip even though the rig does not.
  game.place(4.5, 13);
  const direct = game.target(15, 8.6, .05);
  assert.equal(hasShot(game.rig, direct), false);
  launch(5, direct);
  assert.equal(game.progress('indirect'), 1, 'A direct kill from a flank drone is not credited as lofted');
});

test('Controlled Demolition counts secondary reaction kills, not the initial defeats', () => {
  const game = harness('range');
  game.stopSpawns();
  const mark = game.run('enemy => combatMark(enemy, false, 1)');
  const isolated = game.target(-8, 0);
  mark(isolated);
  assert.equal(game.damage(isolated), true);
  game.deaths();
  assert.equal(game.run('score'), 1, 'The initial marked target was defeated');
  assert.equal(game.progress('chain'), 0, 'An explosion without secondary kills earns nothing');

  const first = game.target(5, 0);
  const second = game.target(6.8, 0, .05);
  const third = game.target(8.6, 0, .05);
  mark(first);
  assert.equal(game.damage(first), true);
  game.deaths();
  game.deaths();
  assert.ok([first, second, third].every(enemy => !game.enemies().includes(enemy)),
    'The first blast kills the second target, whose blast reaches the third');
  assert.equal(game.run('score'), 4);
  assert.equal(game.progress('chain'), 2, 'Only the two secondary deaths count, including the propagation');
});

test('Canyon Surveyor resets the markers after each circuit of seven distinct basins', () => {
  const game = harness('narrows');
  game.stopSpawns();
  const zones = Array.from(game.run('trialZones.survey'));
  assert.equal(zones.length, 7);
  const visited = () => Array.from(game.run('trialRun.visited')).sort();
  const visit = index => {
    const { x, z } = zones[index];
    game.place(x, z);
    game.step();
  };
  const firstSix = [4, 1, 6, 0, 3, 5];
  const last = 2;
  for (const index of firstSix) {
    visit(index);
    assert.equal(game.progress('survey'), 0, 'Fewer than seven distinct basins cannot earn credit');
  }
  visit(firstSix[0]);
  game.wait(.25);
  assert.deepEqual(visited(), [0, 1, 3, 4, 5, 6]);
  assert.equal(game.progress('survey'), 0, 'Revisiting and lingering do not count as a seventh basin');

  visit(last);
  assert.equal(game.progress('survey'), 1);
  assert.deepEqual(visited(), [], 'Completion resets all field markers');
  game.wait(.25);
  assert.deepEqual(visited(), [], 'Staying in the finishing basin cannot seed the next circuit');
  assert.equal(game.progress('survey'), 1);

  for (const index of [...firstSix].reverse()) visit(index);
  assert.equal(game.progress('survey'), 1, 'The next circuit still needs the last basin');
  visit(last);
  assert.equal(game.progress('survey'), 2, 'Reentering the last basin completes a second circuit');
  assert.deepEqual(visited(), [], 'Completion resets the markers again');
});

test('Canyon Surveyor keeps partial visits through a wave change but not a new deployment', () => {
  const game = harness('narrows');
  game.stopSpawns();
  const zones = Array.from(game.run('trialZones.survey'));
  const visit = ({ x, z }) => {
    game.place(x, z);
    game.step();
  };
  const last = zones.at(-1);
  const others = zones.slice(0, -1);
  for (const zone of others) visit(zone);
  assert.equal(game.progress('survey'), 0, 'A partial survey does not qualify');

  game.reset('narrows');
  game.stopSpawns();
  visit(last);
  assert.equal(game.progress('survey'), 0, 'Partial visits from separate deployments do not combine');
  game.exhaustDeployment();
  assert.equal(game.until(5, game.offer)?.wave, 1);
  assert.equal(game.skip(), true);
  game.stopSpawns();
  for (const zone of others) visit(zone);
  assert.equal(game.progress('survey'), 1, 'The first basin still counts after advancing to wave two');
});

test('Chokepoint counts where the victim was defeated, not where the rig stood', () => {
  const game = harness('narrows');
  game.stopSpawns();
  const zones = Array.from(game.run('trialZones.choke'));
  assert.ok(zones.length > 0);
  const [passage] = zones;
  const open = game.run('(x, z) => canyonOpen(x, z, .5)');
  const candidates = [[0, 0], [0, 30], [-50, -37], [55, 35]];
  const outside = candidates.find(([x, z]) =>
    open(x, z) && zones.every(zone => Math.hypot(x - zone.x, z - zone.z) > zone.r));
  assert.ok(outside, 'The field has open ground outside every passage zone');
  const defeatAt = (x, z) => {
    const victim = game.target(x, z);
    assert.equal(game.damage(victim), true);
    game.deaths();
    assert.ok(!game.enemies().includes(victim));
  };
  game.place(passage.x, passage.z);
  defeatAt(...outside);
  assert.equal(game.progress('choke'), 0, 'The rig being in the passage is not enough');
  game.place(...outside);
  defeatAt(passage.x, passage.z);
  assert.equal(game.progress('choke'), 1, 'A victim inside the passage qualifies even if the rig is outside');
});

test('Endurance Certification tracks highest wave reached, not cumulative waves', () => {
  const game = harness('range');
  const reach = wave => {
    // Isolate actual clear/offer/advance transitions from deployment composition.
    for (let cleared = 1; cleared < wave; cleared++) {
      game.exhaustDeployment();
      assert.equal(game.until(5, game.offer)?.wave, cleared);
      assert.equal(game.skip(), true);
    }
    assert.equal(game.run('combat.wave + 1'), wave);
  };
  reach(9);
  assert.equal(game.progress('endurance'), 9);
  assert.equal(game.rank('endurance'), 0);
  game.reset('range');
  reach(10);
  assert.equal(game.progress('endurance'), 10, 'The prior deployment does not add to the record');
  assert.equal(game.rank('endurance'), 1, 'Reaching wave 10 is enough without clearing it');
  game.reset('range');
  reach(3);
  assert.equal(game.progress('endurance'), 10, 'A shorter deployment does not overwrite the best');
});

test('Full Circuit requires activating seven distinct Flats stops, including both racks and gantries', () => {
  const game = harness('flats');
  game.stopSpawns();
  const stops = Array.from(game.run('flatsLandmarks'));
  const use = ({ kind, cx, cz }) => {
    if (kind === 'mast' || kind === 'chiller') {
      game.place(cx - 4, cz);
      const target = game.target(cx, cz - 3);
      game.step();
      if (kind === 'mast') assert.ok(target.hp < target.maxHP, 'Mast fires a pulse');
      else assert.ok(target.cooledUntil > game.run('sim.time'), 'Chiller slows a target');
      assert.equal(game.damage(target), true);
      game.deaths();
    } else if (kind === 'drums') {
      game.place(cx - 3.25, cz);
      const target = game.target(cx, cz + 3);
      game.dashRight();
      assert.ok(game.until(1, () => target.hp < target.maxHP), 'Dashing through the rack detonates it');
      assert.equal(game.damage(target), true);
      game.deaths();
      game.wait(3);
    } else if (kind === 'gantry') {
      game.place(cx, cz - 3);
      game.walk('down', 2, () => game.rig.z >= cz);
    } else {
      assert.equal(kind, 'recharge');
      game.place(cx - 9, cz);
      game.dashRight();
      game.wait(.3);
      assert.ok(game.rig.dashCD > 0, 'The dash stops short of recharge');
      game.walk('right', 2, () => game.rig.dashCD === 0);
    }
  };
  const gantries = stops.filter(stop => stop.kind === 'gantry');
  assert.equal(gantries.length, 2);
  for (const stop of stops.filter(stop => stop.kind !== 'gantry')) {
    use(stop);
    assert.equal(game.progress('circuit'), 0, 'Non-gantry stops alone cannot complete the circuit');
  }
  const [first, second] = gantries;
  use(first);
  use(second);
  assert.equal(game.progress('circuit'), 0, 'Crossing the second gantry while it is on shared cooldown is not activation');
  game.wait(15);
  use(first);
  assert.equal(game.progress('circuit'), 0, 'Repeating the first gantry does not stand in for the second');
  game.wait(15);
  use(second);
  assert.equal(game.progress('circuit'), 1, 'The seventh distinct activation completes the circuit');
  assert.equal(game.rank('circuit'), 1);
  game.wait(15);
  use(first);
  assert.equal(game.progress('circuit'), 1, 'Further activations do not credit the deployment twice');
});

test('Disappearing Act credits a resolved direct warning screened by rock, not lofted or canceled warnings', () => {
  const start = { x: 8.25, z: 12.3 };
  for (const scenario of ['exposed', 'screened', 'lofted', 'canceled']) {
    const game = harness('narrows');
    game.stopSpawns();
    game.place(start.x, start.z);
    const indirect = scenario === 'lofted';
    const boss = game.run(`id => {
      const profile = combatBossById.get(id);
      if (combatEnterBoss(profile, () => false, 1) !== true) throw new Error('Boss did not enter');
      const boss = sim.enemies.find(enemy => enemy.bossId === id);
      Object.assign(boss, { x: 5.6, z: 8.6, bossCycle: 1 });
      combatBossTell(boss);
      return boss;
    }`)(indirect ? 'director' : 'cathedral');
    const strikes = game.run('sim.strikes');
    const warning = strikes.find(strike => strike.owner === boss &&
      strike.kind === (indirect ? 'directive-shell' : 'nave-beam'));
    assert.ok(warning && warning.at > game.run('sim.time'), `${scenario}: real advance warning`);
    const hasShot = game.run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)');
    const origin = { x: boss.x, z: boss.z };
    assert.equal(hasShot(origin, game.rig), true, `${scenario}: the rig starts exposed`);
    const hull = game.rig.hp;
    if (scenario !== 'exposed') {
      game.walk('up', .5, () => game.rig.z <= 11.1);
      assert.equal(hasShot(origin, game.rig), false, `${scenario}: the rig moves behind the ridge`);
      assert.ok(game.run('sim.time') < warning.at, 'The crossing comes before the warning resolves');
      if (!indirect) {
        const { along, across } = game.run('strike => combatHazardLocal(strike, sim.p)')(warning);
        assert.ok(Math.abs(along) <= warning.length && Math.abs(across) <= warning.r,
          'The screened rig is still in the beam footprint without its line-of-sight check');
      }
    }
    if (scenario === 'canceled') {
      boss.hp = .05;
      assert.equal(game.damage(boss), true);
      game.deaths();
      assert.ok(!strikes.includes(warning), 'A defeated boss cancels the pending warning');
    }
    const remaining = warning.at - game.run('sim.time') + (warning.travel ?? 0);
    game.wait(remaining + .2);
    assert.ok(!strikes.includes(warning), `${scenario}: the warning has settled`);
    assert.equal(game.rig.hp, hull - Number(scenario === 'exposed' || indirect),
      `${scenario}: only the exposed direct and lofted warnings hit`);
    assert.equal(game.progress('evade'), Number(scenario === 'screened'),
      `${scenario}: only breaking sight before a resolved direct strike counts`);
  }
});

for (const cover of ['sustained', 'flicker', 'initially hidden']) {
  test(`Disappearing Act: ${cover} warning cover beyond Surveyor sweep reach`, () => {
    const game = harness('narrows');
    game.stopSpawns();
    const exposedZ = 14.3, coveredZ = 13.8;
    game.place(11.6, cover === 'initially hidden' ? coveredZ : exposedZ);
    const boss = game.run(`() => {
      const profile = combatBossById.get('surveyor');
      if (combatEnterBoss(profile, () => false, 1) !== true) throw new Error('Surveyor did not enter');
      const boss = sim.enemies.find(enemy => enemy.bossId === 'surveyor');
      Object.assign(boss, { x: 2, z: 5.6, bossCycle: 0 });
      combatBossTell(boss);
      return boss;
    }`)();
    const strikes = game.run('sim.strikes');
    const warning = strikes.find(strike => strike.owner === boss && strike.kind === 'survey-sweep');
    const now = () => game.run('sim.time');
    assert.ok(warning?.shape === 'sweep' && warning.at > now(), 'A real direct cue is pending');
    const hasShot = game.run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)');
    const exposed = () => hasShot(warning, game.rig);
    const hull = game.rig.hp;
    assert.equal(exposed(), cover !== 'initially hidden', 'Sightline when the cue appears');

    game.wait(.2);
    if (cover === 'sustained') {
      game.walk('up', .5, () => !exposed());
    } else if (cover === 'flicker') {
      // Two sub-threshold breaks sum to more than 50ms but are not continuous.
      for (let i = 0; i < 2; i++) {
        game.place(11.6, coveredZ);
        assert.equal(exposed(), false);
        for (let tick = 0; tick < 2; tick++) {
          game.step();
          assert.equal(exposed(), false);
          assert.ok(now() < warning.at);
        }
        game.place(11.6, exposedZ);
        game.step();
        assert.equal(exposed(), true);
      }
    }
    if (cover !== 'flicker') {
      const coveredAt = now();
      while (now() - coveredAt < .05) {
        game.step();
        assert.equal(exposed(), false, 'Rock continuously blocks the cue origin');
        assert.ok(now() < warning.at, 'All qualifying cover is sampled before release');
      }
    }
    assert.equal(game.progress('evade'), 0, 'Do not credit a pending attack');

    assert.ok(game.until(3, () => {
      if (now() >= warning.at) {
        assert.ok(Math.hypot(game.rig.x - warning.x, game.rig.z - warning.z) >
          Math.hypot(warning.length, warning.r), 'No sweep pose can reach the rig, even without rock');
      }
      return !strikes.includes(warning);
    }), 'The sweep resolves naturally');
    assert.equal(game.rig.hp, hull);
    assert.equal(warning.hit, undefined);
    const expected = Number(cover === 'sustained');
    assert.equal(game.progress('evade'), expected, 'Only sustained cover entered after the cue counts');
    game.wait(.25);
    assert.equal(game.progress('evade'), expected, 'The resolved attack can award only once');
  });
}

test('Disappearing Act does not credit a screened Hydra link when its sibling hits', () => {
  const game = harness('narrows');
  game.stopSpawns();
  const start = { x: 8.25, z: 12.3 };
  game.place(start.x, start.z);
  const boss = game.run(`() => {
    const profile = combatBossById.get('hydra');
    if (combatEnterBoss(profile, () => false, 1) !== true) throw new Error('Hydra did not enter');
    const boss = sim.enemies.find(enemy => enemy.bossId === 'hydra');
    Object.assign(boss, { x: 2, z: 5.6, bossCycle: 1 });
    combatBossAux(boss, 'head', { x: 5.6, z: 8.6 });
    combatBossAux(boss, 'head', { x: 12.5, z: 14.5 });
    combatBossTell(boss);
    return boss;
  }`)();
  const strikes = game.run('sim.strikes');
  const links = strikes.filter(strike => strike.owner === boss && strike.kind === 'hydra-link');
  assert.equal(links.length, 2, 'A single cue creates two direct links');
  const [first, second] = links;
  const now = () => game.run('sim.time');
  const hasShot = game.run('(x, z) => combatHasShot(x, z, sim.p.x, sim.p.z)');
  const hull = game.rig.hp;
  assert.equal(hasShot(first.losX, first.losZ), true);
  game.walk('up', .5, () => game.rig.z <= 11.2);
  assert.ok(now() < first.at);
  assert.equal(hasShot(first.losX, first.losZ), false);
  const { along, across } = game.run('strike => combatHazardLocal(strike, sim.p)')(first);
  assert.ok(Math.abs(along) <= first.length && Math.abs(across) <= first.r,
    'The first link overlaps the rig but is screened by the ridge');
  assert.ok(game.until(2, () => !strikes.includes(first)));
  assert.equal(first.hit, undefined);
  assert.equal(game.progress('evade'), 0, 'The sibling link is still pending');
  assert.ok(strikes.includes(second) && !second.hit);
  game.walk('down', .3, () => game.rig.z >= start.z - .05);
  assert.equal(hasShot(second.losX, second.losZ), true);
  assert.ok(game.until(1, () => !strikes.includes(second)));
  assert.equal(second.hit, true);
  assert.equal(game.rig.hp, hull - 1);
  assert.equal(game.progress('evade'), 0, 'A damaging sibling disqualifies the grouped attack');
});

for (const coverTiming of ['before reach', 'after pass']) {
  test(`Disappearing Act: Surveyor sweep, break sight ${coverTiming}`, () => {
    const game = harness('narrows');
    game.stopSpawns();
    const late = coverTiming === 'after pass';
    // Both approaches start just beyond the first ridge's northern sightline.
    // The late approach is beyond the arm's reach, so it can let the arm pass
    // its bearing without taking a hit or relying on invulnerability.
    const from = late ? { x: 2, z: 5.6 } : { x: 5.6, z: 8.6 };
    game.place(...(late ? [11.6, 14.3] : [8.25, 12.3]));
    const boss = game.run(`position => {
      const profile = combatBossById.get('surveyor');
      if (combatEnterBoss(profile, () => false, 1) !== true) throw new Error('Surveyor did not enter');
      const boss = sim.enemies.find(enemy => enemy.bossId === 'surveyor');
      Object.assign(boss, position, { bossCycle: 0 });
      combatBossTell(boss);
      return boss;
    }`)(from);
    const strikes = game.run('sim.strikes');
    const warning = strikes.find(strike => strike.owner === boss && strike.kind === 'survey-sweep');
    assert.ok(warning && warning.shape === 'sweep' && warning.at > game.run('sim.time'));
    assert.ok(warning.turn < 0 && warning.travel > 0, 'The live arm sweeps toward lower bearings');
    const now = () => game.run('sim.time');
    const pose = game.run('strike => combatBossHazardPose(strike)');
    const local = game.run('(arm, rig) => combatHazardLocal(arm, rig)');
    const hasShot = game.run('(source, victim) => combatHasShot(source.x, source.z, victim.x, victim.z)');
    const exposed = () => hasShot(warning, game.rig);
    const inArm = () => {
      const { along, across } = local(pose(warning), game.rig);
      return along >= .8 && along <= warning.length && Math.abs(across) <= warning.r;
    };
    const bearing = Math.atan2(game.rig.z - warning.z, game.rig.x - warning.x);
    const hull = game.rig.hp;
    assert.equal(exposed(), true, 'The rig is exposed when warned');
    assert.ok(game.until(2, () => now() >= warning.at));
    assert.equal(exposed(), true, 'The rig remains exposed on the first live sweep frame');
    assert.equal(inArm(), false, 'The live sweep has started but has not reached the rig');
    assert.equal(game.rig.hp, hull);

    if (late) {
      assert.ok(Math.hypot(game.rig.x - warning.x, game.rig.z - warning.z) > warning.length);
      assert.ok(game.until(warning.travel, () => pose(warning).angle < bearing - .25),
        'Wait for the arm to pass the exposed rig’s bearing');
      assert.equal(exposed(), true);
    }
    game.walk('up', .5, () => !exposed());
    assert.ok(strikes.includes(warning) && now() < warning.at + warning.travel,
      'The rig crosses behind rock during the live sweep');
    assert.equal(inArm(), false, 'The arm has not touched the rig on the frame it enters cover');
    if (!late) {
      assert.ok(game.until(warning.travel, () => strikes.includes(warning) && inArm() && !exposed()),
        'A later live frame has arm overlap but intervening rock prevents the hit');
    }
    assert.ok(game.until(2, () => !strikes.includes(warning)), 'The sweep resolves');
    assert.equal(game.rig.hp, hull, 'The rig never takes hull damage');
    assert.equal(warning.hit, undefined, 'The sweep arm never lands a hit');
    game.wait(.25);
    assert.equal(game.progress('evade'), late ? 0 : 1, 'Only timely cover during a live sweep earns one credit');
  });
}
