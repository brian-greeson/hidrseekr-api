import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import type { Summary } from "./sessions.js";

const legacy = {
  players:
    "player_id apple_subject display_name avatar_url notification_preferences email created_at updated_at last_login",
  player_passwords: "player_id password created_at updated_at",
  app_sessions: "session_id player_id expires_at created_at",
  game_members: "game_id player_id joined_at",
  games:
    "game_id title invite_code invite_token invite_link host_id state currentRoundId game_end game_start rules rules_schema created_at updated_at location",
  rounds: "game_id hider_id hider_score round_start round_end created_at updated_at",
  migration_locks: "id note",
};
const current = {
  phase1_games: "id started ended rounds reason",
  phase1_players: "game_id role messages",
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
  const hasOld = Object.keys(legacy).some((k) => names.has(k));
  const hasNew = Object.keys(current).some((k) => names.has(k));
  if (!hasNew && matches(legacy)) return "legacy";
  if (!hasOld && matches(current)) return "ready";
  if (!hasOld && !hasNew && [...names.keys()].every((k) => k === "spatial_ref_sys")) return "empty";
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
    if (status !== "ready")
      return { status, tables: status === "legacy" ? Object.keys(legacy) : [] };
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

  async setup(expected: "legacy" | "empty") {
    if (!this.db) return false;
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(17353214)`);
      if ((await detect(tx)) !== expected) return false;
      if (expected === "legacy") {
        await tx.execute(sql`LOCK TABLE public.app_sessions,public.player_passwords,public.game_members,
          public.games,public.rounds,public.players,public.migration_locks IN ACCESS EXCLUSIVE MODE`);
        if ((await detect(tx)) !== "legacy") return false;
        await tx.execute(sql`DROP TABLE public.app_sessions,public.player_passwords,public.game_members,
          public.games,public.rounds,public.players,public.migration_locks RESTRICT`);
      }
      await tx.execute(sql`CREATE TABLE public.phase1_games (
        id uuid PRIMARY KEY, started timestamptz NOT NULL, ended timestamptz NOT NULL,
        rounds integer NOT NULL, reason text NOT NULL)`);
      await tx.execute(sql`CREATE TABLE public.phase1_players (
        game_id uuid REFERENCES public.phase1_games(id), role text NOT NULL,
        messages integer NOT NULL, PRIMARY KEY(game_id,role))`);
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
        if ((await detect(tx)) !== "ready") return;
        await tx.execute(sql`INSERT INTO public.phase1_games (id,started,ended,rounds,reason)
        VALUES (${game.id},${new Date(game.started).toISOString()},${new Date(game.ended).toISOString()},${game.rounds},${game.reason})`);
        await tx.execute(sql`INSERT INTO public.phase1_players (game_id,role,messages)
        VALUES (${game.id},'host',${game.hostMessages}),(${game.id},'seeker',${game.seekerMessages})`);
      })
      .catch(() => {
        this.failures++;
        console.error("Game summary could not be saved");
      });
  }
}
