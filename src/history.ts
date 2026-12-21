import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { games, players } from "./db/schema.js";
import { migrateHistory } from "./db/migrations.js";
import { getTableColumns, sql } from "drizzle-orm";
import type { Summary } from "./sessions.js";

const current = {
  phase1_games: Object.values(getTableColumns(games)).map((c) => c.name),
  phase1_players: Object.values(getTableColumns(players)).map((c) => c.name),
};

async function detect(db: NodePgDatabase) {
  const { rows } = await db.execute<{ name: string; columns: string[] }>(sql`
    SELECT c.relname AS name, array_agg(a.attname::text ORDER BY a.attnum) AS columns
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
    WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
    AND a.attnum>0 AND NOT a.attisdropped GROUP BY c.relname`);
  const names = new Map(rows.map((r) => [r.name, r.columns]));
  const matches = (schema: Record<string, string[]>) =>
    Object.entries(schema).every(([k, v]) => {
      const cols = names.get(k);
      return cols && v.every((col) => cols.includes(col));
    });
  if (matches(current)) return "ready";
  if (!Object.keys(current).some((k) => names.has(k))) return "empty";
  return "unknown";
}

export class History {
  private pool?: Pool;
  private db?: NodePgDatabase;
  private failures = 0;
  constructor(url?: string) {
    if (!url) return;
    this.pool = new Pool({
      connectionString: url,
      max: 3,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
    });
    this.pool.on("error", () => console.error("History connection unavailable"));
    this.db = drizzle(this.pool);
  }
  async close() {
    await this.pool?.end();
  }

  async inspect(table: string, page: number) {
    if (!this.db) return { status: "unconfigured" };
    const status = await detect(this.db);
    if (status !== "ready") return { status };
    const source = table === "players" ? sql`public.phase1_players` : sql`public.phase1_games`;
    const order = table === "players" ? sql`game_id, role` : sql`ended DESC,id`;
    const result = await this.db.execute(
      sql`SELECT * FROM ${source} ORDER BY ${order} LIMIT 26 OFFSET ${page * 25}`,
    );
    const counts = await this.db
      .execute(sql`SELECT (SELECT count(*)::int FROM public.phase1_games) AS games,
      (SELECT count(*)::int FROM public.phase1_players) AS players`);
    return {
      status,
      counts: counts.rows[0],
      failedWrites: this.failures,
      rows: result.rows.slice(0, 25),
      more: result.rows.length > 25,
    };
  }

  async setup() {
    if (!this.pool) return false;
    const client = await this.pool.connect();
    try {
      return await migrateHistory(client, true);
    } finally {
      client.release(true);
    }
  }

  save(game: Summary) {
    if (!this.db) return;
    // Never block live play on PostgreSQL, or build an unbounded write queue.
    if (this.pool!.waitingCount >= 32) {
      this.failures++;
      return;
    }
    void this.db
      .transaction(async (tx) => {
        if ((await detect(tx)) !== "ready") throw Error("History schema needs setup");
        await tx.insert(games).values({
          id: game.id,
          started: new Date(game.started),
          ended: new Date(game.ended),
          rounds: game.rounds,
          reason: game.reason,
        });
        await tx.insert(players).values(
          game.players.map((player) => ({
            gameId: game.id,
            role: player.id === 1 ? "host" : "seeker",
            messages: player.id === 1 ? game.hostMessages : game.seekerMessages,
            playerName: player.name,
            hidingSeconds: player.seconds,
          })),
        );
      })
      .catch(() => {
        this.failures++;
        console.error("Game summary could not be saved");
      });
  }
}
