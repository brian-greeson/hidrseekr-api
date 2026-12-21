import type { Message } from "./game.js";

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

  // Freeze at receipt, before JPEG processing and storage. The active clock
  // keeps running, so a rejection or failed upload needs no time adjustment.
  private frozen?: number;
  freeze(activeMs: number) {
    this.frozen = activeMs;
  }
  release() {
    delete this.frozen;
  }
  confirm(activeMs: number) {
    this.totals[this.hider] += this.frozen ?? activeMs;
    this.release();
  }

  board(activeMs: number) {
    const hider = this.hider;
    const players = ([1, 2] as const)
      .map((id) => ({
        id,
        name: this.names[id],
        seconds: Math.floor(
          (this.totals[id] + (id === hider ? (this.frozen ?? activeMs) : 0)) / 1000,
        ),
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
