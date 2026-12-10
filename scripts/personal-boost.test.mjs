import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'vitest';
import { loadShippedCarPhysics } from './shipped-car-physics.mjs';
import { patchPersonalBoost } from './patch-car-soccer-boost.mjs';
import { createPersonalBoostShortcut, setPersonalCarBoost, applyPersonalBoostCommand, setLocalPersonalBoostMode } from './personal-boost.mjs';

const neutral = { throttle: 0, steer: 0, pitch: 0, yaw: 0, roll: 0, jump: false, boost: false, handbrake: false };
const { Physics, P, U } = await loadShippedCarPhysics({ personalBoost: true });
const boostAt = (sim, car) => sim.state[P.CARS + car * 51 + U.BOOST];
const useBoost = (sim, car) => sim.setControls(car, { ...neutral, boost: true });
async function arena(modes, unlimited = false) {
  const sim = new Physics(); await sim.init();
  sim.configureNetworkCars(modes.map((_, i) => i % 2));
  sim.setUnlimitedBoost(unlimited);
  const snapshot = sim.captureNetwork();
  for (let car = 0; car < modes.length; car++) {
    snapshot[21 + car * 81] = -1500 + car * 1000;
    snapshot[22 + car * 81] = 0;
    snapshot[23 + car * 81] = 1000;
  }
  sim.restoreNetwork(snapshot);
  sim.gaPersonalBoostForCar = car => modes[car];
  return sim;
}

test('half usage and unlimited apply to individual cars; bots and other players drain normally', async () => {
  const sim = await arena(['normal', 'half', 'unlimited', 'normal']);
  const initial = Array.from({ length: 4 }, (_, car) => boostAt(sim, car));
  for (let car = 0; car < 4; car++) useBoost(sim, car);
  sim.step(60);
  assert.ok(Math.abs((initial[0] - boostAt(sim, 0)) - 2 * (initial[1] - boostAt(sim, 1))) < .002,
    JSON.stringify({initial, after: [0, 1, 2, 3].map(car => boostAt(sim, car))}));
  assert.equal(boostAt(sim, 2), 100);
  assert.ok(Math.abs(boostAt(sim, 0) - boostAt(sim, 3)) < .002);
  for (let car = 0; car < 4; car++) setPersonalCarBoost(sim, car, .2, P, U);
  sim.step(4);
  assert.equal(boostAt(sim, 0), 0);
  assert.equal(boostAt(sim, 1), 0, 'Half usage must eventually reach zero');
  assert.equal(boostAt(sim, 2), 100);
  assert.equal(boostAt(sim, 3), 0);
}, 20000);

test('changing modes and replacing cars does not leak a buff into another slot', async () => {
  const modes = ['unlimited', 'normal'];
  const sim = await arena(modes);
  useBoost(sim, 0); useBoost(sim, 1); sim.step(20);
  modes[0] = 'normal'; modes[1] = 'half';
  sim.configureNetworkCars([1, 0]); sim.setUnlimitedBoost(false);
  useBoost(sim, 0); useBoost(sim, 1);
  const before = [boostAt(sim, 0), boostAt(sim, 1)]; sim.step(24);
  assert.ok(Math.abs((before[0] - boostAt(sim, 0)) - 2 * (before[1] - boostAt(sim, 1))) < .002);
}, 20000);

test('custom maps support half consumption while preserving the map default for unaffected cars', async () => {
  const sim = new Physics(); await sim.init();
  sim.createCustomArena(); sim.addCar(0); sim.spawnCustomCar([0, 0, 1000], 0);
  sim.setUnlimitedBoost(true); sim.gaPersonalBoostForCar = () => 'half';
  useBoost(sim, 0); sim.step(120);
  assert.ok(Math.abs(boostAt(sim, 0) - (100 - 100 / 6)) < .003);
  assert.equal(sim.module.HEAPU8[48192], 1, 'Map default is restored after every physics tick');
  const modes = ['half', 'normal'];
  const warmup = await arena(modes, true);
  useBoost(warmup, 0); useBoost(warmup, 1); warmup.step(60);
  assert.ok(boostAt(warmup, 0) < 95);
  assert.equal(boostAt(warmup, 1), 100);
}, 20000);

test('idle half mode grants no fuel and normal native behavior is unchanged', async () => {
  const sim = await arena(['half', 'normal']);
  const before = [boostAt(sim, 0), boostAt(sim, 1)]; sim.step(12);
  assert.equal(boostAt(sim, 0), before[0]); assert.equal(boostAt(sim, 1), before[1]);
}, 20000);

const original = readFileSync(new URL('../public/car-soccer/assets/main-Ds67--rX.js', import.meta.url), 'utf8');
const patched = patchPersonalBoost(original);
function section(start, end) {
  const a = patched.indexOf(start), b = patched.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a);
  return patched.slice(a, b);
}
const protocol = runInNewContext(`
  const PERSONAL_BOOST_MODES=['normal','half','unlimited'];
  const validPersonalBoostMode=mode=>PERSONAL_BOOST_MODES.includes(mode);
  const Mn=14,Dn=192,Fc=['kickoff','playing','goal','ended'],Gc=['warmup','match','results'],Tc=['normal','forfeit','left'];
  const Me=()=>({error:null}),Pn=String,Mc=String,Ur=['game-car','flat-car'];
  const Tn=()=>({points:0,goals:0,saves:0,shots:0});
  ${section('function Cu(n){', 'class mi extends Error')}
  ({validate:Cu,encode:Eu,decode:wu})
`, { Float32Array });

test('multiplayer requests cannot choose a recipient; only the requesting human gets the mode', () => {
  const session = { peer: { host: true }, members: (1 << 0) | (1 << 1) | (1 << 8), gaPersonalBoostModes: Array(14).fill('normal'), broadcast() {} };
  const command = protocol.validate({ type: 'personal-boost', mode: 'unlimited', slot: 0, car: 8 });
  assert.equal(command.slot, undefined); assert.equal(command.car, undefined);
  applyPersonalBoostCommand(session, command, 1);
  assert.equal(session.gaPersonalBoostModes[1], 'unlimited');
  assert.equal(session.gaPersonalBoostModes[0], 'normal');
  applyPersonalBoostCommand(session, command, 8);
  applyPersonalBoostCommand(session, command, 2);
  assert.equal(session.gaPersonalBoostModes[8], 'normal');
  assert.equal(session.gaPersonalBoostModes[2], 'normal');
  assert.throws(() => protocol.validate({ type: 'personal-boost', mode: 'bad' }));
});

test('the patched guest-to-host command route applies a guest choice only to that guest', () => {
  const Session = runInNewContext(`${section('class ap{', 'const DA=')};ap`, { applyPersonalBoostCommand });
  const host = Object.create(Session.prototype);
  host.peer = { host: true };
  host.members = 3;
  host.gaPersonalBoostModes = Array(14).fill('normal');
  let broadcasts = 0;
  host.broadcast = () => broadcasts++;
  const guest = { slot: 1, gaPersonalBoostModes: Array(14).fill('normal'), peer: {
    host: false,
    control: command => host.command(protocol.validate(command), 1),
  } };
  setLocalPersonalBoostMode(guest, 'unlimited');
  assert.equal(host.gaPersonalBoostModes[1], 'unlimited');
  assert.equal(host.gaPersonalBoostModes[0], 'normal');
  assert.ok(host.gaPersonalBoostModes.slice(8).every(mode => mode === 'normal'));
  setLocalPersonalBoostMode(guest, 'normal');
  assert.equal(host.gaPersonalBoostModes[1], 'normal');
  assert.equal(broadcasts, 2);
});

test('authoritative multiplayer snapshots carry per-car modes and reject invalid mode values', async () => {
  const sim = await arena(['normal', 'normal']);
  const state = { phase: 'playing', blueScore: 0, orangeScore: 0, remainingSeconds: 300, overtime: false, overtimeSeconds: 0, countdown: 0, winner: null, scorer: null };
  const meta = { stage: 'match', matchId: 1, outcome: 'normal', stats: [{ points: 0, goals: 0, saves: 0, shots: 0 }, { points: 0, goals: 0, saves: 0, shots: 0 }], ready: 0, votes: 0, goalTicks: 0, carSeats: [1, 8], carTeams: [0, 1], teams: [-1, 0, -1, -1, -1, -1, -1, -1, 1], personalBoostModes: Array(14).fill('normal') };
  meta.personalBoostModes[1] = 'half';
  const packet = new Float32Array(protocol.encode(1, 0, 1, state, [neutral, neutral], sim.captureNetwork(), meta));
  const decoded = protocol.decode(packet);
  assert.equal(decoded.meta.personalBoostModes[0], 'half');
  assert.equal(decoded.meta.personalBoostModes[1], 'normal');
  packet[170] = 3; assert.throws(() => protocol.decode(packet));
}, 20000);

test('hidden shortcut ignores chat, input, modifiers, key repeats, and stale sequences', () => {
  let opened = 0, time = 0;
  const shortcut = createPersonalBoostShortcut(() => opened++);
  const type = (text, extra = {}) => {
    for (const key of text) shortcut({ key, timeStamp: time += 100, preventDefault() {}, stopImmediatePropagation() {}, ...extra });
  };
  type('boost'); assert.equal(opened, 1);
  type('BOOST'); assert.equal(opened, 2);
  type('boost', { target: { closest: () => ({}) } });
  type('boost', { ctrlKey: true }); type('boost', { repeat: true });
  type('boo'); time += 2000; type('st'); assert.equal(opened, 2);
  type('boost'); assert.equal(opened, 3);
});

test('physics ABI changes stop packaging', () => {
  assert.throws(() => patchPersonalBoost(original.replace('function F(){return x(`', 'function F(){return x(`x')), /updated physics/);
});
