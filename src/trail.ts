import { add, sub, dot, mul, distance, length, type Point } from "./geometry.js";
type Segment = { start: Point; dir: Point; len: number };
export type Terrain = "fresh" | "crossing" | "retracing";
const cell = (x: number) => Math.floor(x / 32);
export class Trail {
  private cells = new Map<string, Segment[]>();
  readonly segments: Segment[] = [];
  overlap = 0;
  private record(start: Point, dir: Point, len: number) {
    for (let used = 0; used < len; ) {
      const p = add(start, mul(dir, used));
      let last = this.segments.at(-1);
      if (
        !last ||
        last.len >= 32 ||
        distance(add(last.start, mul(last.dir, last.len)), p) >= 0.00001 ||
        distance(last.dir, dir) >= 0.00001
      ) {
        last = { start: p, dir, len: 0 };
        const key = cell(p[0]) + "," + cell(p[1]);
        if (!this.cells.has(key)) this.cells.set(key, []);
        this.cells.get(key)!.push(last);
        this.segments.push(last);
      }
      const amount = Math.min(32 - last.len, len - used);
      last.len += amount;
      used += amount;
    }
  }
  // Clip the movement against each old flat-ended strip. Merge before counting overlap.
  travel(
    start: Point,
    end: Point,
    width: number,
    enabled: boolean,
  ): { fresh: number; terrain: Terrain } {
    const delta = sub(end, start),
      len = length(delta);
    if (len <= 1e-8) return { fresh: 0, terrain: "fresh" };
    const dir = mul(delta, 1 / len);
    const intervals: Point[] = [];
    const pad = 32 + width / 2;
    if (enabled)
      for (
        let x = cell(Math.min(start[0], end[0]) - pad);
        x <= cell(Math.max(start[0], end[0]) + pad);
        x++
      ) {
        for (
          let y = cell(Math.min(start[1], end[1]) - pad);
          y <= cell(Math.max(start[1], end[1]) + pad);
          y++
        ) {
          for (const old of this.cells.get(x + "," + y) ?? []) {
            const offset = sub(start, old.start);
            let lo = 0,
              hi = len;
            function clip(axis: Point, lower: number, upper: number) {
              const p = dot(offset, axis),
                v = dot(dir, axis);
              if (Math.abs(v) < 1e-9) return p >= lower && p <= upper;
              const a = (lower - p) / v,
                b = (upper - p) / v;
              lo = Math.max(lo, Math.min(a, b));
              hi = Math.min(hi, Math.max(a, b));
              return hi - lo > 1e-8;
            }
            if (clip(old.dir, 0, old.len) && clip([-old.dir[1], old.dir[0]], -width / 2, width / 2))
              intervals.push([lo, hi]);
          }
        }
      }
    this.record(start, dir, len);
    let fresh = 0,
      through = 0;
    for (const [lo, hi] of intervals.sort((a, b) => a[0] - b[0])) {
      if (hi <= through) continue;
      if (lo - through > 1e-8) {
        fresh += lo - through;
        this.overlap = 0;
      }
      this.overlap += hi - Math.max(lo, through);
      through = hi;
    }
    if (len - through > 1e-8) {
      this.overlap = 0;
      return { fresh: fresh + len - through, terrain: "fresh" };
    }
    return { fresh, terrain: this.overlap > 1.5 * width + 1e-8 ? "retracing" : "crossing" };
  }
}
