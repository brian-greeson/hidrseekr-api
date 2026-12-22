import { add, clamp, distance, dot, half, mul, sub, type Point } from "./geometry.js";
import type { Engine } from "./engine.js";

// A closest point is a projection onto an exposed edge/arc, or an intersection
// where another constraint clips it. Test candidates against every constraint.
export function returnDistance(g: Engine, from: Point) {
  if (g.allowed(from)) return 0;
  let best = Infinity;
  const consider = (p: Point) => {
    const d = distance(from, p);
    if (d < best && g.allowed(p, 1e-6)) best = d;
  };
  const square: Point[] = [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half],
  ];
  const polygon = g.fixedOutline.length && !g.islands ? g.fixedOutline : square;
  const circles: { c: Point; r: number }[] = [];
  if (g.zone) circles.push({ c: g.zone, r: g.limit });
  const lines: [Point, Point][] = [];
  for (const q of g.questionLimits) {
    if (q.radiusM) circles.push({ c: q.center, r: q.radiusM });
    else {
      const [x, y] = q.center;
      lines.push(
        q.direction === "North"
          ? [
              [-half, y],
              [half, y],
            ]
          : [
              [x, -half],
              [x, half],
            ],
      );
    }
  }
  for (const { c, r } of circles) {
    const v = sub(from, c);
    consider(add(c, dot(v, v) ? mul(v, r / distance(c, from)) : [r, 0]));
    for (const other of circles) {
      const d = distance(other.c, c);
      if (!d || d > r + other.r || d < Math.abs(r - other.r)) continue;
      const x = (d * d + r * r - other.r * other.r) / (2 * d),
        y = Math.sqrt(Math.max(0, r * r - x * x));
      const u = mul(sub(other.c, c), 1 / d);
      for (const sign of [-1, 1]) consider(add(add(c, mul(u, x)), mul([-u[1], u[0]], sign * y)));
    }
  }
  function segment(a: Point, b: Point) {
    const v = sub(b, a),
      len = dot(v, v);
    if (!len) return;
    const at = (t: number) => add(a, mul(v, t));
    const nearest = at(clamp(dot(sub(from, a), v) / len));
    if (distance(from, nearest) >= best) return;
    consider(nearest);
    consider(a);
    consider(b);
    for (const [start, end] of lines) {
      const i = start[0] === end[0] ? 0 : 1;
      const t = (start[i] - a[i]) / v[i];
      if (t >= 0 && t <= 1) consider(at(t));
    }
    for (const { c, r } of circles) {
      const t = dot(sub(c, a), v) / len,
        offset = sub(at(t), c);
      const dt = Math.sqrt((r * r - dot(offset, offset)) / len);
      for (const u of [t - dt, t + dt]) if (u >= 0 && u <= 1) consider(at(u));
    }
  }
  for (const [a, b] of lines) segment(a, b);
  polygon.forEach((a, i) => segment(a, polygon[(i + 1) % polygon.length]!));
  g.islands?.edges(segment);
  return best;
}
