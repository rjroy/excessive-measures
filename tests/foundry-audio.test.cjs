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
  section('const foundryBays', 'const foundryInBox'),
  section('const foundryWarningSounds', 'let previousDrawState'),
].join('\n'));

function harness() {
  const sounds = [];
  const sim = { time: 0 };
  const context = vm.createContext({
    sim, state: 'playing', fieldOffer: null, _muted: false, _audio: { state: 'running' },
    sound: (...args) => sounds.push(args),
  });
  rules.runInContext(context);
  sim.foundry = vm.runInContext('foundryLayout()', context);
  const update = vm.runInContext('updateFoundryAudio', context);
  update(); // Observe the idle layout before driving warning transitions.
  return {
    foundry: sim.foundry, sounds,
    warningSeconds: vm.runInContext(`({
      press: foundryPressTiming.warn, pour: foundryPourTiming.warn, power: foundryPowerTiming.warn,
    })`, context),
    frame(time = sim.time + 1 / 60) {
      sim.time = time;
      update();
    },
  };
}

function firstFrameSounds(...warnings) {
  const audio = harness();
  const { lines: [line], power } = audio.foundry;
  const machines = { press: line.press, pour: line.pour, power };
  for (const warning of warnings) machines[warning].phase = 'warn';
  audio.frame();
  return audio.sounds;
}

for (const danger of ['press', 'pour']) {
  test(`a simultaneous power warning does not overwrite the ${danger} damage cue`, () => {
    const damageOnly = firstFrameSounds(danger);
    const powerOnly = firstFrameSounds('power');
    assert.equal(damageOnly.length, 1, `The isolated ${danger} warning emits one cue`);
    assert.equal(powerOnly.length, 1, 'The isolated power warning emits one cue');
    assert.notDeepEqual(damageOnly, powerOnly, 'The isolated cues must be distinguishable');
    assert.deepEqual(firstFrameSounds(danger, 'power'), damageOnly,
      `The simultaneous frame must emit the same cue as the isolated ${danger} warning`);
  });

  test(`a power cue 125 ms earlier cannot swallow the ${danger} damage cue`, () => {
    const powerOnly = firstFrameSounds('power');
    const damageOnly = firstFrameSounds(danger);
    const audio = harness();
    const { lines: [line], power } = audio.foundry;
    const machine = line[danger];
    const warningAt = 1.500, powerAt = 1.375, fps = 120;
    const warningFrames = Math.ceil(audio.warningSeconds[danger] * fps - 1e-8);

    power.phase = 'warn';
    audio.frame(powerAt);
    assert.deepEqual(audio.sounds, powerOnly, 'The earlier power warning has already sounded');

    machine.phase = 'warn';
    let audibleAt;
    for (let i = 0; i < warningFrames; i++) {
      const now = warningAt + i / fps;
      if (now >= powerAt + audio.warningSeconds.power) power.phase = 'overdrive';
      audio.frame(now);
      if (audio.sounds.length > powerOnly.length) audibleAt ??= now;
    }
    // At 120 Hz the press becomes active at 2.125 s with the current field timings.
    machine.phase = 'active';
    audio.frame(warningAt + warningFrames / fps);
    assert.deepEqual(audio.sounds, [...powerOnly, ...damageOnly],
      `The ${danger} cue must sound once even after a nearby power warning`);
    assert.ok(audibleAt <= warningAt + audio.warningSeconds[danger] / 2,
      `The ${danger} cue must sound in the first half of the warning, not at impact (heard at ${audibleAt})`);
  });
}

test('one shared press emits one cue per warning, not a cue every render frame', () => {
  const audio = harness();
  const { lines } = audio.foundry;
  const { press } = lines[0];
  assert.ok(lines.filter(line => line.press === press).length > 1, 'The layout has multiple feeds for this press');

  press.phase = 'warn';
  audio.frame();
  const first = audio.sounds[0];
  assert.equal(audio.sounds.length, 1, 'Both feeds refer to a single warned press');
  // Hold the input phase at the audio boundary long enough that a cooldown
  // alone would not mask a per-frame repeat.
  for (let i = 0; i < 60; i++) audio.frame();
  assert.deepEqual(audio.sounds, [first], 'A continuing warning must stay silent after its onset');

  press.phase = 'idle';
  audio.frame();
  assert.deepEqual(audio.sounds, [first]);
  press.phase = 'warn';
  audio.frame();
  assert.deepEqual(audio.sounds, [first, first], 'A later warning from the same press must emit again');
});
