import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { games, players, rounds } from "./db/schema.js";
import { eq, sql } from "drizzle-orm";
import { inspectSchema } from "./db/validate.js";
import type { Summary } from "./sessions.js";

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
    const { status } = await inspectSchema(this.db);
    if (status !== "ready") return { status };
    const query =
      table === "players"
        ? sql`SELECT p.game_id, p.player_number, p.messages, p.hiding_ms,
              coalesce(u.display_name, 'Player-' || p.player_number) AS player_name
            FROM public.game_players p LEFT JOIN public.user_profiles u ON u.user_id=p.user_id
            ORDER BY p.game_id, p.player_number`
        : table === "rounds"
          ? sql`SELECT * FROM public.rounds ORDER BY game_id, round_number`
          : sql`SELECT * FROM public.games ORDER BY ended_at DESC, id`;
    const result = await this.db.execute(sql`${query} LIMIT 26 OFFSET ${page * 25}`);
    const counts = await this.db
      .execute(sql`SELECT (SELECT count(*)::int FROM public.games) AS games,
      (SELECT count(*)::int FROM public.game_players) AS players,
      (SELECT count(*)::int FROM public.rounds) AS rounds`);
    return {
      status,
      counts: counts.rows[0],
      failedWrites: this.failures,
      rows: result.rows.slice(0, 25),
      more: result.rows.length > 25,
    };
  }

  async save(game: Summary): Promise<boolean> {
    if (!this.db) return false;
    // Never block live play on PostgreSQL, or build an unbounded write queue.
    if (this.pool!.waitingCount >= 32) {
      this.failures++;
      return false;
    }
    return this.db
      .transaction(async (tx) => {
        if ((await inspectSchema(tx)).status !== "ready")
          throw Error("History schema is not ready");
        const inserted = await tx
          .insert(games)
          .values({
            id: game.id,
            started: new Date(game.started),
            ended: new Date(game.ended),
            host: 1,
            roundCount: game.rounds.length,
            reason: game.reason,
          })
          .onConflictDoNothing()
          .returning({ id: games.id });
        if (!inserted.length) {
          const [row] = await tx.select().from(games).where(eq(games.id, game.id));
          const savedPlayers = await tx.select().from(players).where(eq(players.gameId, game.id));
          const savedRounds = await tx.select().from(rounds).where(eq(rounds.gameId, game.id));
          if (
            !row ||
            row.started.getTime() !== Math.trunc(game.started) ||
            row.ended.getTime() !== Math.trunc(game.ended) ||
            row.reason !== game.reason ||
            row.roundCount !== game.rounds.length ||
            savedPlayers.length !== game.players.length ||
            savedRounds.length !== game.rounds.length ||
            !game.players.every((p) =>
              savedPlayers.some(
                (x) =>
                  x.number === p.id &&
                  x.hidingMs === p.hidingMs &&
                  x.messages === (p.id === 1 ? game.hostMessages : game.seekerMessages),
              ),
            ) ||
            !game.rounds.every((r) =>
              savedRounds.some(
                (x) =>
                  x.number === r.number &&
                  x.hider === r.hider &&
                  x.hidingMs === r.hidingMs &&
                  x.outcome === r.outcome &&
                  x.started.getTime() === Math.trunc(r.started) &&
                  x.ended.getTime() === Math.trunc(r.ended),
              ),
            )
          )
            throw Error("Archive conflict");
          return true;
        }
        await tx.insert(players).values(
          game.players.map((player) => ({
            gameId: game.id,
            number: player.id,
            messages: player.id === 1 ? game.hostMessages : game.seekerMessages,
            hidingMs: player.hidingMs,
          })),
        );
        if (game.rounds.length)
          await tx.insert(rounds).values(
            game.rounds.map((round) => ({
              ...round,
              gameId: game.id,
              started: new Date(round.started),
              ended: new Date(round.ended),
            })),
          );
        return true;
      })
      .catch(() => {
        this.failures++;
        console.error("Game summary could not be saved");
        return false;
      });
  }
}
