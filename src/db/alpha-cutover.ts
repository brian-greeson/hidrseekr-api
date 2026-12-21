// One deployment only. Remove this module after the verified alpha cutover.
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Client } from "pg";
import { inspectSchema } from "./validate.js";

const previous = [
  "1fa175b118dcd61cb764fed91bb3d67d860be9d4bb4c4fee283088539971005f",
  "8dae6f3afbc640d825a1007484b369516b62c6b28c7dd46026b53395ef49a4a9",
];

export async function alphaCutover(client: Client) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL search_path TO public");
    await client.query("SET LOCAL lock_timeout TO '10s'");
    await client.query("SELECT pg_advisory_xact_lock(17353214)");
    const {
      rows: [target],
    } = await client.query(`SELECT current_database() AS db,
      to_regclass('public.phase1_games') AS games, to_regclass('public.phase1_players') AS players`);
    if (target.games || target.players) {
      if (target.db !== "hidrseekr" || !target.games || !target.players)
        throw Error("Unexpected alpha database");
      await client.query(
        "LOCK TABLE public.__hidrseekr_migrations, public.phase1_games, public.phase1_players IN ACCESS EXCLUSIVE MODE",
      );
      const { rows } = await client.query(
        "SELECT hash FROM public.__hidrseekr_migrations ORDER BY id",
      );
      if (rows.length !== previous.length || rows.some((row, i) => row.hash !== previous[i]))
        throw Error("Unexpected alpha ledger");
      const files = readMigrationFiles({ migrationsFolder: "./drizzle" });
      const initial = files[0];
      if (!initial || files.length !== 1) throw Error("Expected only the new baseline");
      for (const statement of initial.sql) await client.query(statement);
      const layout = await inspectSchema(drizzle(client));
      if (layout.status !== "ready") throw Error(layout.problem ?? "Missing new tables");
      // Test actual writes without leaving a fake game in history.
      await client.query("SAVEPOINT probe");
      const {
        rows: [game],
      } = await client.query(`INSERT INTO games VALUES
        (gen_random_uuid(),1,now()-interval '2 seconds',now(),2,'finished') RETURNING id`);
      await client.query("INSERT INTO game_players VALUES ($1,1,NULL,1,1000),($1,2,NULL,1,1000)", [
        game.id,
      ]);
      await client.query(
        `INSERT INTO rounds VALUES
        ($1,1,1,now()-interval '2 seconds',now()-interval '1 second','completed',1000),
        ($1,2,2,now()-interval '1 second',now(),'completed',1000)`,
        [game.id],
      );
      await client.query("ROLLBACK TO SAVEPOINT probe");
      await client.query(
        "DROP TABLE public.phase1_players, public.phase1_games, public.__hidrseekr_migrations",
      );
      await client.query(
        "CREATE TABLE public.__hidrseekr_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)",
      );
      await client.query(
        "INSERT INTO public.__hidrseekr_migrations(hash,created_at) VALUES ($1,$2)",
        [initial.hash, initial.folderMillis],
      );
      console.log("Verified alpha baseline and two-round write");
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
