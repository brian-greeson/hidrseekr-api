export type Point = [number, number];
export const foot = 0.3048,
  half = 2640 * foot,
  minimum = 5 * foot;
export const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: Point, k: number): Point => [a[0] * k, a[1] * k];
export const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
export const length = (p: Point) => Math.hypot(...p);
export const distance = (a: Point, b: Point) => length(sub(a, b));
export const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(max, n));
const { sin, cos, sqrt, abs, max, min, PI } = Math;
const count = 128,
  step = (2 * PI) / count,
  area = (count * sin(step)) / 2;
export const full = (2 * half) / sqrt(area);
const unit = (a: number): Point => [cos(a), sin(a)];
const directions = Array.from({ length: count }, (_, i) => unit(i * step));

// Local Web Mercator with independent ground scales at the shared origin.
export function project(center: Point, fix: Point): Point {
  const rad = PI / 180,
    lat = center[0] * rad;
  // Match Projection's 100 m MapKit calibration, including the southward scale change.
  const radius = 6378160 - 21000 * abs(sin(lat));
  const east = radius * cos(lat),
    south = east + 50 * sin(lat);
  const dx = (((fix[1] - center[1] + 540) % 360) - 180) * rad;
  const dy = Math.asinh(Math.tan(lat)) - Math.asinh(Math.tan(fix[0] * rad));
  return [east * dx, south * dy];
}

export function boundary(h: Point, r: number, limit: number, seed: number, zone?: Point): Point[] {
  if (r >= full) return [];
  const phase = (seed % 10000) * 0.001;
  if (zone) {
    const offset = sub(h, zone),
      d = length(offset);
    if (d > limit + 1e-9) return exterior(h, zone, limit, d);
    const t = clamp((r - minimum) / (limit - minimum));
    return directions.map((u, i) => {
      if (t >= 1) return add(zone, mul(u, limit));
      const a = i * step,
        along = dot(offset, u);
      const edge = max(0, sqrt(max(0, along * along + limit * limit - d * d)) - along);
      const base = min(edge, minimum);
      const wave =
        0.34 * cos(a + phase) +
        0.24 * sin(4 * a + phase) +
        0.19 * cos(7 * a - phase + 0.4) +
        0.12 * sin(10 * a + phase);
      return add(h, mul(u, base + (edge - base) * (t + t * (1 - t) * wave)));
    });
  }
  const weight = clamp((r - limit) / max(12, r * 0.55)) * clamp((r - minimum) / 5);
  const drift = mul(unit(phase), r * 0.08 * min(1, (full - r) / 600));
  const offset = mul(sub(h, drift), weight);
  const blend = clamp((full - r) / 300);
  const rays = directions.map((u, i) => {
    const [x, y] = u,
      a = i * step;
    const square = 1 / max(abs(x), abs(y));
    const rounded = (x ** 4 + y ** 4) ** -0.25;
    const wave =
      0.112 * sin(5 * a + phase) + 0.072 * cos(8 * a - phase + 0.4) + 0.042 * sin(11 * a + phase);
    return mul(u, 1 + weight * (square + blend * (rounded + wave - square) - 1));
  });
  // Normalize polygon area, then constrain center drift by the bracketing chord.
  const twice = rays.reduce((sum, u, i) => sum + cross(u, rays[(i + 1) % count]!), 0);
  const scale = r * sqrt((2 * area) / twice);
  const bearing = Math.atan2(offset[1], offset[0]),
    index = (Math.floor(bearing / step) + count) % count;
  const a = rays[index]!,
    b = rays[(index + 1) % count]!;
  const clearance = (scale * cross(a, b)) / cross(unit(bearing), sub(b, a));
  const center = sub(
    h,
    mul(offset, min(1, (clearance * (1 - 0.19 * blend)) / max(0.001, length(offset)))),
  );
  return rays.map((u) => add(center, mul(u, scale)));
}

// Follow the moving circle, then close along tangents outside the locked zone.
function exterior(h: Point, zone: Point, limit: number, d: number) {
  const axis = mul(sub(h, zone), 1 / d),
    normal: Point = [-axis[1], axis[0]];
  const arc = (p: Point, r: number, a: number) =>
    add(add(p, mul(axis, r * cos(a))), mul(normal, r * sin(a)));
  const r = minimum,
    cut = clamp((limit * limit - d * d - r * r) / (2 * d * r), -1, 1),
    angle = Math.acos(cut);
  const points = Array.from({ length: count + 1 }, (_, i) =>
    arc(h, r, angle * ((2 * i) / count - 1)),
  );
  if (cut > -1) {
    const span = Math.asin((r * sin(angle)) / limit),
      step = span / 16;
    for (let i = 0; i < 32; i++)
      points.push(arc(zone, limit / cos(step / 2), span - (i + 0.5) * step));
  }
  return points;
}

// Each inward step clips the previous convex outline. A new stop can change
// which edges close fastest, but can never move an edge back out.
export function narrow(previous: Point[], h: Point, radius: number, limit: number, seed: number) {
  let points: Point[] = previous.length
    ? previous
    : [
        [-half, -half],
        [half, -half],
        [half, half],
        [-half, half],
      ];
  const t = clamp((radius - limit) / (full - limit));
  for (const [i, u] of directions.entries()) {
    const start = half * (abs(u[0]) + abs(u[1]));
    const end = dot(h, u) + limit;
    const wave = 0.38 * sin(5 * i * step + seed) + 0.24 * cos(9 * i * step - seed);
    const bound = end + (start - end) * (t + t * (1 - t) * wave);
    let a = points.at(-1)!;
    let da = dot(a, u) - bound;
    const next: Point[] = [];
    for (const b of points) {
      const db = dot(b, u) - bound;
      if (da > 0 !== db > 0) next.push(add(a, mul(sub(b, a), da / (da - db))));
      if (db <= 0) next.push(b);
      a = b;
      da = db;
    }
    points = next;
  }
  return points;
}

export function insideOutline(points: Point[], p: Point) {
  return points.every((b, i) => {
    const a = points[(i + points.length - 1) % points.length]!;
    return cross(sub(b, a), sub(p, a)) >= -1e-7;
  });
}
