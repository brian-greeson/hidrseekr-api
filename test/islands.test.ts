import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
import { expect, test } from 'vitest';
import { Engine } from '../src/engine.js';
import { foot, full, half, type Point } from '../src/geometry.js';
import { coveredCells, Islands, validIslands } from '../src/islands.js';

const rules = { perMinute: 4, variation: 10, protectionFt: 250 };
const origin: Point = [0, 0];
const clear = () => true;

// Count separate patches on the phones' mask, not just internal island centers.
function islandSizes(field: Islands) {
  const n = 384,
    bits = Buffer.from(field.mask, 'base64');
  const sizes: number[] = [],
    stack: number[] = [];
  function visit(i: number) {
    const bit = 1 << (i & 7);
    if (!(bits[i >> 3]! & bit)) return;
    bits[i >> 3] = bits[i >> 3]! & ~bit;
    stack.push(i);
  }
  for (let i = 0; i < n * n; i++) {
    visit(i);
    let size = 0;
    while (stack.length) {
      const j = stack.pop()!;
      size++;
      if (j % n) visit(j - 1);
      if (j % n < n - 1) visit(j + 1);
      if (j >= n) visit(j - n);
      if (j < n * (n - 1)) visit(j + n);
    }
    if (size) sizes.push(size);
  }
  return sizes;
}

test('the one-mile Chase opens with four distinct islands sharing the same shrinking area', () => {
  for (const seed of [42, 90, 491, 800]) {
    const g = new Engine(seed, { ...gameRules, initial: 20 });
    g.move(true, [300, -240]);
    const field = new Islands(rules, seed);
    g.islands = field;
    expect(field.count).toBe(0);
    for (let t = 1; t <= 45; t++) {
      g.advance(t);
      if (t === 1 || t === 15 || t === 30 || t === 45) {
        const sizes = islandSizes(field);
        if (t <= 15) expect(sizes).toHaveLength(4);
        expect(sizes.filter((size) => size > field.count / 10).length).toBeGreaterThanOrEqual(3);
        expect(field.count).toBe(coveredCells(g.fixedOutline));
        expect(g.permits(g.host)).toBe(true);
      }
    }
  }
});

test('timed additions follow the opening group', () => {
  const field = new Islands(rules, 57);
  field.advance(14, 400, origin, clear);
  expect(islandSizes(field)).toHaveLength(4);
  field.advance(2, 500, origin, clear);
  expect(islandSizes(field)).toHaveLength(5);
});

test('creation validates the three island controls', () => {
  expect(validIslands(rules)).toBe(true);
  for (const bad of [
    { perMinute: 0 },
    { perMinute: 13 },
    { variation: 91 },
    { variation: -5 },
    { protectionFt: 0 },
    { protectionFt: 1001 },
    { perMinute: 0.5 },
    { extra: true },
  ])
    expect(validIslands({ ...rules, ...bad })).toBe(false);
});

test('the same Chase progress budgets both styles and all island speeds', () => {
  const edges = new Engine(77, gameRules),
    game = new Engine(77, gameRules),
    fast = new Engine(77, gameRules);
  game.islands = new Islands(rules, 77);
  fast.islands = new Islands({ ...rules, variation: 80, perMinute: 12 }, 77);
  for (const g of [edges, game, fast]) g.move(true, [-439, -460]);
  for (const t of [1, 5, 15, 30, 60]) {
    for (const g of [edges, game, fast]) g.advance(t);
    expect(game.radius).toBe(edges.radius);
    expect(game.islands.count).toBe(coveredCells(edges.points));
    expect(fast.islands.count).toBe(game.islands.count);
    expect(game.points).toEqual([]);
    expect(game.permits(game.host)).toBe(true);
  }
  expect(game.islands.mask === fast.islands.mask).toBe(false);
  const mask = game.islands.mask;
  game.move(false, game.host);
  expect(game.islands?.mask === mask).toBe(true);
  expect(game.points.length).toBeGreaterThan(0);
  game.advance(80);
  expect(game.islands.mask === mask).toBe(true);
});

test('protected cells stay clear, then fill only at normal growth speed', () => {
  const field = new Islands(rules, 57);
  field.advance(20, 384 ** 2, origin, clear);
  const r = rules.protectionFt * foot;
  for (let a = 0; a < 6.3; a += 0.1)
    expect(field.permits(origin, [Math.cos(a) * r, Math.sin(a) * r])).toBe(true);
  expect(field.permits([-half, 0], [half, 0])).toBe(false);
  const before = field.count;
  const next: Point = [r - 1, 0];
  field.advance(0, 384 ** 2, next, clear);
  expect(field.count).toBe(before);
  field.advance(1, 384 ** 2, next, clear);
  expect(field.count).toBe(before);
});

test('a skipped birth creates no backlog and question limits constrain placement', () => {
  const field = new Islands(rules, 314);
  field.advance(14, 500, origin, () => false);
  expect(field.count).toBe(0);
  field.advance(1, 600, origin, clear);
  expect(field.count).toBe(0);
  field.advance(1, 601, origin, (p) => p[0] > 0);
  expect(field.count).toBe(1);
  const game = new Engine(42, gameRules);
  game.islands = new Islands(rules, 42);
  game.questionLimits.push({ center: origin, direction: 'North', yes: true });
  game.move(true, [-439, -460]);
  game.advance(0.01);
  const data = Buffer.from(game.islands.mask, 'base64');
  expect(data.subarray(0, data.length / 2).some(Boolean)).toBe(true);
  expect(data.subarray(data.length / 2).some(Boolean)).toBe(false);
});

test('island crossings are blocked and stopping preserves coverage', () => {
  const g = new Engine(90, gameRules);
  g.islands = new Islands(rules, 90);
  g.move(true, [-439, -460]);
  g.advance(4);
  const data = Buffer.from(g.islands.mask, 'base64');
  const byte = data.findIndex((v) => v !== 0);
  const i = byte * 8 + Math.floor(Math.log2(data[byte]!));
  const y = ((Math.floor(i / 384) + 0.5) * 2 * half) / 384 - half;
  expect(g.islands.permits([-half, y], [half, y])).toBe(false);
  const before = g.islands.count;
  g.move(true, [g.host[0] + 5, g.host[1]]);
  g.advance(6);
  expect(g.islands.count).toBeGreaterThan(before);
  const stopped = g.islands.mask;
  g.stop();
  g.advance(9);
  expect(g.islands.mask).toBe(stopped);
});

test('a released gap fills incrementally without reopening permanent cells', () => {
  const field = new Islands({ ...rules, protectionFt: 1000 }, 59);
  field.advance(20, 140000, origin, clear);
  const before = field.count;
  expect(before).toBeLessThan(140000);
  const next: Point = [250, 0];
  expect(field.permits(origin, next)).toBe(true);
  field.advance(0, 140100, next, clear);
  expect(field.count).toBe(before);
  field.advance(1, 140100, next, clear);
  expect(field.count).toBe(before + 100);
  expect(field.permits(next, next)).toBe(true);
});

test('a fixed layout has reproducible snapshots and speed variation changes the fronts', () => {
  const a = new Islands(rules, 18),
    b = new Islands(rules, 18);
  const c = new Islands({ ...rules, variation: 90 }, 18);
  for (const field of [a, b, c]) field.advance(46, 50000, origin, clear);
  expect(a.mask === b.mask).toBe(true);
  expect(a.mask === c.mask).toBe(false);
  expect(c.count).toBe(a.count);
  expect(Buffer.byteLength(c.compressedMask)).toBeLessThan(8192);
});
