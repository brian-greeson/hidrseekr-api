import { Redis } from "ioredis";
import { serialize, deserialize } from "node:v8";
import { Game, Player } from "./game.js";
import { Detector, Engine } from "./engine.js";
import { Questions } from "./questions.js";
import { HeadStart } from "./head-start.js";
import { Scoring } from "./scoring.js";
import { Islands } from "./islands.js";
import type { Session, Summary } from "./sessions.js";

export const absenceMs = 4 * 3600_000;

// V8 preserves the mask buffers, typed arrays, Maps, Sets and infinite deadlines.
// Only restore known domain classes. Never serialize sockets or live callbacks.
export function snapshot(s: Session, at: number, archive?: Summary) {
  const { id, tokens, game, started, photos, hostMessages, seekerMessages, deadline, revision } = s;
  return serialize({
    version: 1,
    leaveToken: s.leaveToken,
    revision,
    id,
    at,
    archive,
    tokens,
    started,
    photos,
    hostMessages,
    seekerMessages,
    deadline,
    game,
  });
}
export function decode(bytes: Buffer) {
  const data = deserialize(bytes) as Pick<
    Session,
    | "id"
    | "revision"
    | "leaveToken"
    | "tokens"
    | "game"
    | "started"
    | "photos"
    | "hostMessages"
    | "seekerMessages"
    | "deadline"
  > & { version: number; at: number; archive?: Summary };
  if (data.version !== 1) throw Error("Unsupported game snapshot");
  const g = data.game;
  Object.setPrototypeOf(g, Game.prototype);
  Object.setPrototypeOf(g.engine, Engine.prototype);
  if (g.engine.islands) Object.setPrototypeOf(g.engine.islands, Islands.prototype);
  if (g.headStart) Object.setPrototypeOf(g.headStart, HeadStart.prototype);
  Object.setPrototypeOf(g.questions, Questions.prototype);
  Object.setPrototypeOf(g.scoring, Scoring.prototype);
  for (const p of Object.values(g.players)) {
    Object.setPrototypeOf(p, Player.prototype);
    Object.setPrototypeOf(p.detector, Detector.prototype);
  }
  return data;
}

export type CleanupRun = { at: number; cleared: number; failed: boolean };
export type PendingArchive = { summary: Summary; photoKeys: string[] };

export class Recovery {
  private db: Redis;
  constructor(
    url: string,
    private key = "hidrseekr:games:v1",
  ) {
    this.db = new Redis(url, {
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      commandTimeout: 5000,
    });
    this.db.on("error", () => console.error("Valkey unavailable"));
  }
  async load() {
    const rows = await this.db.hgetallBuffer(this.key);
    return Object.values(rows).map(decode);
  }
  async write(id: string, revision: number, bytes: Buffer) {
    // Compare revisions atomically. A delayed routine snapshot cannot replace a decision.
    const ok = await this.db.eval(
      `
      local old = redis.call('HGET', KEYS[2], ARGV[1])
      if old and tonumber(old) > tonumber(ARGV[2]) then return 0 end
      redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
      redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
      return 1`,
      2,
      this.key,
      this.key + ":revision",
      id,
      revision,
      bytes,
    );
    if (!ok) throw Error("Stale session writer");
  }
  async lastCleanup(): Promise<CleanupRun | undefined> {
    const text = await this.db.get(this.key + ":cleanup");
    if (!text) return;
    const run = JSON.parse(text);
    if (Number.isFinite(run?.at) && Number.isSafeInteger(run.cleared) && typeof run.failed === "boolean")
      return run;
  }

  async recordCleanup(run: CleanupRun) {
    await this.db.set(this.key + ":cleanup", JSON.stringify(run));
  }

  async snapshotCount() {
    return this.db.hlen(this.key);
  }

  async loadArchives() {
    const rows = await this.db.hgetallBuffer(this.key + ":archives");
    return Object.values(rows).map((bytes) => deserialize(bytes) as PendingArchive);
  }

  // Never recreate an archive that finished while the administrator was reviewing it.
  async compact(archive: PendingArchive, revision: number) {
    const moved = await this.db.eval(
      `
      if redis.call('HGET', KEYS[2], ARGV[1]) ~= ARGV[2] then return 0 end
      if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end
      redis.call('HSET', KEYS[3], ARGV[1], ARGV[3])
      redis.call('HDEL', KEYS[1], ARGV[1])
      redis.call('HDEL', KEYS[2], ARGV[1])
      return 1`,
      3,
      this.key,
      this.key + ":revision",
      this.key + ":archives",
      archive.summary.id,
      revision,
      serialize({ summary: archive.summary, photoKeys: archive.photoKeys }),
    );
    return moved === 1;
  }

  async remove(id: string) {
    await this.db
      .multi()
      .hdel(this.key, id)
      .hdel(this.key + ":revision", id)
      .hdel(this.key + ":archives", id)
      .exec();
  }
  close() {
    this.db.disconnect();
  }
}
