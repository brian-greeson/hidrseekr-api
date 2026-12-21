import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import type { Summary } from "./sessions.js";

const current = {
  phase1_games: "id started ended rounds reason",
  phase1_players: "game_id role messages player_name hiding_seconds",
};

async function detect(db: NodePgDatabase) {
  const { rows } = await db.execute<{ name: string; columns: string[] }>(sql`
    SELECT c.relname AS name, array_agg(a.attname::text ORDER BY a.attnum) AS columns
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
    WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
    AND a.attnum>0 AND NOT a.attisdropped GROUP BY c.relname`);
  const names = new Map(rows.map((r) => [r.name, r.columns]));
  const matches = (schema: Record<string, string>) =>
    Object.entries(schema).every(([k, v]) => {
      const cols = names.get(k);
      return (
        cols &&
        cols.length === v.split(" ").length &&
        v.split(" ").every((col) => cols.includes(col))
      );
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
    if (!this.db) return false;
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(17353214)`);
      if ((await detect(tx)) !== "empty") return false;
      await tx.execute(sql`CREATE TABLE public.phase1_games (
        id uuid PRIMARY KEY, started timestamptz NOT NULL, ended timestamptz NOT NULL,
        rounds integer NOT NULL, reason text NOT NULL)`);
      await tx.execute(sql`CREATE TABLE public.phase1_players (
        game_id uuid REFERENCES public.phase1_games(id), role text NOT NULL,
        messages integer NOT NULL, player_name text, hiding_seconds integer, PRIMARY KEY(game_id,role))`);
      return true;
    });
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
        const owner = game.players.find(p => p.id === 1)!;
        const guest = game.players.find(p => p.id === 2)!;
        await tx.execute(sql`INSERT INTO public.phase1_games (id,started,ended,rounds,reason)
        VALUES (${game.id},${new Date(game.started).toISOString()},${new Date(game.ended).toISOString()},${game.rounds},${game.reason})`);
        await tx.execute(sql`INSERT INTO public.phase1_players (game_id,role,messages,player_name,hiding_seconds)
        VALUES (${game.id},'host',${game.hostMessages},${owner.name},${owner.seconds}),
               (${game.id},'seeker',${game.seekerMessages},${guest.name},${guest.seconds})`);
      })
      .catch(() => {
        this.failures++;
        console.error("Game summary could not be saved");
      });
  }
}
