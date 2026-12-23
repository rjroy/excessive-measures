const assert = require('node:assert/strict');
const test = require('node:test');
const { dt, harness } = require('./ice-shelf-harness.cjs');

function scrapyardGame() {
  const game = harness('scrapyard');
  const site = game.run('combatSites.scrapyard');
  assert.ok(site, 'The Scrapyard must be registered in combatSites');
  assert.equal(game.sim.site, site, 'resetCombat selects The Scrapyard');
  assert.ok(game.sim.scrapyard, 'The Scrapyard reset creates live cover state');
  return {
    ...game,
    hasShot: game.run('(a, b) => combatHasShot(a.x, a.z, b.x, b.z)'),
    rail: game.run('combatRail'),
    strike: game.run('combatScheduleStrike'),
  };
}

const start = { x: 0, z: 0 };
const farSide = { x: 5, z: 0 };
const crossingWall = [2, -2.5, 3, 2.5];
const remoteWall = [2, 5, 3, 7];

function placeCover(game, ...rectangles) {
  const { piles, walls } = game.sim.scrapyard;
  const covers = rectangles.map(rect => ({ bounds: [...rect], hp: 40, maxHp: 40 }));
  piles.splice(0, piles.length, ...covers);
  walls.splice(0, walls.length, ...covers.map(pile => pile.bounds));
  game.place(start);
  return covers;
}

function hasWall(game, pile) {
  return game.sim.scrapyard.walls.some(bounds =>
    bounds.length === pile.bounds.length && bounds.every((value, index) => value === pile.bounds[index]));
}

function rest(game, point) {
  return Object.assign(game.enemy('normal', point), { phase: 'rest', timer: Infinity, hp: 20, maxHP: 20 });
}

function autoRail(game) {
  game.combat.special = 0;
  game.step();
}

function layout(game) {
  return Array.from(game.sim.scrapyard.piles, pile => [Array.from(pile.bounds), pile.hp, pile.maxHp]);
}

for (const [name, hit, fire] of [
  ['Rail', 'rail-hit', 'length => combatRail(1, 0, length, 1)'],
  ['Cryo', 'frost-hit', 'length => combatCryoFan(0, 0, Math.PI / 2, length, 1)'],
  ['Splinter', 'shard-hit', 'length => combatSplinter({ x: 0, z: 0, angle: Math.PI / 2 }, 1, length)'],
]) {
  test(`${name} emits an impact at real cover, not at its open range limit`, () => {
    const game = scrapyardGame();
    const [pile] = placeCover(game, crossingWall);
    const impacts = game.run(`(() => {
      const hits = [];
      fx = (kind, x, z) => { if (kind === '${hit}') hits.push({ x, z }); };
      return hits;
    })()`);
    const shoot = game.run(fire);
    shoot(1);
    assert.equal(pile.hp, pile.maxHp);
    assert.equal(impacts.length, 0, 'An unobstructed endpoint is not a contact');
    shoot(5);
    assert.ok(pile.hp < pile.maxHp, 'The real wall intercepted the shot');
    assert.ok(impacts.some(({ x, z }) => Math.abs(x - crossingWall[0]) < .5 && Math.abs(z) < 1.5),
      'At least one impact is drawn at the intercepted wall face');
  });
}

test('Twin Cut emits a research impact at its clipped wall endpoint, not an open endpoint', () => {
  const game = scrapyardGame();
  const effects = game.run(`(() => {
    const draws = [];
    fx = (kind, x, z, _width, endX, endZ) => draws.push({ kind, x, z, endX, endZ });
    return draws;
  })()`);
  const cut = game.run("() => combatProtocolFire('shear', sim.p)");
  const [wall] = placeCover(game, [2, -2, 3, -.4]);
  game.rig.angle = Math.PI / 2;
  const target = rest(game, { x: 4, z: 1.15 });
  assert.ok(cut(), 'The exposed target triggers both blades');
  assert.ok(target.hp < target.maxHP, 'The open blade hits the target');
  assert.ok(wall.hp < wall.maxHp, 'The other blade damages real cover');

  const beams = effects.filter(({ kind }) => kind === 'research-beam');
  const blocked = beams.find(({ endX, endZ }) => Math.abs(endX - wall.bounds[0]) < .1 && endZ < 0);
  const open = beams.find(({ endX, endZ }) => endX > target.x && endZ > 0);
  assert.ok(blocked && open, 'One rendered blade stops at the wall while the other continues past its target');
  const impactAt = ({ endX, endZ }) => effects.some(({ kind, x, z }) =>
    kind === 'research-hit' && Math.hypot(x - endX, z - endZ) < .1);
  assert.equal(impactAt(open), false, 'An open blade range limit is not a contact');
  assert.ok(impactAt(blocked), 'The clipped blade emits an impact at the resolved endpoint');
});

test('the sixth field is a scrolling Scrapyard with plentiful cover and an open start', () => {
  const game = scrapyardGame();
  const { name, halfX, halfZ } = game.sim.site;
  assert.equal(name, 'The Scrapyard');
  assert.deepEqual([2 * halfX, 2 * halfZ], [120, 84]);
  assert.equal(game.run('combatScrolling()'), true);
  const { piles, walls } = game.sim.scrapyard;
  assert.ok(piles.length >= 8, 'The yard starts with many separate obstacles');
  assert.equal(walls.length, piles.length);
  const quadrants = new Set();
  for (const pile of piles) {
    const [left, top, right, bottom] = pile.bounds;
    assert.ok(left < right && top < bottom);
    assert.ok(pile.hp === pile.maxHp && pile.hp > 0);
    assert.ok(hasWall(game, pile), 'A fresh pile contributes live cover');
    quadrants.add(`${Math.sign(left + right)},${Math.sign(top + bottom)}`);
  }
  assert.ok(quadrants.size >= 3, 'Cover is distributed across the field');
  for (const [x, z] of [[3, 0], [-3, 0], [0, 3], [0, -3]]) {
    assert.equal(game.hasShot(game.rig, { x: game.rig.x + x, z: game.rig.z + z }), true,
      'The starting pocket is open in every cardinal direction');
  }
});

test('an intact pile blocks direct LOS, walking and a real dash', () => {
  const game = scrapyardGame();
  const [pile] = placeCover(game, crossingWall);
  const [left] = pile.bounds;
  assert.equal(game.hasShot(start, farSide), false);

  game.hold('right');
  game.wait(.8);
  game.hold(undefined);
  assert.ok(game.rig.x > .5 && game.rig.x < left, 'The rig walks up to the intact wall but not through it');

  game.place(start);
  game.dash('right');
  game.wait(.3);
  assert.ok(game.rig.x > .5 && game.rig.x < left, 'The stock dash also stops on the near side');
  assert.ok(pile.hp > 0 && hasWall(game, pile));
});

test('stock rail auto-fire prefers exposed enemies and targets a pile only to reach a hidden enemy', () => {
  const game = scrapyardGame();
  const [pile] = placeCover(game, crossingWall);
  game.run('kit = 1');
  autoRail(game);
  assert.equal(pile.hp, pile.maxHp, 'An empty wall is not an auto-fire target');
  assert.ok(game.combat.special <= 0, 'The delivery remains ready when no enemy is present');

  const hidden = rest(game, farSide);
  const exposed = rest(game, { x: 0, z: 6 });
  assert.equal(game.hasShot(start, hidden), false);
  assert.equal(game.hasShot(start, exposed), true);
  autoRail(game);
  assert.ok(exposed.hp < exposed.maxHP, 'The exposed enemy takes the delivery, even though it is farther away');
  assert.equal(hidden.hp, hidden.maxHP);
  assert.equal(pile.hp, pile.maxHp, 'The obscured enemy does not steal priority');

  game.sim.enemies.splice(game.sim.enemies.indexOf(exposed), 1);
  autoRail(game);
  assert.ok(pile.hp < pile.maxHp, 'A hidden enemy in range gives the gun a reason to shoot its cover');
  assert.equal(hidden.hp, hidden.maxHP, 'The obstructed delivery does not reach the enemy');
});

test('rail wears cover less than it hurts enemies, and a lethal blocked hit never bleeds through', () => {
  const game = scrapyardGame();
  const [pile] = placeCover(game, crossingWall);
  const hidden = rest(game, farSide);
  const damage = 1;
  game.rail(1, 0, 10, damage);
  const firstLoss = pile.maxHp - pile.hp;
  assert.ok(firstLoss > 0 && hasWall(game, pile));
  const beforeHeavy = pile.hp;
  game.rail(1, 0, 10, 3 * damage);
  assert.ok(beforeHeavy - pile.hp > firstLoss, 'The heavier shot spends more cover hull');
  assert.ok(hasWall(game, pile), 'Nonlethal hits keep the wall in place');
  assert.equal(hidden.hp, hidden.maxHP);

  const score = game.run('score'), defeated = game.combat.deployment.defeated;
  game.rail(1, 0, 10, pile.maxHp * 10);
  game.step();
  assert.ok(pile.hp <= 0 && !hasWall(game, pile), 'The lethal hit drops the live wall');
  assert.equal(hidden.hp, hidden.maxHP, 'The shot that destroys the pile was still blocked');
  assert.equal(game.run('score'), score, 'Destroying cover is not a credited kill');
  assert.equal(game.combat.deployment.defeated, defeated);

  assert.equal(game.hasShot(start, farSide), true, 'Subsequent LOS goes through the gap');
  game.rail(1, 0, 10, damage);
  const enemyLoss = hidden.maxHP - hidden.hp;
  assert.equal(enemyLoss, damage, 'The next direct shot reaches the exposed enemy for full damage');
  game.hold('right');
  assert.ok(game.until(.8, () => game.rig.x > pile.bounds[2]), 'Stock steering crosses the former wall');
  assert.ok(firstLoss < enemyLoss, 'The same rail damage spends less cover hull than enemy hull');
});

for (const { kind, x, landing } of [
  { kind: 'mortar', x: 1.25, landing: 'beside a pile' },
  { kind: 'mortar', x: 2.5, landing: 'on a pile' },
  { kind: 'notice', x: 1.25, landing: 'beside a pile' },
]) {
  test(`${kind} landing ${landing} wears nearby cover and deals full enemy damage`, () => {
    const game = scrapyardGame();
    const [near, remote] = placeCover(game, crossingWall, remoteWall);
    const enemy = rest(game, { x: 1.25, z: 1 });
    const damage = 3;
    const strike = game.strike(kind, x, 0, 2 * dt, 2, damage);
    assert.ok(strike, 'An actual explosion is scheduled at the test location');
    game.step();
    assert.equal(near.hp, near.maxHp, 'The warning does not damage the pile');
    assert.ok(game.until(.2, () => !game.sim.strikes.includes(strike)), 'Production ordnance resolves the strike');
    const enemyLoss = enemy.maxHP - enemy.hp;
    const coverLoss = near.maxHp - near.hp;
    assert.equal(enemyLoss, damage, 'The same explosion hits a nearby enemy for full damage');
    assert.ok(coverLoss > 0, 'The area hit reaches the pile without a direct shot');
    assert.equal(remote.hp, remote.maxHp, 'The blast does not damage a pile outside its radius');
    if (kind === 'mortar') {
      assert.ok(coverLoss < enemyLoss, 'Mortar spends less cover hull than enemy hull');
    } else {
      assert.equal(coverLoss, enemyLoss, 'An ordinary blast still deals full damage to cover');
    }
  });
}

test('a committed enemy charger erodes the pile it crashes into', () => {
  const game = scrapyardGame();
  const [pile] = placeCover(game, crossingWall);
  game.place(farSide);
  const charger = game.enemy('charger', { x: 1, z: 0 });
  Object.assign(charger, { phase: 'charge', timer: 1, angle: Math.PI / 2 });
  assert.equal(game.hasShot(charger, game.rig), false);

  const hull = game.rig.hp;
  assert.ok(game.until(.25, () => charger.phase === 'rest'), 'The committed charge collides with the pile');
  assert.ok(pile.hp < pile.maxHp, 'The enemy collision spends cover hull');
  assert.equal(game.rig.hp, hull, 'The rig behind the pile was not hit');
});

test('pile damage and a destroyed gap persist through a real wave offer, then reset fresh', () => {
  const game = scrapyardGame();
  const fresh = layout(game);
  const [gap, battered] = placeCover(game, crossingWall, remoteWall);
  game.rail(1, 0, 10, gap.maxHp * 10);
  // Fire along the second lane so both states are produced by ordinary impacts.
  game.place({ x: 0, z: 6 });
  game.rail(1, 0, 10, 2);
  assert.ok(gap.hp <= 0 && !hasWall(game, gap));
  assert.ok(battered.hp > 0 && battered.hp < battered.maxHp && hasWall(game, battered));
  const worn = layout(game);

  game.advance();
  assert.equal(game.combat.wave, 1);
  assert.deepEqual(layout(game), worn, 'Neither kind of damage is healed across the wave break');
  assert.equal(game.hasShot(start, farSide), true);
  assert.equal(game.hasShot({ x: 0, z: 6 }, { x: 5, z: 6 }), false);

  game.reset();
  assert.deepEqual(layout(game), fresh, 'A new deployment restores the authored yard in full');
  assert.equal(game.sim.scrapyard.walls.length, fresh.length);
});

test('leaving The Scrapyard does not carry piles into another field or change Narrows cover', () => {
  const game = scrapyardGame();
  placeCover(game, crossingWall);
  assert.equal(game.hasShot(start, farSide), false);
  for (const site of ['range', 'flats', 'ice', 'freight', 'narrows']) {
    game.reset(site);
    assert.ok(!game.sim.scrapyard, `${site} has no Scrapyard cover state`);
    assert.equal(game.hasShot(start, farSide), true, `${site} does not inherit the test wall`);
  }
  const wall = game.run('narrowsWalls[0]');
  const z = (wall.z1 + wall.z2) / 2;
  assert.equal(game.hasShot({ x: wall.x1 - 1, z }, { x: wall.x2 + 1, z }), false,
    'The Narrows still has its own permanent cover');
});

const rideWall = [9, -7, 14, -2];

function warnBoss(game, id, position) {
  return game.run(`(id, position) => {
    if (!combatEnterBoss(combatBossById.get(id), () => false, 0)) return null;
    const boss = Object.assign(sim.enemies.at(-1), position, { bossReady: Infinity });
    combatBossTell(boss);
    return boss;
  }`)(id, position);
}

function locomotivePass(cover) {
  const game = scrapyardGame();
  const [pile] = placeCover(game, ...(cover ? [rideWall] : []));
  game.place({ x: 8, z: -4.5 });
  game.rig.inv = Infinity;
  if (cover === 'weak') {
    pile.hp = .5;
    assert.ok(pile.hp > 0 && pile.hp < pile.maxHp && hasWall(game, pile), 'The worn pile still blocks the ride');
  }
  const initial = pile?.hp;
  const boss = warnBoss(game, 'locomotive', { x: 1, z: -4.5 });
  assert.ok(boss);
  const tracks = () => game.sim.strikes.filter(strike => strike.owner === boss && strike.kind === 'charge-track');
  assert.ok(tracks().length, 'The real Locomotive attack warns an outbound track');
  let previous = { x: boss.x, z: boss.z }, maxStep = 0, furthestX = boss.x, firstImpact;
  assert.ok(game.until(4, () => {
    maxStep = Math.max(maxStep, Math.hypot(boss.x - previous.x, boss.z - previous.z));
    furthestX = Math.max(furthestX, boss.x);
    previous = { x: boss.x, z: boss.z };
    if (pile && pile.hp < initial && !firstImpact) firstImpact = { ...previous, hp: pile.hp };
    return tracks().length === 0;
  }), 'The warned ride and any return finish or cancel');
  return { boss, pile, maxStep, furthestX, firstImpact };
}

test('a Locomotive return cannot jump to the outbound endpoint after breaching a pile', () => {
  const open = locomotivePass();
  assert.ok(open.furthestX > rideWall[0] && open.boss.x < open.furthestX - 3,
    'Without the pile the real outbound ride and its return both move the boss');
  const breached = locomotivePass('weak');
  assert.ok(breached.firstImpact?.x < rideWall[0] && breached.pile.hp <= 0,
    'The outgoing ride stops at the near face even though the impact destroys it');
  assert.ok(breached.maxStep <= open.maxStep + .1,
    `The return must start from the actual boss position, not snap ${breached.maxStep.toFixed(2)} units`);
});

test('an unreachable Locomotive return does not hit the same intact pile twice', () => {
  const blocked = locomotivePass('intact');
  assert.ok(blocked.firstImpact && blocked.firstImpact.hp > 0, 'One outbound crash wears the intact pile');
  assert.ok(blocked.furthestX < rideWall[0], 'The body stays on the near side');
  assert.equal(blocked.pile.hp, blocked.firstImpact.hp, 'A return cannot launch from behind that live pile');
});

test('Flywheel wear respects the open sector of the real shock ring', () => {
  const game = scrapyardGame();
  const [gap, struck] = placeCover(game, rideWall, [0, -4.75, .75, -4.25]);
  game.place({ x: 3.5, z: -7.15 });
  const boss = warnBoss(game, 'flywheel', { x: 1, z: -7.15 });
  const ring = game.sim.strikes.find(strike => strike.owner === boss && strike.kind === 'flywheel');
  assert.ok(ring);
  const local = game.run('combatHazardLocal');
  const [left, top, right, bottom] = gap.bounds;
  for (const x of [left, right]) for (const z of [top, bottom]) {
    const { along, across } = local(ring, { x, z });
    assert.ok(Math.abs(Math.atan2(across, along)) < ring.gap, 'Every corner is inside the open sector');
  }
  assert.ok(Math.hypot(left - ring.x, (top + bottom) / 2 - ring.z) < ring.r,
    'The gap pile would be in reach of a full disk');
  assert.ok(game.until(4, () => !game.sim.strikes.includes(ring)), 'The shock ring completes its sweep');
  assert.ok(struck.hp < struck.maxHp, 'A pile meeting the live arc wears');
  assert.equal(gap.hp, gap.maxHp, 'The empty sector does not strike its pile');
});

test('a Shear cut centered inside a pile cannot wear cover without a visible span', () => {
  const game = scrapyardGame();
  const [pile] = placeCover(game, rideWall);
  game.place({ x: 11, z: -9.8 });
  const boss = warnBoss(game, 'shear', { x: 4, z: -9.8 });
  const cuts = () => game.sim.strikes.filter(strike => strike.owner === boss && strike.kind === 'shear');
  assert.ok(cuts().some(cut => game.hasShot(cut, cut)), 'The primary cut has open ground');
  const secondaryCenter = { x: 11, z: -4.5 };
  assert.equal(game.hasShot(secondaryCenter, secondaryCenter), false, 'The secondary center is inside solid cover');
  const hull = game.rig.hp;
  assert.ok(game.until(3, () => !cuts().length));
  assert.ok(game.rig.hp < hull, 'The visible primary cut hits the rig');
  assert.equal(pile.hp, pile.maxHp, 'The covered secondary cut contributes no wear');
});

test('Twin Cut wears the pile that clips one blade while the sister blade hits', () => {
  const game = scrapyardGame();
  const [pile] = placeCover(game, [2, -1.6, 3, -.7]);
  const hidden = rest(game, { x: 5, z: -1.15 });
  const exposed = rest(game, { x: 4, z: 1.15 });
  game.run(`
    activeProtocol = 'shear';
    sim.p.angle = Math.PI / 2;
    const twinRays = [];
    fx = (kind, x, z, size, endX) => {
      if (kind === 'research-beam') twinRays.push({ z, endX });
    };
  `);
  game.step();
  const clipped = game.run('twinRays.find(ray => ray.z < 0)');
  assert.ok(clipped && Math.abs(clipped.endX - pile.bounds[0]) < .05, 'One visible blade ends at the pile face');
  assert.ok(exposed.hp < exposed.maxHP, 'The clear blade hits its target');
  assert.equal(hidden.hp, hidden.maxHP, 'The clipped blade cannot hit through the wall');
  assert.ok(pile.hp < pile.maxHp, 'The clipped blade wears the pile that blocked it');
});

test('Gravity Implosion wears an overlapping pile when the marked enemy dies', () => {
  const game = scrapyardGame();
  const [near, distant] = placeCover(game, crossingWall, remoteWall);
  const source = rest(game, { x: 1.2, z: 0 });
  const bystander = rest(game, { x: 1.2, z: 1.5 });
  game.run(`enemy => {
    reactionMode = () => 'implosion';
    combatMark(enemy, false, 1);
    combatDamage(enemy, enemy.hp);
  }`)(source);
  game.step();
  assert.ok(!game.sim.enemies.includes(source) && bystander.hp < bystander.maxHP,
    'The real death reaction damages a nearby enemy');
  assert.ok(near.hp < near.maxHp, 'The same implosion spends nearby cover hull');
  assert.equal(distant.hp, distant.maxHp);
});

test('Fallout wears nearby cover when its attached explosive resolves', () => {
  const game = scrapyardGame();
  const [near, distant] = placeCover(game, crossingWall, remoteWall);
  const host = rest(game, { x: 1.2, z: 0 });
  const bystander = rest(game, { x: 1.2, z: 1.5 });
  game.run("activeProtocol = 'fallout'");
  game.step();
  const fallout = game.sim.strikes.find(strike => strike.kind === 'fallout' && strike.host === host);
  assert.ok(fallout, 'The Fallout protocol arms its real delayed attack');
  assert.equal(near.hp, near.maxHp, 'The fuse does not wear the pile early');
  assert.ok(game.until(2, () => !game.sim.strikes.includes(fallout)));
  assert.ok(bystander.hp < bystander.maxHP && bystander.acidUntil > game.sim.time,
    'The detonation damages and corrodes a nearby enemy');
  assert.ok(near.hp < near.maxHp, 'The detonation also wears nearby cover');
  assert.equal(distant.hp, distant.maxHp);
});

test('Undertow wears piles in its damage core, not in the wider force field', () => {
  const game = scrapyardGame();
  const [forceOnly, inCore] = placeCover(game, rideWall, [5.1, -3.25, 5.9, -2.8]);
  forceOnly.hp = forceOnly.maxHp = 5;
  game.place({ x: 7.3, z: -4.5 });
  const boss = warnBoss(game, 'undertow', { x: 1, z: -4.5 });
  const tide = game.sim.strikes.find(strike => strike.owner === boss && strike.kind === 'pressure-tide');
  assert.ok(tide);
  const faceDistance = forceOnly.bounds[0] - tide.x;
  assert.ok(faceDistance > tide.core && faceDistance < tide.r, 'The reproduced pile touches only the force field');
  const hull = game.rig.hp;
  assert.ok(game.until(4, () => !game.sim.strikes.includes(tide)), 'The pressure tide finishes');
  assert.ok(game.rig.hp < hull, 'The damaging core hits the rig');
  assert.ok(inCore.hp < inCore.maxHp, 'Cover inside the core takes wear');
  assert.equal(forceOnly.hp, forceOnly.maxHp, 'The wider force field does not spend cover hull');
});

test('Event Horizon wears only cover swept by the moving damage core', () => {
  const game = scrapyardGame();
  const [forceOnly, inCore] = placeCover(game, [6.24, -2.66, 6.56, -2.34], [7.84, -5.46, 8.16, -5.14]);
  game.place({ x: 7.3, z: -4.5 });
  const boss = warnBoss(game, 'event-horizon', { x: 1, z: -4.5 });
  const drift = game.sim.strikes.find(strike => strike.owner === boss && strike.kind === 'singularity');
  assert.ok(drift?.shape === 'drift');
  const dx = drift.endX - drift.x, dz = drift.endZ - drift.z;
  function distanceToPath({ bounds: [left, top, right, bottom] }) {
    const x = (left + right) / 2 - drift.x, z = (top + bottom) / 2 - drift.z;
    const at = Math.max(0, Math.min(1, (x * dx + z * dz) / (dx * dx + dz * dz)));
    return Math.hypot(x - dx * at, z - dz * at);
  }
  const inset = Math.hypot(forceOnly.bounds[2] - forceOnly.bounds[0], forceOnly.bounds[3] - forceOnly.bounds[1]) / 2;
  assert.ok(distanceToPath(forceOnly) - inset > drift.core && distanceToPath(forceOnly) < drift.r,
    'The force-only pile stays clear of the damage core for the entire drift');
  assert.ok(distanceToPath(inCore) < drift.core, 'The drifting core passes over the control pile');
  assert.ok(game.until(5, () => !game.sim.strikes.includes(drift)), 'The singularity finishes its drift');
  assert.ok(inCore.hp < inCore.maxHp, 'The live core collision wears cover');
  assert.equal(forceOnly.hp, forceOnly.maxHp, 'The near miss does not wear cover');
});

test('the Architect wears a pile that clips a visible secondary span even when both end rays are clear', () => {
  const game = scrapyardGame();
  const [pile] = placeCover(game, rideWall);
  game.place({ x: 11.5, z: -1.05 });
  const boss = warnBoss(game, 'architect', { x: 5, z: -1.05 });
  const cuts = game.sim.strikes.filter(strike => strike.owner === boss && strike.kind === 'crush');
  assert.equal(cuts.length, 2, 'The Architect commits both authored cuts');
  const [primary, secondary] = cuts.sort((a, b) => a.at - b.at);
  const source = game.run('combatStripSource')(secondary, secondary, false);
  const endAt = game.run('combatBossEnd');
  const { length } = secondary;
  for (const at of [-length, length]) {
    assert.equal(game.hasShot(source, endAt(secondary, at)), true, 'An original endpoint ray misses the pile');
  }
  const spans = [];
  game.run('combatStripSpans')(secondary, source, -length, length, (lo, hi) => {
    spans.push([endAt(secondary, lo).x, endAt(secondary, hi).x]);
    return false;
  });
  assert.ok(spans.some(([left, right]) => left < pile.bounds[0] && Math.abs(right - pile.bounds[0]) < .05),
    'The actual visible span ends at the near pile face');

  game.sim.strikes.splice(game.sim.strikes.indexOf(primary), 1);
  assert.ok(game.until(3, () => !game.sim.strikes.includes(secondary)), 'The isolated secondary cut resolves');
  assert.ok(pile.hp < pile.maxHp, 'The live contact wears the pile even though the original end rays are clear');
});
