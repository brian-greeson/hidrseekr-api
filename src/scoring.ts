import type { Message } from "./game.js";

export type RoundResult = {
  number: number;
  hider: 1 | 2;
  started: number;
  ended: number;
  outcome: "completed" | "interrupted";
  hidingMs: number;
};

// Player numbers stay with the phones. The relay's "host" is the current hider.
export class Scoring {
  names = { 1: "Player-1", 2: "Player-2" };
  private totals = { 1: 0, 2: 0 };
  round = 1;
  get hider() {
    return this.round % 2 ? 1 : 2;
  }
  player(role: "host" | "seeker") {
    return role === "host" ? this.hider : this.hider === 1 ? 2 : 1;
  }

  private completed: RoundResult[] = [];
  private started?: number;
  private frozen?: number;
  private received?: number;
  start(now: number) {
    this.started = now;
  }
  reset() {
    delete this.started;
    this.release();
  }
  private result(activeMs: number, now: number, outcome: RoundResult["outcome"]): RoundResult {
    // The relay clock has sub-millisecond precision. Carry fractions across rounds.
    const prior = this.totals[this.hider];
    return {
      number: this.round,
      hider: this.hider,
      started: this.started!,
      ended: outcome === "completed" ? (this.received ?? now) : now,
      outcome,
      hidingMs: Math.floor(prior + (this.frozen ?? activeMs)) - Math.floor(prior),
    };
  }
  history(activeMs: number, now: number) {
    const rounds = [...this.completed];
    if (this.started !== undefined) rounds.push(this.result(activeMs, now, "interrupted"));
    const players = ([1, 2] as const).map((id) => ({
      id,
      hidingMs: Math.floor(this.total(id, activeMs)),
    }));
    return { rounds, players };
  }
  private total(id: 1 | 2, activeMs: number) {
    return this.totals[id] + (id === this.hider ? (this.frozen ?? activeMs) : 0);
  }
  // Freeze at receipt, before JPEG processing and storage. The active clock
  // keeps running, so a rejection or failed upload needs no time adjustment.
  freeze(activeMs: number, now?: number) {
    if (now !== undefined) this.received = now;
    this.frozen = activeMs;
  }
  release() {
    delete this.frozen;
    delete this.received;
  }
  confirm(activeMs: number, now = Date.now()) {
    if (this.started !== undefined) this.completed.push(this.result(activeMs, now, "completed"));
    delete this.started;
    this.totals[this.hider] += this.frozen ?? activeMs;
    this.release();
  }

  board(activeMs: number) {
    const hider = this.hider;
    const players = ([1, 2] as const)
      .map((id) => ({
        id,
        name: this.names[id],
        seconds: Math.floor(this.total(id, activeMs) / 1000),
      }))
      .sort((a, b) => b.seconds - a.seconds || a.id - b.id);
    return { round: this.round, hider, players };
  }
}

export function playerName(m: Message, id: 1 | 2) {
  if (m.name !== undefined && (typeof m.name !== "string" || m.name.length > 128)) return;
  return (
    m.name?.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, "").trim() ||
    "Player-" + id
  );
}
