import { randomInt, randomUUID } from "node:crypto";
import { foot, type Point } from "./geometry.js";
import type { Engine } from "./engine.js";

const fiveMinutesMs = 300_000;
const photos = ["street", "business", "feet", "selfie", "random"];
type Prompt = { id: string; card: string; direction?: string; radiusM?: number };
type Answer = Prompt & { permanent?: boolean; at: number; yes?: boolean; center?: Point };

export class Questions {
  elapsedMs = 0;
  open?: Prompt;
  private declined?: Prompt;
  dueMs = Infinity;
  used = new Set<string>();
  cooldown = new Map<string, number>();
  history: Answer[] = [];
  sent = 0;
  private endgame = false;

  sync(g: Engine) {
    if (this.endgame !== !!g.zone) {
      this.endgame = !!g.zone;
      delete this.declined;
      this.used.clear();
      this.cooldown.clear();
      this.close();
    }
    g.overdue = this.elapsedMs >= this.dueMs;
  }
  private close() {
    delete this.open;
    this.dueMs = Infinity;
  }
  ask(card: string, axis?: unknown) {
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
    this.dueMs = this.elapsedMs + fiveMinutesMs;
    return true;
  }
  isPhoto(id: string) {
    return this.open?.id === id && photos.includes(this.open.card);
  }
  preview(g: Engine) {
    const q = this.open;
    if (q?.radiusM) return g.separation <= q.radiusM;
    if (q?.card === "direction")
      return q.direction === "North" ? g.host[1] < g.seeker[1] : g.host[0] > g.seeker[0];
    return undefined;
  }
  answer(g: Engine, id: string, action: "submit" | "cantAnswer" | "photo", now: number) {
    const q = this.open;
    if (!q || q.id !== id) return false;
    if (action === "cantAnswer") this.declined = q;
    else {
      if (this.isPhoto(id) !== (action === "photo")) return false;
      const answer: Answer = { ...q, at: now };
      if (action === "photo") this.cooldown.set(q.card, this.elapsedMs + fiveMinutesMs);
      else {
        answer.yes = this.preview(g)!;
        answer.center = [...g.seeker];
        answer.permanent = g.settings.permanentQuestions;
        if (answer.permanent)
          g.questionLimits.push({ ...q, center: answer.center, yes: answer.yes });
        this.used.add(q.card);
      }
      this.history.push(answer);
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
      remaining: this.open ? Math.max(0, Math.ceil((this.dueMs - this.elapsedMs) / 1000)) : 0,
    };
  }
}
