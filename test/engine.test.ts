import { Game } from "../src/game.js";
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { defaults, Engine, Detector } from "../src/engine.js";
import { distance, foot, insideOutline, type Point } from "../src/geometry.js";
const fixtures = JSON.parse(readFileSync("docs/fixtures/engine.json", "utf8"));
// Replay the retired Swift playground at its recorded speeds and corridor width.
const replaySettings = {
  ...defaults,
  permanentShrink: false,
  initialClosing: 100 * foot,
  corridorWidth: 30 * foot,
};
test.each([0, 0.05, 0.223])("Swift gameplay and all vertex coordinates at tick %s", (tick) => {
  let g = new Engine(fixtures.seed, replaySettings),
    last = 0;
  for (const step of fixtures.steps) {
    const { time, op, input } = step;
    if (op === "reset") {
      g = new Engine(fixtures.seed, replaySettings);
      g.host = [0, 0];
      g.seeker = [200, 0];
      g.resume(time);
    } else if (op === "recover") {
      g.resume(time);
      g.move(false, input, true);
    } else {
      const speed = op === "auto" ? input[0] : undefined;
      if (tick) for (let t = last + tick; t < time; t += tick) g.advance(t, speed);
      g.advance(time, speed);
      if (op === "host" || op === "seeker") g.move(op === "host", input);
      if (op === "stop") g.stop();
      if (op === "tune")
        g.tune({ ...g.settings, trigger: input[0], corridorWidth: input[1] }, true);
    }
    last = time;
    expect(g.phase).toBe(step.phase);
    expect(g.radius).toBeCloseTo(step.radius, 6);
    expect(distance(g.host, step.host)).toBeLessThan(0.01);
    expect(distance(g.seeker, step.seeker)).toBeLessThan(0.01);
    if (g.zone) expect(distance(g.zone, step.zone)).toBeLessThan(0.01);
    const points = g.points;
    expect(points.length).toBe(step.points.length);
    expect(points.every((p: Point, i) => distance(p, step.points[i]) < 0.01)).toBe(true);
  }
});
test("Chase defaults and corridor limits match the tuning controls", () => {
  const game = new Game();
  expect(game.engine.settings.corridorWidth).toBe(100 * foot);
  expect(game.engine.settings.initialClosing).toBe(20 * foot);
  expect(game.engine.settings.finalClosing).toBe(15 * foot);
  const tune = (width: number) =>
    game.accept(
      "host",
      {
        type: "input",
        sessionId: "s",
        seq: game.next.host,
        roundId: game.roundId,
        payload: { action: "tune", settings: { ...defaults, corridorWidth: width * foot } },
      },
      0,
    );
  for (const width of [50, 100, 500]) {
    expect(tune(width)).toBeUndefined();
    expect(game.engine.settings.corridorWidth).toBe(width * foot);
  }
  for (const width of [49, 501]) expect(tune(width)).toBe("invalidPayload");
});

test("GPS estimates and stops match Swift", () => {
  const d = new Detector();
  for (const [time, x, speed, expected, stop] of fixtures.gps) {
    const sample = d.accept([x, 0], time, 3, speed)!;
    expect(sample.point[0]).toBeCloseTo(expected);
    expect(sample.stopped).toBe(!!stop);
  }
});

test("long host-only route resync replaces the growing tail and spans the last partial chunk", () => {
  const game = new Game();
  const g = game.engine;
  g.settings.showHiderRoute = true;
  g.trail.travel([0, 0], [1600, 0], 10, false);
  g.trail.travel([0, 0], [1600, 0], 10, false);
  g.trail.travel([0, 0], [1, 0], 10, false);
  const route: Point[][] = [];
  const send = (role: string, m: Record<string, unknown>) => {
    expect(Buffer.byteLength(JSON.stringify(m))).toBeLessThan(32768);
    if (m.type !== "route") return;
    expect(role).toBe("host");
    route.splice(Number(m.index), Infinity, ...(m.route as Point[][]));
  };
  game.publish(0, "s", send, true);
  game.publish(50, "s", send);
  expect(route.length).toBe(101);
  expect(route.at(-1)).toEqual([
    [0, 0],
    [1, 0],
  ]);
  g.trail.travel([1, 0], [2, 0], 10, false);
  g.host = [2, 0];
  game.publish(250, "s", send);
  expect(route.at(-1)).toEqual([
    [0, 0],
    [2, 0],
  ]);
});
test("input quality, bounds, wrong role and explicit hold", () => {
  const game = new Game();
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
    const e = new Engine(42);
    e.host = [804, 804];
    e.seeker = [700, 700];
    e.resume(0);
    for (let i = 1; i <= Math.ceil(25 / step); i++) e.advance(i * step, 10);
    expect(e.phase).toBe("endgame");
    expect(distance(e.zone!, e.seeker)).toBeCloseTo(e.limit, 5);
    expect(e.host[0]).toBeLessThan(804);
  }
});

test("private marker changes alone never send movement hints to the seeker", () => {
  const game = new Game();
  const received: string[] = [];
  const send = (role: string) => received.push(role);
  game.publish(0, "s", send, true);
  game.engine.host = [100, 100];
  game.publish(250, "s", send);
  game.engine.select("Endgame");
  game.publish(300, "s", send);
  game.engine.host = [101, 100];
  game.publish(550, "s", send);
  expect(received).toEqual(["host", "seeker", "host", "host", "seeker", "host"]);
});

test("stationary cuts are fixed and cumulative until reset", () => {
  const g = new Engine(800);
  expect(g.settings.permanentShrink).toBe(true);
  g.advance(20);
  const original = g.points;
  expect(original.length).toBeGreaterThan(2);
  const start = g.host;
  g.move(true, [800, 800]);
  expect(g.host).toEqual(start);
  g.move(true, [-300, -300]);
  expect(g.blocked).toBe(false);
  expect(g.points).toEqual(original);
  g.stop();
  g.advance(100);
  expect(g.points.every((p) => insideOutline(original, p))).toBe(true);
  expect(g.permits(g.host)).toBe(true);
  expect(g.points).not.toEqual(original);
  expect(new Engine(800).points).toEqual([]);
});
