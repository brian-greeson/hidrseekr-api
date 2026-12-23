import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
import { expect, test } from 'vitest';
import { Game, type Message } from '../src/game.js';
import { GameEvents } from '../src/alerts.js';
import { full } from '../src/geometry.js';

function setup() {
  const game = new Game(gameRules);
  game.sharing = true; // Exercise subsequent round positioning.
  const send = (role: 'host' | 'seeker', payload: Message, now = 0) =>
    game.accept(
      role,
      { type: 'input', sessionId: 'test', roundId: game.roundId, seq: game.next[role], payload },
      now,
    );
  const move = (role: 'host' | 'seeker', x: number, now: number) =>
    expect(send(role, { action: 'manual', point: [x, 0], ended: true }, now)).toBeUndefined();
  for (const role of ['host', 'seeker'] as const) {
    send(role, { action: 'source', source: 'Manual' });
    move(role, 0, 0);
  }
  const start = () => expect(send('host', { action: 'start' })).toBeUndefined();
  return { game, send, move, start };
}

test('creator sets whole minutes before first start only, including zero and multiple days', () => {
  const { game, send, move, start } = setup();
  expect(game.headStartMinutes).toBe(5);
  const set = (minutes: number) => send('host', { action: 'headStart', minutes });
  expect(send('seeker', { action: 'headStart', minutes: 0 })).toBe('unauthorized');
  for (const n of [-1, 0.5, Number.MAX_SAFE_INTEGER]) expect(set(n)).toBe('invalidPayload');
  expect(set(0)).toBeUndefined();
  expect(send('host', { action: 'start' })).toBe('tooClose');
  move('seeker', 15.01, 0);
  expect(set(3000)).toBeUndefined();
  expect(send('host', { action: 'start' })).toBe('tooFar');
  move('seeker', 15, 0);
  start();
  expect(game.headStart?.state.seconds).toBe(180000);
  expect(set(5)).toBe('unauthorized');
  send('host', { action: 'reset' });
  expect(game.headStart).toBeUndefined();
  expect(game.headStartMinutes).toBe(3000);
  expect(set(0)).toBe('unauthorized');
});

test('independent excursions, exact grace, continuous scoring and return', () => {
  const { game, send, move, start } = setup();
  start();
  move('seeker', 16, 0);
  move('seeker', 15, 4999);
  move('seeker', 16, 5000);
  game.tick(9999);
  expect(game.headStart?.state.violation).toBe(false);
  game.tick(10000);
  expect(game.headStart?.state).toMatchObject({ violation: true, seconds: 290 });
  move('host', 400, 16000);
  expect(game.engine.host).toEqual([400, 0]);
  expect(game.headStart?.state.center).toEqual([0, 0]);
  send('host', { action: 'pause' }, 17000);
  game.tick(27000);
  expect(game.questions.elapsedMs).toBe(27000);
  send('host', { action: 'continue' }, 27000);
  move('seeker', 15, 27000);
  expect(game.headStart?.state).toMatchObject({ violation: false, seconds: 290 });
  game.tick(317000);
  expect(game.headStart).toBeUndefined();
  expect(game.questions.elapsedMs).toBe(317000);
  expect(game.engine.zone).toBeUndefined();
  expect(game.engine.radius).toBe(full);
  game.tick(318000);
  expect(game.engine.radius).toBe(full);
});

test.each([295000, 297000])(
  'release wins during grace at %i and checks current proximity',
  (leave) => {
    const { game, move, start, send } = setup();
    start();
    const events = new GameEvents();
    events.change(game, false);
    expect(send('seeker', { action: 'ask', phase: 'chase', card: 'street' })).toBe(
      'invalidPayload',
    );
    expect(send('host', { action: 'phase', mode: 'Endgame' })).toBe('invalidPayload');
    expect(game.canFind).toBe(false);
    move('host', 50, leave);
    move('seeker', 17, leave);
    game.tick(301000);
    expect(game.engine.zone).toEqual([50, 0]);
    expect(game.canFind).toBe(true);
    expect(events.change(game, false)).toContain('released');
    expect(events.change(game, false)).toBeUndefined();
    expect(game.questions.elapsedMs).toBe(301000);
    game.status = 'complete';
    send('seeker', { action: 'nextRound' }, 301000);
    expect(send('host', { action: 'headStart', minutes: 0 }, 301000)).toBe('unauthorized');
    expect(game.headStartMinutes).toBe(5);
  },
);

test('resync sends the fixed start, never the moving hider, and Auto builds no trail', () => {
  const { game, start, send } = setup();
  start();
  send('host', { action: 'source', source: 'Auto' });
  game.tick(90000);
  expect(game.engine.separation).toBeGreaterThan(100);
  expect(game.engine.radius).toBe(full);
  const states: Message[] = [];
  game.publish(
    90000,
    'test',
    (r, m) => {
      if (r === 'seeker') states.push(m);
    },
    true,
  );
  expect(states).toHaveLength(1);
  expect(states[0]!.payload).toMatchObject({ headStart: { center: [0, 0], seconds: 210 } });
  expect(JSON.stringify(states)).not.toContain(JSON.stringify(game.engine.host));
});

test('retired pause actions do not freeze grace or scoring', () => {
  const { game, start, move, send } = setup();
  start();
  move('seeker', 30, 1000);
  send('host', { action: 'pause' }, 4000);
  move('host', 230, 9000);
  send('host', { action: 'continue' }, 10000);
  game.tick(11999);
  expect(game.headStart?.state.violation).toBe(true);
  game.tick(12000);
  expect(game.headStart?.state.violation).toBe(true);
  expect(game.engine.host).toEqual([230, 0]);
  expect(game.headStart?.state.seconds).toBe(294);
  expect(game.questions.elapsedMs).toBe(12000);
});

test('zero skips the timer and delayed release spends only the remainder in Chase', () => {
  const { game, send, move, start } = setup();
  send('host', { action: 'headStart', minutes: 0 });
  move('host', 200, 0);
  start();
  expect(game.headStart).toBeUndefined();
  game.tick(1000);
  const timed = setup();
  timed.start();
  timed.move('host', 200, 10);
  timed.game.tick(301000);
  expect(timed.game.engine.radius).toBeCloseTo(game.engine.radius, 7);
  expect(timed.game.questions.elapsedMs).toBe(301000);
  expect(
    timed.send('seeker', { action: 'ask', card: 'street', phase: 'chase' }, 301000),
  ).toBeUndefined();
});

test('waiting circle follows only the seeker GPS fix and freezes at start', () => {
  const game = new Game(gameRules);
  game.sharing = true; // Exercise subsequent round positioning.
  const send = (role: 'host' | 'seeker', payload: Message, now: number) =>
    expect(game.accept(role, {
      type: 'input', sessionId: 'test', roundId: 1, seq: game.next[role], payload,
    }, now)).toBeUndefined();
  const fix = (role: 'host' | 'seeker', longitude: number, now: number) =>
    send(role, {
      action: 'gps', coordinate: [0, longitude], capturedMs: now, ageMs: 0, accuracyM: 3, speedMps: 1,
    }, now);
  function seekerState(now: number) {
    let payload: Message = {};
    game.publish(now, 'test', (role, m) => {
      if (role === 'seeker') payload = m.payload as Message;
    }, true);
    return payload;
  }

  fix('host', 0, 0);
  expect(seekerState(0).waitingCircle).toBeUndefined();
  fix('seeker', 0.00005, 0);
  const initial = { center: game.engine.seeker, radiusM: 15 };
  expect(seekerState(0).waitingCircle).toEqual(initial);
  fix('host', -0.00004, 1000);
  expect(seekerState(1000).waitingCircle).toEqual(initial);
  fix('seeker', 0.00011, 1000);
  const center = [...game.engine.seeker];
  expect(center).not.toEqual(initial.center);
  expect(center).not.toEqual(game.engine.host);
  expect(seekerState(1000).waitingCircle).toEqual({ center, radiusM: 15 });
  send('host', { action: 'start' }, 1000);
  fix('host', -0.0002, 2000);
  fix('seeker', 0.00025, 2000);
  expect(seekerState(2000).headStart).toMatchObject({ center });
});
