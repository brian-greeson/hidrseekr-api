import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
// Mechanical regressions formerly covered by the offline iOS playground.
import { expect, test } from "vitest";
import { Engine, defaults } from "../src/engine.js";
import { foot, half } from "../src/geometry.js";


test("movement at zero starts closing at the edges", () => {
  for (let seed = 0; seed < 10; seed++) {
    const g = new Engine(seed, gameRules);
    g.resume(0);
    g.move(true, [-439, -460]);
    g.advance(0.05);
    for (const [x, y] of g.points) {
      expect(Math.abs(x)).toBeLessThanOrEqual(half);
      expect(Math.abs(y)).toBeLessThanOrEqual(half);
    }
    expect(g.fixedOutline.length).toBeGreaterThan(0);
  }
});

test("zone stays fixed during movement and recovery starts only after stopping inside", () => {
  const g = new Engine(1, gameRules, { ...defaults, endDelay: 2, endExpansion: 10 * foot });
  g.move(true, [0, 0], true);
  g.move(false, [50, 0]);
  const limit = defaults.trigger;
  expect(g.zone).toEqual([0, 0]);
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
  const g = new Engine(2, gameRules);
  g.host = [-200, 0];
  g.seeker = [0, 0];
  g.move(true, [200, 0]);
  expect(g.zone?.[0]).toBeCloseTo(-defaults.trigger);
  expect(g.outside).toBe(true);
});
