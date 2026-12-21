import { Islands, coveredCells } from "./islands.js";
import {
  add,
  sub,
  dot,
  cross,
  length,
  mul,
  distance,
  foot,
  half,
  minimum,
  full,
  clamp,
  boundary,
  narrow,
  insideOutline,
  type Point,
} from "./geometry.js";
import type { HideRules } from "./hide.js";
import { Trail, type Terrain } from "./trail.js";

export const defaults = {
  sensitivity: 12 * foot,
  permanentQuestions: true,
  permanentShrink: true,
  requireNewGround: true,
  showHiderRoute: false,
  corridorWidth: 30 * foot,
  delay: 0.5,
  initialClosing: 100 * foot,
  finalClosing: 15 * foot,
  recession: 12,
  endClosing: 200 * foot,
  trigger: 250 * foot,
  endDelay: 0.5,
  endExpansion: 40 * foot,
};
export type Settings = typeof defaults;
export type Mode = "Auto" | "Chase" | "Endgame";
export class Detector {
  private history: { point: Point; time: number }[] = [];
  private anchor: Point | undefined;
  private previous: Point | undefined;
  private quiet = 0;
  private previousHidePoint: Point | undefined;
  accept(point: Point, time: number, accuracy: number, speed?: number, hide = false) {
    const last = this.history.at(-1);
    if (last && time <= last.time) return;
    if (last && time - last.time > 3) {
      this.previous = this.anchor = this.previousHidePoint = undefined;
      this.quiet = 0;
    }
    this.history = this.history.filter((f) => time - f.time <= 2);
    this.history.push({ point, time });
    const estimate = mul(
      this.history.reduce<Point>((sum, f) => add(sum, f.point), [0, 0]),
      1 / this.history.length,
    );
    // In Hide a slow walk counts. Use the entire recent window when speed
    // is unavailable, so frequent fixes don't turn a walk into tiny stops.
    const first = this.history[0]!;
    const slow = hide
      ? speed === undefined
        ? distance(point, first.point) < 0.6
        : speed < 0.1
      : speed === undefined ? distance(estimate, this.previous ?? estimate) < 0.6 : speed < 0.35;
    this.previous = estimate;
    this.quiet = slow ? this.quiet + 1 : 0;
    if (!this.anchor || (!slow && distance(estimate, this.anchor) > clamp(accuracy * 0.5, 1.5, 8)))
      this.anchor = estimate;
    if (hide && slow && this.previousHidePoint) {
      return { point: this.previousHidePoint, stopped: true };
    }
    if (hide) this.previousHidePoint = estimate;
    return { point: slow ? this.anchor : estimate, stopped: this.quiet >= 2 };
  }
}

export class Engine {
  hide?: HideRules;
  islands?: Islands;
  get activeIslands() {
    return this.zone && !this.settings.permanentShrink ? undefined : this.islands;
  }
  private islandTarget() {
    if (this.radius >= full) return 0;
    return coveredCells(this.fixedOutline.length ? this.fixedOutline :
      boundary(this.host, this.radius, this.limit, this.seed));
  }
  moveMs = 0;
  freeMove = false;
  get moving() { return this.traveling; }

  private shrinkTo(radius: number, activeSeconds?: number) {
    const before = this.radius;
    this.radius = Math.max(this.settings.trigger, radius);
    if (this.radius >= before) return;
    if (this.hide || this.settings.permanentShrink)
      this.fixedOutline = narrow(this.fixedOutline, this.host, this.radius, this.limit, this.seed);
    if (this.islands) {
      this.islands.advance(activeSeconds ?? 0, this.islandTarget(), this.host,
        p => this.questionClear(p, p), activeSeconds === undefined);
    }
  }

  private closeArea(elapsed: number, initial: number, final: number) {
    const trigger = this.settings.trigger;
    const slope = (initial - final) / (full - trigger);
    const speed = final + slope * (this.radius - trigger);
    const change = slope === 0 ? speed * elapsed : -speed * Math.expm1(-slope * elapsed) / slope;
    const radius = this.radius - change;
    const active = radius <= trigger && this.radius > trigger
      ? (slope === 0 ? (this.radius - trigger) / speed : Math.log(speed / final) / slope)
      : elapsed;
    this.shrinkTo(radius, active);
  }

  miss(count: number) {
    if (count >= 4) this.enter();
    else this.shrinkTo(this.radius * [1, 0.9487, 0.8944, 0.5][count]!);
  }

  fixedOutline: Point[] = [];
  questionLimits: { center: Point; yes: boolean; radiusM?: number; direction?: string }[] = [];
  blocked = false;
  permits(p: Point) {
    if (this.islands) {
      if (this.activeIslands && !this.islands.permits(this.host, p)) return false;
    } else if (!insideOutline(this.fixedOutline, p)) return false;
    return this.questionClear(p, this.host);
  }
  private questionClear(p: Point, from: Point) {
    return this.questionLimits.every(({ center, yes, radiusM, direction }) => {
      if (radiusM) {
        // A drag may cross an excluded disk even when both endpoints are legal.
        if (yes) return distance(p, center) <= radiusM;
        const step = sub(p, from);
        const t = clamp(dot(sub(center, from), step) / Math.max(1e-12, dot(step, step)));
        return distance(add(from, mul(step, t)), center) > radiusM;
      }
      return (direction === "North" ? p[1] < center[1] : p[0] > center[0]) === yes;
    });
  }
  overdue = false;
  host: Point = [-440, -460];
  seeker: Point = [368, 420];
  radius = full;
  zone: Point | undefined;
  mode: Mode = "Auto";
  trail = new Trail();
  gps = false;
  private anchor = this.host;
  private direction: Point = [0.8, 0.6];
  private traveling = false;
  private terrain: Terrain = "fresh";
  private furthest = 0;
  private remainder = 0;
  private pending = 0;
  private idle: number;
  private last = 0;
  limit: number;
  constructor(
    readonly seed: number,
    public settings = { ...defaults },
  ) {
    this.limit = settings.trigger;
    this.idle = settings.delay;
  }
  get phase() {
    return this.zone ? "endgame" : "chase";
  }
  get outside() {
    return !!this.zone && distance(this.zone, this.host) > this.limit + 1e-9;
  }
  get points() {
    if (this.islands && !this.zone) return [];
    if (!this.zone && this.fixedOutline.length) return this.fixedOutline;
    return boundary(this.host, this.radius, this.limit, this.seed, this.zone);
  }
  get separation() {
    return distance(this.host, this.seeker);
  }
  tune(s: Settings, playing: boolean) {
    const old = this.settings;
    this.settings = s;
    if (!s.permanentQuestions) this.questionLimits = [];
    if (old.permanentQuestions !== s.permanentQuestions || old.permanentShrink !== s.permanentShrink)
      this.blocked = false;
    if (!s.permanentShrink) this.fixedOutline = [];
    if (!this.zone && s.permanentShrink && !old.permanentShrink && this.radius < full)
      this.fixedOutline = narrow([], this.host, this.radius, s.trigger, this.seed);
    if (!this.zone) {
      if (old.requireNewGround !== s.requireNewGround || old.corridorWidth !== s.corridorWidth)
        this.restart();
      this.radius = Math.max(this.radius, s.trigger);
      this.limit = s.trigger;
      if (this.islands && !s.permanentShrink && old.trigger !== s.trigger)
        this.islands.restore(this.islandTarget());
    }
    if (playing) this.check();
  }
  select(mode: Mode) {
    this.mode = mode;
    if (mode === "Endgame" || (mode === "Auto" && this.separation <= this.settings.trigger))
      this.enter();
    else if (this.zone) {
      this.zone = undefined;
      this.limit = this.settings.trigger;
      this.radius = Math.max(this.limit, this.radius);
      this.restart();
    }
  }
  check() {
    if (this.mode === "Auto" && this.separation <= this.settings.trigger) this.enter();
  }
  private enter() {
    if (this.zone) return;
    this.trail = new Trail();
    this.overdue = false;
    this.moveMs = 0;
    this.freeMove = false;
    this.zone = this.host;
    this.radius = this.limit = this.settings.trigger;
    this.restart();
  }
  resume(time: number) {
    this.last = time;
    this.restart();
    this.remainder = 0;
    if (this.radius === full) this.idle = this.settings.delay;
  }
  restart(keepOverlap = false) {
    this.terrain = "fresh";
    if (!keepOverlap) this.trail.overlap = 0;
    this.anchor = this.host;
    this.pending = this.furthest = this.idle = 0;
    this.traveling = false;
  }
  stop() {
    if (!this.traveling) return;
    if (this.terrain !== "fresh") {
      const elapsed = this.idle;
      this.restart(true);
      this.idle = elapsed;
    } else if (!this.zone && this.furthest < this.settings.sensitivity) {
      this.traveling = false;
      this.idle = 0;
    } else this.restart();
  }
  // Reflect automatic movement at the square edges without touching Chase state.
  freeTravel(seconds: number, mph: number) {
    const next: Point = [...this.host];
    for (const i of [0, 1] as const) {
      const x = this.host[i] + this.direction[i] * mph * 0.44704 * seconds;
      if (Math.abs(x) <= half) { next[i] = x; continue; }
      const span = 4 * half;
      const offset = ((x + half) % span + span) % span;
      next[i] = half - Math.abs(offset - 2 * half);
      if (offset > 2 * half) this.direction[i] *= -1;
    }
    this.host = next;
  }
  advance(time: number, mph?: number) {
    const dt = Math.max(0, time - this.last);
    this.last = Math.max(time, this.last);
    if (mph && dt > 0) {
      const step = 1 / 60;
      this.remainder += dt;
      while (this.remainder + 1e-10 >= step) {
        this.remainder -= step;
        const p = add(this.host, mul(this.direction, mph * 0.44704 * step));
        if (Math.abs(p[0]) > half) this.direction[0] *= -1;
        if (Math.abs(p[1]) > half) this.direction[1] *= -1;
        if (!this.zone) this.traveling = true;
        this.integrate(step);
        if (!this.permits(p)) this.direction = mul(this.direction, -1);
        this.move(true, [clamp(p[0], -half, half), clamp(p[1], -half, half)]);
      }
    } else if (!mph) {
      this.remainder = 0;
      if (mph === 0) this.stop();
      this.integrate(dt);
    }
  }
  private integrate(dt: number) {
    if (this.outside) return;
    const s = this.settings;
    if (this.hide && !this.zone) {
      if (!this.traveling || this.freeMove) return;
      const paid = Math.min(this.moveMs, dt * 1000);
      this.moveMs -= paid;
      const elapsed = dt - paid / 1000;
      if (elapsed <= 1e-10) return;
      this.closeArea(elapsed, this.hide.initial * foot, this.hide.final * foot);
      return;
    }
    if (this.overdue && this.zone) {
      this.radius = Math.max(minimum, this.radius - s.endClosing * dt);
      return;
    }
    if (!this.overdue && this.traveling && this.terrain !== "retracing") {
      if (this.zone) {
        if (this.gps) this.pending += dt;
        else this.radius = Math.max(minimum, this.radius - s.endClosing * dt);
      }
      return;
    }
    this.idle += dt;
    if (this.zone) {
      this.radius = Math.min(
        this.limit,
        this.radius + s.endExpansion * clamp(this.idle - s.endDelay, 0, dt),
      );
    } else {
      const elapsed = this.overdue ? dt : clamp(this.idle - s.delay, 0, dt);
      this.closeArea(elapsed, s.initialClosing, s.finalClosing);
    }
  }
  move(host: boolean, p: Point, jump = false) {
    if (host) {
      this.blocked = !this.permits(p);
      if (this.blocked) {
        this.stop();
        return;
      }
    }
    const old = host ? this.host : this.seeker,
      other = host ? this.seeker : this.host;
    const step = sub(p, old),
      delta = sub(other, old),
      d = length(step);
    // Lock the fixed zone at first contact even when the hider crosses in one update.
    if (host && !jump && !this.zone && this.mode === "Auto" && d > 0) {
      const dir = mul(step, 1 / d);
      const contact = dot(delta, dir) - Math.sqrt(this.limit ** 2 - cross(delta, dir) ** 2);
      if (contact >= 0 && contact <= d) {
        this.host = add(old, mul(dir, contact));
        this.enter();
      }
    }
    if (host) this.moveHost(old, p, jump);
    else this.seeker = p;
    const fraction = jump ? 1 : clamp(dot(delta, step) / Math.max(1e-12, dot(step, step)));
    if (
      this.mode === "Auto" &&
      distance(add(old, mul(step, fraction)), other) <= this.settings.trigger
    )
      this.enter();
  }
  private moveHost(old: Point, p: Point, jump: boolean) {
    const wasOutside = this.outside;
    this.host = p;
    if (this.outside || wasOutside) {
      this.radius = minimum;
      this.restart();
      this.traveling = !this.outside && !jump;
      return;
    }
    if (jump) {
      this.restart();
      return;
    }
    const s = this.settings,
      d = distance(p, this.anchor);
    if (this.zone) {
      if (this.gps) {
        this.radius = Math.max(minimum, this.radius - this.pending * s.endClosing);
        this.pending = 0;
      }
      if (d > 15 * foot) {
        this.traveling = true;
        this.idle = 0;
      }
      return;
    }
    if (this.hide) {
      if (distance(old, p) > 1e-8) this.traveling = true;
      return;
    }
    if (
      distance(old, p) <= 1e-8 ||
      (!this.traveling && d <= Math.min(1, s.sensitivity) && this.furthest === 0)
    )
      return;
    const start = !this.traveling && !this.furthest ? this.anchor : old;
    const passage = this.trail.travel(start, p, s.corridorWidth, s.requireNewGround);
    const wasOnRoute = this.terrain !== "fresh";
    this.terrain = passage.terrain;
    const progress = wasOnRoute
      ? passage.fresh
      : Math.min(passage.fresh, Math.max(0, d - this.furthest));
    if (!this.overdue && !s.permanentShrink && progress > 0) {
      this.radius = Math.min(full, this.radius + progress * s.recession);
      this.islands?.restore(this.islandTarget());
    }
    if (this.terrain !== "fresh" || wasOnRoute || progress > 0) {
      this.traveling = true;
      if (this.terrain !== "retracing") this.idle = 0;
      if (wasOnRoute || this.terrain !== "fresh" || d > Math.max(30, s.sensitivity * 4)) {
        this.anchor = p;
        this.furthest = 0;
      } else this.furthest = d;
    }
  }
}
