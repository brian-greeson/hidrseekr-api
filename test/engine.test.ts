import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
import { Game } from "../src/game.js";
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { defaults, Engine, Detector } from "../src/engine.js";
import { distance, insideOutline, type Point } from "../src/geometry.js";
const fixtures = JSON.parse(readFileSync("docs/fixtures/engine.json", "utf8"));
// Preserve the recorded Swift Endgame geometry independently of the retired opening rules.
test.each([0, 0.05, 0.223])("Endgame matches every recorded vertex at tick %s", (tick) => {
  const g = new Engine(fixtures.seed, gameRules, { ...defaults, trigger: 80 });
  g.host = [0, 0];
  g.seeker = [200, 0];
  let last = fixtures.endgame[0].time;
  g.resume(last);
  for (const step of fixtures.endgame) {
    if (tick) for (let t = last + tick; t < step.time; t += tick) g.advance(t);
    g.advance(step.time);
    if (step.op === "host" || step.op === "seeker") g.move(step.op === "host", step.input);
    if (step.op === "stop") g.stop();
    last = step.time;
    expect(g.phase).toBe("endgame");
    expect(g.radius).toBeCloseTo(step.radius, 6);
    expect(g.zone).toEqual(step.zone);
    const points = g.points;
    expect(points).toHaveLength(step.points.length);
    expect(points.every((p: Point, i) => distance(p, step.points[i]) < 0.01)).toBe(true);
  }
});

test("GPS estimates and stops match Swift", () => {
  const d = new Detector();
  for (const [time, x, speed, expected, stop] of fixtures.gps) {
    const sample = d.accept([x, 0], time, 3, speed)!;
    expect(sample.point[0]).toBeCloseTo(expected);
    expect(sample.stopped).toBe(!!stop);
  }
});

test("input quality, bounds, wrong role and explicit hold", () => {
  const game = new Game(gameRules);
  const send = (role: "host" | "seeker", payload: unknown, now = 100, transit = 0) =>
    game.accept(
      role,
      { type: "input", sessionId: "s", seq: game.next[role], roundId: game.roundId, payload },
      now,
      transit,
    );
  const gps = { action: "gps", coordinate: [40, -110], capturedMs: 100, ageMs: 0, accuracyM: 5 };
  for (const invalid of [
    { coordinate: [91, 0] },
    { ageMs: -1 },
    { speedMps: -1 },
    { accuracyM: 0 },
    { coordinate: [NaN, 0] },
  ]) {
    expect(send("host", { ...gps, ...invalid })).toBe("invalidPayload");
  }
  expect(send("host", { ...gps, ageMs: 2990 }, 100, 11)).toBeUndefined();
  expect(game.players.host.issue).toBe("stale");
  expect(send("host", { ...gps, capturedMs: 101 })).toBeUndefined();
  send("seeker", { ...gps, coordinate: [41, -110] });
  expect(game.players.seeker.issue).toBe("outside");
  send("seeker", { ...gps, capturedMs: 101 });
  expect(send("host", { action: "headStart", minutes: 0 })).toBeUndefined();
  game.sharing = true; // Subsequent rounds already have GPS.
  expect(send("host", { action: "start" })).toBe("tooClose");
  expect(send("seeker", { action: "source", source: "Auto" })).toBe("invalidPayload");
  expect(send("host", { action: "tune", settings: { ...game.engine.settings, trigger: 0 } })).toBe(
    "invalidPayload",
  );
  expect(send("host", { action: "area", center: [45, 179] })).toBeUndefined();
  expect(game.roundId).toBe(2);
  expect(game.players.host.ready).toBe(false);
});
test("automatic playback keeps the same zone at different tick rates and reflects at edges", () => {
  for (const step of [1 / 60, 0.4, 1]) {
    const e = new Engine(42, gameRules);
    e.host = [804, 804];
    e.moveMs = 30000;
    e.seeker = [700, 700];
    e.resume(0);
    for (let i = 1; i <= Math.ceil(25 / step); i++) e.advance(i * step, 10);
    expect(e.phase).toBe("endgame");
    expect(distance(e.zone!, e.seeker)).toBeCloseTo(e.limit, 5);
    expect(e.host[0]).toBeLessThan(804);
  }
});

test("private marker changes alone never send movement hints to the seeker", () => {
  const game = new Game(gameRules);
  const received: string[] = [];
  const send = (role: string) => received.push(role);
  game.publish(0, "s", send, true);
  game.engine.host = [100, 100];
  game.publish(250, "s", send);
  game.engine.move(false, game.engine.host);
  game.publish(300, "s", send);
  game.engine.host = [101, 100];
  game.publish(550, "s", send);
  expect(received).toEqual(["host", "seeker", "host", "host", "seeker", "host"]);
});

test("movement cuts are fixed and cumulative until reset", () => {
  const g = new Engine(800, gameRules);
  g.move(true, [-439, -460]);
  g.advance(20);
  const original = g.points;
  expect(original.length).toBeGreaterThan(2);
  const start = g.host;
  g.move(true, [800, 800]);
  expect(g.host).toEqual(start);
  g.move(true, [-300, -300]);
  expect(g.blocked).toBe(false);
  expect(g.points).toEqual(original);
  g.advance(100);
  expect(g.points.every((p) => insideOutline(original, p))).toBe(true);
  expect(g.permits(g.host)).toBe(true);
  expect(g.points).not.toEqual(original);
  expect(new Engine(800, gameRules).points).toEqual([]);
});
