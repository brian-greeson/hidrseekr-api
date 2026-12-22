import { randomInt, randomUUID } from "node:crypto";
import { distance, foot, type Point } from "./geometry.js";
import type { Engine } from "./engine.js";

const fiveMinutesMs = 300_000;
const photos = ["street", "business", "feet", "selfie", "random"];
type Prompt = { id: string; card: string; direction?: string; radiusM?: number };
type Answer = Prompt & { permanent?: boolean; at: number; yes?: boolean; center?: Point };

export class Questions {
  misses = 0;
  result?: { id: string; kind: "expired" | "skipped" | "answered"; awardMs?: number };
  elapsedMs = 0;
  open?: Prompt;
  private declined?: Prompt;
  dueMs = Infinity;
  used = new Set<string>();
  cooldown = new Map<string, number>();
  history: Answer[] = [];
  sent = 0;
  private endgame = false;
  pending = false;
  askedAt = 0;
  durationMs = 0;
  center?: Point;
  receipt(id: string, delay: number) {
    if (this.open?.id !== id) return false;
    if (this.pending) {
      this.pending = false;
      this.dueMs = Math.max(this.askedAt, this.elapsedMs - delay) + this.durationMs;
    }
    return true;
  }

  sync(g: Engine): void {
    if (this.endgame !== !!g.zone) {
      this.endgame = !!g.zone;
      delete this.declined;
      this.used.clear();
      this.cooldown.clear();
      this.close();
    }
    if (!g.zone && this.open && this.elapsedMs >= this.dueMs) {
      this.result = { id: this.open.id, kind: "expired" };
      this.close();
      g.miss(++this.misses);
      if (g.zone) return this.sync(g);
    }
    g.freeMove = !!(!g.zone && this.open && !this.pending);
    g.overdue = this.elapsedMs >= this.dueMs;
  }
  private close() {
    delete this.open;
    this.pending = false;
    delete this.center;
    this.dueMs = Infinity;
  }
  ask(card: string, axis?: unknown, minutes = 5, center?: Point, pending = false) {
    if (this.open || this.used.has(card) || (this.cooldown.get(card) ?? 0) > this.elapsedMs)
      return false;
    const q: Prompt = { id: randomUUID(), card };
    if (card === "direction") {
      if (axis !== "North" && axis !== "East") return false;
      q.direction = axis;
    } else if (card === "short" || card === "long") {
      q.radiusM = (this.endgame ? 50 : 1320) * foot * (card === "long" ? 2 : 1);
    } else if (!photos.includes(card)) return false;
    else if (card === "random") q.direction = ["North", "East", "South", "West"][randomInt(4)]!;
    delete this.declined;
    this.open = q;
    if (center) this.center = [...center];
    this.askedAt = this.elapsedMs;
    this.durationMs = minutes * 60_000;
    this.pending = pending;
    this.dueMs = pending ? Infinity : this.elapsedMs + this.durationMs;
    return true;
  }
  isPhoto(id: string) {
    return !this.pending && this.open?.id === id && photos.includes(this.open.card);
  }
  preview(g: Engine) {
    const q = this.open;
    const origin = this.center ?? g.seeker;
    if (q?.radiusM) return distance(g.host, origin) <= q.radiusM;
    if (q?.card === "direction")
      return q.direction === "North" ? g.host[1] < origin[1] : g.host[0] > origin[0];
    return undefined;
  }
  answer(g: Engine, id: string, action: "submit" | "cantAnswer" | "photo", now: number) {
    const q = this.open;
    if (this.pending || !q || q.id !== id) return false;
    if (!g.zone && this.elapsedMs >= this.dueMs) {
      this.sync(g);
      return false;
    }
    if (action === "cantAnswer") this.declined = q;
    else {
      if (this.isPhoto(id) !== (action === "photo")) return false;
      const answer: Answer = { ...q, at: now };
      if (action === "photo") this.cooldown.set(q.card, this.elapsedMs + fiveMinutesMs);
      else {
        answer.yes = this.preview(g)!;
        answer.center = [...(this.center ?? g.seeker)];
        answer.permanent = true;
        g.questionLimits.push({ ...q, center: answer.center, yes: answer.yes });
        this.used.add(q.card);
      }
      this.history.push(answer);
    }
    if (!g.zone) {
      this.misses = 0;
      const awardMs = action === "cantAnswer" ? 0 : this.dueMs - this.elapsedMs;
      this.result = { id, kind: action === "cantAnswer" ? "skipped" : "answered", awardMs };
      g.moveMs += awardMs;
    }
    this.close();
    this.sync(g);
    return true;
  }
  state() {
    const cooldown: Record<string, number> = {};
    for (const [card, until] of this.cooldown)
      if (until > this.elapsedMs) cooldown[card] = Math.ceil((until - this.elapsedMs) / 1000);
    return {
      open: this.open,
      declined: this.declined,
      used: [...this.used],
      cooldown,
      ...(this.pending && { pending: true }),
      remaining: this.pending
        ? this.durationMs / 1000
        : this.open
          ? Math.max(0, Math.ceil((this.dueMs - this.elapsedMs) / 1000))
          : 0,
    };
  }
}
