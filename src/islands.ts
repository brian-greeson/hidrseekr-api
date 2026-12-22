import { deflateRawSync } from 'node:zlib';
import { clamp, cross, foot, half, type Point } from './geometry.js';

export type IslandRules = { perMinute: number; variation: number; protectionFt: number };
export function validIslands(value: unknown): value is IslandRules {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false;
  const r = value as IslandRules;
  return (
    Number.isInteger(r.perMinute) &&
    r.perMinute >= 1 &&
    r.perMinute <= 12 &&
    Number.isInteger(r.variation) &&
    r.variation >= 0 &&
    r.variation <= 90 &&
    Number.isInteger(r.protectionFt) &&
    r.protectionFt >= 10 &&
    r.protectionFt <= 1000
  );
}

// Row-major, low bit first. The 18 KiB bitset is compressed for relay frames.
// Its size before compression is independent of the number of holes or islands.
const n = 384,
  cells = n * n,
  step = (2 * half) / n;
const coord = (i: number) => (i + 0.5) * step - half;
const center = (i: number): Point => [coord(i % n), coord(Math.floor(i / n))];
const grid = (x: number) => clamp((x + half) / step, 0, n - 1e-9);

export function coveredCells(outline: Point[]) {
  const twice = outline.reduce(
    (sum, a, i) => sum + cross(a, outline[(i + 1) % outline.length]!),
    0,
  );
  return clamp(Math.round(cells - Math.abs(twice) / (2 * step * step)), 0, cells);
}

type Source = { id: number; x: number; y: number; phase: number; rate: number };
type Front = { i: number; source: Source; cost: number };

// A weighted flood from the actual exposed edges. Cost orders cells within
// the area budget supplied by the game rules. It never advances gameplay time.
export class Islands {
  private bits = Buffer.alloc(cells / 8);
  private queued = new Uint8Array(cells);
  private heap: Front[] = [];
  private paused: Front[] = [];
  // Store only the cell and source index per step, not a heap node per
  // covered cell. One round can cover almost the entire grid.
  private order = new Uint32Array(cells);
  private owners = new Uint32Array(cells);
  private sources: Source[] = [];
  private size = 0;
  private cost = 0;
  private next = 0;
  private elapsed = 0;
  private budget = 0;
  private hider: Point = [0, 0];
  private randomState: number;
  constructor(
    readonly rules: IslandRules,
    seed: number,
  ) {
    this.randomState = seed;
  }
  get mask() {
    return this.bits.toString('base64');
  }
  get compressedMask() {
    return deflateRawSync(this.bits, { level: 1 }).toString('base64');
  }
  get count() {
    return this.size;
  }
  private random() {
    this.randomState = (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0;
    return this.randomState / 4294967296;
  }
  private occupied(i: number) {
    return !!(this.bits[i >> 3]! & (1 << (i & 7)));
  }

  // Traverse every intersected cell so a long drag cannot skip a thin island.
  permits(a: Point, b: Point) {
    const x = grid(a[0]),
      y = grid(a[1]),
      u = grid(b[0]),
      v = grid(b[1]);
    let i = Math.floor(x),
      j = Math.floor(y);
    const dx = Math.sign(u - x),
      dy = Math.sign(v - y);
    while (true) {
      if (this.occupied(j * n + i)) return false;
      if (i === Math.floor(u) && j === Math.floor(v)) return true;
      const tx = i === Math.floor(u) ? Infinity : (i + Number(dx > 0) - x) / (u - x);
      const ty = j === Math.floor(v) ? Infinity : (j + Number(dy > 0) - y) / (v - y);
      if (tx <= ty) i += dx;
      if (ty <= tx) j += dy;
    }
  }
  private protected(i: number) {
    const [x, y] = center(i);
    const dx = Math.max(0, Math.abs(x - this.hider[0]) - step / 2);
    const dy = Math.max(0, Math.abs(y - this.hider[1]) - step / 2);
    return dx * dx + dy * dy <= (this.rules.protectionFt * foot) ** 2;
  }
  private push(f: Front) {
    this.queued[f.i] = 1;
    let k = this.heap.length;
    while (k) {
      const parent = (k - 1) >> 1;
      if (this.heap[parent]!.cost <= f.cost) break;
      this.heap[k] = this.heap[parent]!;
      k = parent;
    }
    this.heap[k] = f;
  }
  private pop() {
    const f = this.heap[0]!,
      tail = this.heap.pop()!;
    if (this.heap.length) {
      let k = 0;
      while (2 * k + 1 < this.heap.length) {
        let child = 2 * k + 1;
        if (child + 1 < this.heap.length && this.heap[child + 1]!.cost < this.heap[child]!.cost)
          child++;
        if (this.heap[child]!.cost >= tail.cost) break;
        this.heap[k] = this.heap[child]!;
        k = child;
      }
      this.heap[k] = tail;
    }
    return f;
  }
  private findCenter(clear: (p: Point) => boolean, quadrant?: number) {
    const available = (i: number) =>
      !this.occupied(i) && !this.queued[i] && !this.protected(i) && clear(center(i));

    // Spread the first four centers across the square with room to grow.
    // Fall back to the usual search if exclusions block a preferred region.
    if (quadrant !== undefined) {
      const inset = () => Math.floor(n / 8 + this.random() * (n / 6));
      for (let attempt = 0; attempt < 8; attempt++) {
        const x = quadrant & 1 ? n - 1 - inset() : inset();
        const y = quadrant & 2 ? n - 1 - inset() : inset();
        const i = y * n + x;
        if (available(i)) return i;
      }
    }
    // An odd stride coprime to 384² visits every cell even in a nearly full game.
    let i = Math.floor(this.random() * cells);
    const stride = 6 * Math.floor((this.random() * cells) / 6) + 1;
    for (let k = 0; k < cells; k++, i = (i + stride) % cells) {
      if (available(i)) return i;
    }
    return undefined;
  }
  private start(clear: (p: Point) => boolean, quadrant?: number) {
    const i = this.findCenter(clear, quadrant);
    if (i === undefined) return false;
    const source = {
      id: this.sources.length,
      x: i % n,
      y: Math.floor(i / n),
      phase: this.random() * 2 * Math.PI,
      rate: 1 + ((2 * this.random() - 1) * this.rules.variation) / 100,
    };
    this.sources.push(source);
    this.push({ i, source, cost: this.cost });
    return true;
  }
  private spread(f: Front) {
    const x = f.i % n,
      y = Math.floor(f.i / n),
      s = f.source;
    for (let j = Math.max(0, y - 1); j <= Math.min(n - 1, y + 1); j++) {
      for (let k = Math.max(0, x - 1); k <= Math.min(n - 1, x + 1); k++) {
        const i = j * n + k;
        if (this.queued[i] || this.occupied(i)) continue;
        const a = Math.atan2(j - s.y, k - s.x);
        const wave =
          1 +
          0.112 * Math.sin(5 * a + s.phase) +
          0.072 * Math.cos(8 * a - s.phase + 0.4) +
          0.042 * Math.sin(11 * a + s.phase);
        const cost = f.cost + (k === x || j === y ? 1 : Math.SQRT2) / (s.rate * wave);
        this.push({ i, source: s, cost });
      }
    }
  }
  private grow(amount: number) {
    while (amount > 0 && this.heap.length) {
      const f = this.pop();
      if (this.protected(f.i)) {
        this.paused.push(f);
        continue;
      }
      this.cost = f.cost;
      this.bits[f.i >> 3] = this.bits[f.i >> 3]! | (1 << (f.i & 7));
      this.queued[f.i] = 0;
      this.order[this.size++] = f.i;
      this.owners[f.i] = f.source.id;
      this.spread(f);
      amount--;
    }
  }
  advance(seconds: number, target: number, hider: Point, clear: (p: Point) => boolean, penalty = false) {
    // A Hide miss removes ground immediately without advancing the timed
    // spawn schedule. The first miss can also be the first shrink of a round.
    if (seconds <= 0 && !penalty) return;
    this.prepare();
    if (this.hider[0] !== hider[0] || this.hider[1] !== hider[1]) {
      this.hider = hider;
      for (const f of this.paused) this.push({ ...f, cost: this.cost + 1 / f.source.rate });
      this.paused = [];
    }
    const end = this.elapsed + seconds;
    const amount = Math.max(0, target - this.budget);
    let spent = 0;
    while (this.next <= end + 1e-9) {
      const due = seconds === 0 ? 0 : Math.round(amount * clamp((this.next - this.elapsed) / seconds));
      this.grow(due - spent);
      spent = due;
      if (this.next === 0) {
        for (let q = 0; q < 4; q++) {
          if (!this.start(clear, q)) break;
        }
      } else this.start(clear);
      this.next += 60 / this.rules.perMinute;
    }
    this.grow(amount - spent);
    this.budget = target;
    this.elapsed = end;
  }
  restore(target: number) {
    this.budget = target;
    if (this.count <= target) return;
    // Undo the newest coverage first. Rebuild the frontier lazily on the
    // next shrink so continuous motion does not repeatedly scan the map.
    while (this.count > target) {
      const i = this.order[--this.size]!;
      this.bits[i >> 3] = this.bits[i >> 3]! & ~(1 << (i & 7));
    }
    this.rebuild = true;
  }
  private rebuild = false;
  private prepare() {
    if (!this.rebuild) return;
    this.rebuild = false;
    this.heap = [];
    this.paused = [];
    this.queued.fill(0);
    this.cost = 0;
    for (let j = 0; j < this.size; j++) {
      const i = this.order[j]!;
      this.spread({ i, source: this.sources[this.owners[i]!]!, cost: 0 });
    }
    if (!this.count) {
      this.sources = [];
      this.next = this.elapsed = 0;
    }
  }
}
