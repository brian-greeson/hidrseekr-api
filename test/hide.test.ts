import { Islands, coveredCells } from '../src/islands.js';
import { Detector } from '../src/engine.js';
import { expect, test } from 'vitest';
import { Game, type Message } from '../src/game.js';
import { full, foot, insideOutline } from '../src/geometry.js';
import { validHide } from '../src/hide.js';

const rules = {
  share: false,
  initial: 10,
  final: 10,
  minutes: {
    short: 1,
    long: 5,
    direction: 5,
    street: 5,
    business: 5,
    selfie: 5,
    random: 5,
    feet: 5,
  },
};

function round(share = false, headStart = 0) {
  const game = new Game({ ...rules, share });
  const g = game.engine;
  const q = game.questions;
  const send = (role: 'host' | 'seeker', payload: object, now = 0) =>
    game.accept(
      role,
      {
        type: 'input',
        sessionId: 'test',
        roundId: game.roundId,
        seq: game.next[role],
        payload,
      },
      now,
    );
  const ask = (now: number, card = 'short') => {
    expect(send('seeker', { action: 'ask', phase: g.phase, card }, now)).toBeUndefined();
    return q.open!.id;
  };
  const state = (now: number) => {
    const frames: Record<string, Message> = {};
    game.publish(
      now,
      'test',
      (role, frame) => {
        if (frame.type === 'state') frames[role] = frame.payload as Message;
      },
      true,
    );
    return { h: frames.host!, s: frames.seeker! };
  };
  for (const role of ['host', 'seeker'] as const)
    expect(send(role, { action: 'source', source: 'Manual' })).toBeUndefined();
  if (headStart) send('seeker', { action: 'manual', point: g.host, ended: true });
  send('host', { action: 'headStart', minutes: headStart });
  expect(send('host', { action: 'start' })).toBeUndefined();
  return { game, g, q, ask, send, state };
}

test('creation requires all eight valid durations and independent speeds', () => {
  expect(validHide(rules)).toBe(true);
  expect(validHide({ ...rules, final: 150 })).toBe(true);
  for (const value of [
    null,
    {},
    { ...rules, minutes: {} },
    { ...rules, initial: -1 },
    { ...rules, minutes: { ...rules.minutes, long: 0 } },
    { ...rules, share: 1 },
  ])
    expect(validHide(value)).toBe(false);
  const { g, send } = round();
  expect(send('host', { action: 'tune', settings: g.settings })).toBe('invalidPayload');
  for (const mode of ['Auto', 'Chase', 'Endgame'])
    expect(send('host', { action: 'phase', mode })).toBe('invalidPayload');
  expect(g.phase).toBe('chase');
  expect(send('host', { action: 'reset' })).toBeUndefined();
});

test('unrestricted head start, withholding and standing still preserve the full square', () => {
  const { g, game, state, send } = round(false, 1);
  expect(state(0).h.moveClock).toBeUndefined();
  send('host', { action: 'manual', point: [300, -300], ended: false }, 10000);
  game.tick(60000);
  expect(state(60000).h.moveClock).toEqual({ seconds: 0, moving: false });
  game.tick(180000);
  expect(g.radius).toBe(full);
});

test.each([0.4, 1.5, 5])('stop, retrace and run at %s m/s charge only moving seconds', (speed) => {
  const { g } = round();
  g.moveMs = 10000;
  const start = g.host;
  g.move(true, [start[0] + speed, start[1]]);
  g.advance(6);
  g.stop();
  g.advance(36);
  expect(g.moveMs).toBe(4000);
  expect(g.radius).toBe(full);
  g.move(true, start);
  g.advance(43);
  expect(g.moveMs).toBe(0);
  expect(g.radius).toBeCloseTo(full - 30 * foot);
  g.stop();
  g.advance(60);
  expect(g.radius).toBeCloseTo(full - 30 * foot);
  expect(g).not.toHaveProperty("trail");
});

test.each([false, true])(
  'free travel, submission positions and private awards, sharing %s',
  (share) => {
    const { g, q, ask, send, state } = round(share);
    g.moveMs = 75_000;
    const questionId = ask(0, 'long');
    send('host', { action: 'manual', point: [0, 0], ended: false }, 100);
    send('seeker', { action: 'manual', point: [200, 0], ended: true }, 70000);
    expect(g.moveMs).toBe(75000);
    expect(send('host', { action: 'submit', questionId }, 72000)).toBeUndefined();
    expect(q.history[0]).toMatchObject({ center: [200, 0], yes: true, permanent: true });
    expect(g.permits([-700, 0])).toBe(false);
    const { h, s } = state(72000);
    expect(h.moveClock).toMatchObject({ seconds: 303 });
    expect(s.moveClock).toEqual(share ? { seconds: 303 } : undefined);
    expect(s.hideResult).not.toHaveProperty('awardMs');
    expect(h.hideResult).toMatchObject({ awardMs: 228000 });
  },
);

test('expiry splits the tick, preserves savings, rejects late answers and resets on skip or success', () => {
  const { g, game, q, ask, send } = round();
  g.moveMs = 5000;
  const id = ask(0);
  send('host', { action: 'manual', point: [-430, -460], ended: false }, 59900);
  game.tick(60100);
  expect(g.moveMs).toBeCloseTo(4900);
  expect(q.misses).toBe(1);
  expect(send('host', { action: 'submit', questionId: id }, 60100)).toBeTruthy();
  const questionId = ask(60100);
  send('host', { action: 'cantAnswer', questionId }, 60200);
  expect(q.misses).toBe(0);
  expect(g.moveMs).toBeCloseTo(4900);
  ask(60300);
  game.tick(120300);
  expect(q.misses).toBe(1);
  send('host', { action: 'submit', questionId: ask(120300) }, 120301);
  expect(q.misses).toBe(0);
});

test('four consecutive misses, scoring, fresh Endgame deck and existing overdue behavior', () => {
  const { g, q, game, ask, send, state } = round();
  const answer = ask(0, 'long');
  send('host', { action: 'submit', questionId: answer });
  let now = 0;
  for (const factor of [0.9487, 0.8944, 0.5]) {
    const before = g.radius;
    const outline = g.fixedOutline;
    const questionId = ask(now);
    now += 60000;
    expect(send('host', { action: 'submit', questionId }, now)).toBeTruthy();
    expect(g.radius).toBeCloseTo(before * factor);
    expect(g.fixedOutline.every((p) => insideOutline(outline, p))).toBe(true);
    expect(q.open).toBeUndefined();
    expect(g.overdue).toBe(false);
  }
  ask(now);
  game.tick(240000);
  expect(g.zone).toBeDefined();
  expect(q.used.size).toBe(0);
  expect(q.elapsedMs).toBe(240000);
  expect(g.questionLimits).toHaveLength(1);
  expect(state(240000).h.moveClock).toBeUndefined();
  ask(240000);
  game.tick(540000);
  expect(g.overdue).toBe(true);
  expect(q.open).toBeDefined();
});

test('proximity cancels free travel and clears reserve without counting a miss', () => {
  const { g, q, ask, send } = round();
  g.moveMs = 4500;
  ask(0);
  send('seeker', { action: 'manual', point: g.host, ended: true }, 100);
  expect(g.zone).toBeDefined();
  expect(g.moveMs).toBe(0);
  expect(q.misses).toBe(0);
  expect(q.open).toBeUndefined();
});

test('bank over an hour, no cap, and pause keeps remaining time', () => {
  const { g, game, ask, send, q } = round();
  g.hide.minutes = { ...rules.minutes, short: 70 };
  const questionId = ask(0);
  send('host', { action: 'pause' }, 1000);
  game.tick(40000);
  send('host', { action: 'continue' }, 40000);
  send('host', { action: 'submit', questionId }, 40500);
  expect(q.elapsedMs).toBe(1500);
  expect(g.moveMs).toBe(4198500);
});

test('Hide stops at the trigger radius without proximity and never reopens old ground', () => {
  const { g, game, ask } = round();
  g.move(true, [-430, -460]);
  g.advance(1000);
  g.stop();
  expect(g.radius).toBe(g.settings.trigger);
  const outline = g.fixedOutline;
  expect(g.zone).toBeUndefined();
  ask(0);
  game.tick(60000);
  expect(g.fixedOutline).toEqual(outline);
  expect(g.zone).toBeUndefined();
  expect(g.permits([400, 400])).toBe(false);
});

test('hidden clock updates have no seeker frame and no private reward on resync', () => {
  const { g, game, ask, send, state } = round();
  send('host', { action: 'submit', questionId: ask(0) }, 100);
  state(100);
  g.moveMs -= 1000;
  const targets: string[] = [];
  game.publish(120, 'test', (role, m) => {
    if (m.type === 'state') targets.push(role);
  });
  expect(targets).toEqual(['host']);
  const { s } = state(120);
  expect(JSON.stringify(s)).not.toMatch(/moveClock|awardMs|moving/);
});

test('all photo timers use configured active time and retain the five-minute cooldown', () => {
  const { g, q, game, ask } = round();
  g.hide.minutes = { ...rules.minutes };
  let now = 0;
  for (const card of ['street', 'business', 'feet', 'selfie', 'random']) {
    g.hide.minutes[card] = 2;
    const id = ask(now, card);
    expect(q.state().remaining).toBe(120);
    game.tick((now += 25000));
    expect(q.answer(g, id, 'photo', now)).toBe(true);
    expect(q.state().cooldown[card]).toBe(300);
  }
  expect(g.moveMs).toBe(475000);
  const late = ask(now, 'short');
  game.tick((now += 60000));
  expect(q.answer(g, late, 'submit', now)).toBe(false);
});

test('new hider gets a clean clock with the same locked rules after Found', () => {
  const { g, game, send, ask } = round(true);
  send('host', { action: 'submit', questionId: ask(0) }, 100);
  send('seeker', { action: 'manual', point: g.host, ended: true }, 200);
  expect(game.canFind).toBe(true);
  game.find = { id: 'found', status: 'pending' };
  expect(send('host', { action: 'confirmFind', findId: 'found' }, 300)).toBeUndefined();
  expect(send('host', { action: 'nextRound' }, 400)).toBeUndefined();
  expect(game.engine.hide).toEqual(g.hide);
  expect(game.engine.moveMs).toBe(0);
  expect(game.engine.fixedOutline).toHaveLength(0);
  expect(game.questions.result).toBeUndefined();
  expect(game.scoring.hider).toBe(2);
});

test('slow walking, jitter, stop and frequent fixes without speed', () => {
  const d = new Detector();
  d.accept([0, 0], 0, 3, 0, true);
  const walk = d.accept([0.25, 0], 1, 3, 0.25, true)!;
  expect(walk.point[0]).toBeGreaterThan(0);
  expect(walk.stopped).toBe(false);
  const stopped = d.accept([0.4, 0], 2, 3, 0, true)!;
  expect(stopped.stopped).toBe(true);
  expect(stopped.point).toEqual(walk.point);
  const frequent = new Detector();
  for (let i = 0; i < 10; i++) frequent.accept([i / 10, 0], i / 10, 3, undefined, true);
  expect(frequent.accept([1, 0], 1, 3, undefined, true)!.stopped).toBe(false);
});

test('movement shrink is independent of tick frequency for either speed curve', () => {
  for (const [initial, final] of [
    [100, 15],
    [15, 100],
  ] as const) {
    const run = (steps: number) => {
      const { g } = round();
      Object.assign(g.hide, { initial, final });
      g.moveMs = 1250;
      g.move(true, [-439, -460]);
      for (let i = 1; i <= steps; ++i) g.advance((5 * i) / steps);
      return g.radius;
    };
    expect(run(20)).toBeCloseTo(run(1), 7);
    expect(run(1)).toBeLessThan(full);
  }
});

test('expiry discards an unfinished photo and its ID cannot answer a reissued card', () => {
  const { q, g, ask, game } = round();
  const first = ask(0, 'street');
  game.tick(300000);
  const second = ask(300000, 'street');
  expect(q.answer(g, first, 'photo', 300001)).toBe(false);
  expect(q.open?.id).toBe(second);
  expect(g.moveMs).toBe(0);
  expect(q.cooldown.size).toBe(0);
});

test('Hide islands follow unpaid movement, free questions and the protected radius', () => {
  const { g, ask, game, send, state } = round();
  g.islands = new Islands({ perMinute: 4, variation: 10, protectionFt: 250 }, g.seed);
  g.moveMs = 3000;
  game.tick(1000);
  expect(g.islands.count).toBe(0);
  // Manual input stops after 350 ms without a fresh drag sample.
  const drag = (i: number) =>
    send('host', { action: 'manual', point: [-439+i, -460], ended: false }, 1000+250*i);
  for (let i=0; i<=12; i++) drag(i);
  expect(g.moveMs).toBe(0);
  expect(g.islands.count).toBe(0);
  for (let i=13; i<=16; i++) drag(i);
  expect(g.islands.count).toBeGreaterThan(0);
  expect(g.islands.count).toBe(coveredCells(g.fixedOutline));
  expect(g.permits([-420, -460])).toBe(true);
  const count = g.islands.count;
  ask(5000);
  game.tick(10000);
  expect(g.islands.count).toBe(count);
  const { h, s } = state(10000);
  expect(h.islandMask).toBe(s.islandMask);
  expect(s.moveClock).toBeUndefined();
  expect(s.points).toEqual([]);
});

test('Hide misses grow islands immediately, preserve the mask in Endgame and reset with both rules', () => {
  const { g, ask, game, state, send } = round();
  const settings = { perMinute: 4, variation: 10, protectionFt: 250 };
  g.islands = new Islands(settings, g.seed);
  let count = 0;
  for (let i = 0; i < 3; i++) {
    ask(i*60000);
    game.tick((i+1)*60000);
    expect(g.islands.count).toBeGreaterThan(count);
    expect(g.islands.count).toBe(coveredCells(g.fixedOutline));
    expect(g.permits(g.host)).toBe(true);
    count = g.islands.count;
  }
  const mask = g.islands.compressedMask;
  ask(180000);
  game.tick(240000);
  expect(g.zone).toBeDefined();
  expect(state(240000).s.islandMask).toBe(mask);
  expect(send('host',{action:'reset'},240000)).toBeUndefined();
  expect(game.engine.islands?.rules).toEqual(settings);
  expect(game.engine.islands?.count).toBe(0);
  expect(game.engine.hide).toEqual(rules);
});
