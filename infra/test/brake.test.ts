import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, RULES, type Ports, type Saved, type State } from '../brake/brake';

function fake(start: Date = new Date('2026-12-10T10:00:00Z')) {
  let now = start;
  const calls: string[] = [];
  let state: State | null = null;
  let limits: Saved = { defaultRoute: { rate: 10, burst: 20 }, connectRoute: null, timerReserved: null };
  const ports: Ports = {
    getLimits: async () => JSON.parse(JSON.stringify(limits)),
    setDefaultRoute: async (l) => { limits.defaultRoute = l; calls.push(`default ${l.rate}/${l.burst}`); },
    setConnectRoute: async (l) => { limits.connectRoute = l; calls.push(`connect ${l ? `${l.rate}/${l.burst}` : 'none'}`); },
    setTimerReserved: async (n) => { limits.timerReserved = n; calls.push(`timer ${n}`); },
    loadState: async () => (state ? JSON.parse(JSON.stringify(state)) : null),
    saveState: async (s) => { state = JSON.parse(JSON.stringify(s)); },
    setSwitchOffLevel: async (a, b) => { calls.push(`level ${a}->${b}`); },
    email: async (subject) => { calls.push(`email ${subject}`); },
    now: () => now,
  };
  return { ports, calls, limits: () => limits, state: () => state, advance: (min: number) => { now = new Date(now.getTime() + min * 60000); }, setNow: (d: Date) => { now = d; } };
}

test('budget alert: stage 1 refuses new connections only, and emails', async () => {
  const f = fake();
  const r = await run({ action: 'budget' }, f.ports);
  assert.equal(r.state.stage, 1);
  assert.deepEqual(f.limits().connectRoute, { rate: 0, burst: 0 });
  assert.deepEqual(f.limits().defaultRoute, { rate: 10, burst: 20 });
  assert.equal(f.limits().timerReserved, null);
  assert.ok(f.calls.some((c) => c.startsWith('email Market Master paused (stage 1)')));
});

test('after 2 hours the next tick moves to stage 2: API at 0 and timers stopped', async () => {
  const f = fake();
  await run({ action: 'budget' }, f.ports);
  f.advance(RULES.stage1Minutes - 1);
  assert.equal((await run({ action: 'tick' }, f.ports)).state.stage, 1);
  f.advance(2);
  const r = await run({ action: 'tick' }, f.ports);
  assert.equal(r.state.stage, 2);
  assert.deepEqual(f.limits().defaultRoute, { rate: 0, burst: 0 });
  assert.equal(f.limits().timerReserved, 0);
});

test('a second alert while paused does not overwrite the saved limits', async () => {
  const f = fake();
  await run({ action: 'budget' }, f.ports);
  await run({ action: 'budget' }, f.ports);
  const r = await run({ action: 'restore' }, f.ports);
  assert.deepEqual(f.limits().defaultRoute, { rate: 10, burst: 20 });
  assert.equal(r.state.paused, false);
});

test('restore puts everything back and raises the switch-off level by $25, up to $100', async () => {
  const f = fake();
  await run({ action: 'budget' }, f.ports);
  f.advance(200); await run({ action: 'tick' }, f.ports);
  const r = await run({ action: 'restore', by: 'owner' }, f.ports);
  assert.deepEqual(f.limits(), { defaultRoute: { rate: 10, burst: 20 }, connectRoute: null, timerReserved: null });
  assert.equal(r.state.level, 75);
  assert.ok(f.calls.includes('level 50->75'));
  await run({ action: 'budget' }, f.ports); await run({ action: 'restore' }, f.ports);
  await run({ action: 'budget' }, f.ports); const last = await run({ action: 'restore' }, f.ports);
  assert.equal(last.state.level, 100);
});

test('a manual pause and restore leaves the level alone', async () => {
  const f = fake();
  await run({ action: 'pause', immediate: true, by: 'owner' }, f.ports);
  assert.equal(f.limits().timerReserved, 0);
  const r = await run({ action: 'restore' }, f.ports);
  assert.equal(r.state.level, 50);
});

test('tick re-applies the limits if a deploy put them back', async () => {
  const f = fake();
  await run({ action: 'budget' }, f.ports);
  f.limits().connectRoute = null; // as a redeploy would
  await run({ action: 'tick' }, f.ports);
  assert.deepEqual(f.limits().connectRoute, { rate: 0, burst: 0 });
});

test('a new month puts the switch-off level back to $50', async () => {
  const f = fake();
  await run({ action: 'budget' }, f.ports); await run({ action: 'restore' }, f.ports);
  assert.equal(f.state()!.level, 75);
  f.setNow(new Date('2027-01-02T00:00:00Z'));
  const r = await run({ action: 'status' }, f.ports);
  assert.equal(r.state.level, 50);
  assert.ok(f.calls.includes('level 75->50'));
});
