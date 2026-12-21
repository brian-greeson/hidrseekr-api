import { distance, type Point } from './geometry.js';

export const waitingRadius = 15;
const graceMs = 5000;

// Only active game time reaches this clock. A violation stops the countdown,
// never the scoring clock. The last accepted position remains authoritative.
export class HeadStart {
  private outsideMs = 0;
  private outside = false;
  constructor(
    readonly center: Point,
    private remainingMs: number,
  ) {}

  locate(seeker: Point) {
    this.outside = distance(this.center, seeker) > waitingRadius;
    if (!this.outside) this.outsideMs = 0;
  }

  // Return the portion of this tick spent in Head Start, including any hold.
  advance(dt: number) {
    const running = this.outside ? Math.min(dt, graceMs - this.outsideMs) : dt;
    if (this.remainingMs <= running) {
      const used = this.remainingMs;
      this.remainingMs = 0;
      return used;
    }
    this.remainingMs -= running;
    if (this.outside) this.outsideMs += running;
    return dt;
  }

  get finished() {
    return this.remainingMs === 0;
  }
  get state() {
    return {
      center: this.center,
      radiusM: waitingRadius,
      seconds: Math.ceil(this.remainingMs / 1000),
      violation: this.outsideMs >= graceMs,
    };
  }
}
