// Mechanical regressions formerly covered by the offline iOS playground.
import { expect, test } from "vitest";
import { Engine, defaults } from "../src/engine.js";
import { foot, half } from "../src/geometry.js";
import { Trail } from "../src/trail.js";

test("a stationary Chase starts closing at the edges on the first tick", () => {
  for (let seed = 0; seed < 10; seed++) {
    const g = new Engine(seed);
    g.resume(0);
    g.advance(0.05);
    for (const [x, y] of g.points) {
      expect(Math.abs(x)).toBeLessThanOrEqual(half);
      expect(Math.abs(y)).toBeLessThanOrEqual(half);
    }
    expect(g.fixedOutline.length).toBeGreaterThan(0);
  }
});

test("zone stays fixed through tuning and recovery starts only after stopping inside", () => {
  const g = new Engine(1, { ...defaults, endDelay: 2, endExpansion: 10 * foot });
  g.move(true, [0, 0], true);
  g.move(false, [50, 0]);
  const limit = defaults.trigger;
  expect(g.zone).toEqual([0, 0]);
  g.tune({ ...g.settings, trigger: 100 * foot }, true);
  expect(g.limit).toBe(limit);
  g.move(true, [limit + 0.01, 0]);
  g.stop();
  g.advance(10);
  expect(g.outside).toBe(true);
  expect(g.radius).toBeCloseTo(5 * foot);
  g.move(true, [limit - 1, 0]);
  g.advance(20);
  g.stop();
  g.advance(22);
  expect(g.radius).toBeCloseTo(5 * foot);
  g.advance(23);
  expect(g.radius).toBeCloseTo(15 * foot);
  g.advance(100);
  expect(g.radius).toBe(limit);
  expect(g.zone).toEqual([0, 0]);
});

test("a single hider drag across the seeker locks at first contact", () => {
  const g = new Engine(2);
  g.host = [-200, 0];
  g.seeker = [0, 0];
  g.move(true, [200, 0]);
  expect(g.zone?.[0]).toBeCloseTo(-defaults.trigger);
  expect(g.outside).toBe(true);
});

test("retracing begins beyond the allowance and crossing only counts fresh stretches", () => {
  const t = new Trail();
  t.travel([-50, 0], [50, 0], 10, true);
  expect(t.travel([50, 0], [60, 0], 10, true).fresh).toBe(10);
  expect(t.travel([60, 0], [45, 0], 10, true).terrain).toBe("crossing");
  expect(t.travel([45, 0], [44.9, 0], 10, true).terrain).toBe("retracing");
  expect(t.travel([25, -50], [25, 50], 10, true).fresh).toBe(90);
});

test("continuous overlap spans multiple routes", () => {
  const t = new Trail();
  for (const y of [0, 7, 14]) t.travel([-20, y], [20, y], 10, true);
  expect(t.travel([0, -10], [0, 9], 10, true)).toEqual({ terrain: "crossing", fresh: 5 });
  expect(t.travel([0, 9], [0, 12], 10, true)).toEqual({ terrain: "retracing", fresh: 0 });
  expect(t.travel([0, 12], [0, 23], 10, true)).toEqual({ terrain: "fresh", fresh: 4 });
});

test.each([[10, true, 100], [14, true, 0], [14, false, 100]] as const)(
  "changing corridor width to %i with credit checks %s uses the original route", (width, enabled, expected) => {
    const t = new Trail();
    t.travel([0, 0], [100, 0], 10, false);
    expect(t.travel([0, 6], [100, 6], width, enabled).fresh).toBe(expected);
  },
);
