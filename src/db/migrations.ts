import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { Client, PoolClient } from "pg";

const config = {
  migrationsFolder: "./drizzle",
  migrationsSchema: "public",
  migrationsTable: "__hidrseekr_migrations",
};

// Use one dedicated connection. The lock covers Drizzle's ledger read as well as its writes.
export async function migrateHistory(client: Client | PoolClient, emptyOnly = false) {
  await client.query("SET search_path TO public");
  await client.query("SET lock_timeout TO '10s'");
  await client.query("SELECT pg_advisory_lock(17353214)");
  try {
    if (emptyOnly) {
      const existing = await client.query(
        "SELECT to_regclass('public.phase1_games') AS games, to_regclass('public.phase1_players') AS players",
      );
      if (existing.rows[0].games || existing.rows[0].players) return false;
    }
    const files = readMigrationFiles(config);
    if (!files.length) throw new Error("Missing migration files");
    async function verifyLedger() {
      const { rows } = await client.query(
        "SELECT hash, created_at FROM public.__hidrseekr_migrations ORDER BY id",
      );
      if (
        rows.some(
          (row, i) =>
            row.hash !== files[i]?.hash || Number(row.created_at) !== files[i]?.folderMillis,
        )
      )
        throw new Error("Migration history differs from checked-in files");
      return rows.length;
    }
    const ledger = await client.query(
      "SELECT to_regclass('public.__hidrseekr_migrations') AS name",
    );
    const before = ledger.rows[0].name ? await verifyLedger() : 0;
    await migrate(drizzle(client), config);
    if ((await verifyLedger()) !== files.length) throw new Error("Incomplete migration history");
    await client.query(
      "SELECT id, started, ended, rounds, reason FROM public.phase1_games LIMIT 0",
    );
    await client.query(
      "SELECT game_id, role, messages, player_name, hiding_seconds FROM public.phase1_players LIMIT 0",
    );
    console.log(
      `History ready. Applied ${files.length - before} migrations, verified ${files.length}.`,
    );
    return true;
  } finally {
    await client.query("SELECT pg_advisory_unlock(17353214)");
  }
}
