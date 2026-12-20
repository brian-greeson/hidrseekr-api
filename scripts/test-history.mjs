// This test creates its own PostgreSQL cluster and never reads DATABASE_URL.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Client } from "pg";
import { createRelayServer } from "../dist/src/relay.js";
import { History } from "../dist/src/history.js";
import { randomUUID } from "node:crypto";

const root = mkdtempSync("/tmp/hs-db-");
const data = root + "/pg";
const url = "postgresql://relaytest@localhost/postgres?host=" + encodeURIComponent(root);
const client = new Client({ connectionString: url });
let running = false,
  server,
  history;
try {
  execFileSync("initdb", [
    "-D",
    data,
    "-U",
    "relaytest",
    "--auth=trust",
    "--no-locale",
    "-E",
    "UTF8",
  ]);
  execFileSync("pg_ctl", [
    "-D",
    data,
    "-l",
    root + "/log",
    "-o",
    "-c listen_addresses='' -k " + root,
    "-w",
    "start",
  ]);
  running = true;
  await client.connect();
  assert.equal(
    (await client.query("show data_directory")).rows[0].data_directory.replace(/^\/private/, ""),
    data,
  );
  process.env.ADMIN_PASSWORD = randomUUID();
  process.env.DATABASE_URL = url;
  server = createRelayServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/admin/";
  let cookie = "";
  const call = (path, body) =>
    fetch(base + path, {
      headers: { "content-type": "application/json", "x-admin": "1", cookie },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
  const db = async () => (await call("database")).json();
  const setup = async (mode = "legacy", confirm = "RESET") =>
    (await call("database/setup", { mode, confirm })).status;
  assert.equal(await setup(), 401);
  cookie = (await call("login", { password: process.env.ADMIN_PASSWORD })).headers
    .get("set-cookie")
    .split(";")[0];
  assert.equal((await db()).status, "empty");
  assert.equal(await setup(), 409);
  assert.equal(await setup("empty", "CREATE"), 204);
  assert.equal((await db()).status, "ready");
  await client.query(`
    DROP TABLE phase1_players, phase1_games;
    CREATE TABLE players(player_id uuid,apple_subject text,display_name text,avatar_url text,notification_preferences jsonb,email text,created_at timestamp,updated_at timestamp,last_login timestamp);
    INSERT INTO players(display_name) VALUES ('test');
    CREATE TABLE keep_me(id int);
    CREATE TABLE player_passwords(player_id uuid,password text,created_at timestamp,updated_at timestamp);
    CREATE TABLE app_sessions(session_id uuid,player_id uuid,expires_at timestamp,created_at timestamp);
    CREATE TABLE game_members(game_id uuid,player_id uuid,joined_at timestamp);
    CREATE TABLE rounds(game_id uuid,hider_id uuid,hider_score int,round_start timestamp,round_end timestamp,created_at timestamp,updated_at timestamp);
    CREATE TABLE games(game_id uuid,title text,invite_code text,invite_token text,invite_link text,host_id uuid,state text,"currentRoundId" uuid,game_end timestamp,game_start timestamp,rules jsonb,rules_schema int,created_at timestamp,updated_at timestamp,location text);
  `);
  assert.equal((await db()).status, "unknown");
  assert.equal(await setup(), 409);
  await client.query(
    "CREATE TABLE migration_locks(id int,note text); CREATE VIEW guard AS SELECT * FROM players",
  );
  assert.equal((await db()).status, "legacy");
  assert.equal(await setup("legacy", ""), 400);
  assert.equal(await setup(), 500);
  assert.equal((await client.query("select * from players")).rowCount, 1);
  await client.query("DROP VIEW guard");
  assert.equal(await setup(), 204);
  assert.equal(await setup(), 409);
  assert.equal((await db()).status, "ready");
  await client.query("SELECT * FROM keep_me");
  assert.equal(
    (await client.query("SELECT to_regclass('public.players') as old")).rows[0].old,
    null,
  );
  history = new History(url);
  history.save({
    id: randomUUID(),
    started: 1000,
    ended: 2000,
    reason: "admin",
    rounds: 2,
    hostMessages: 11,
    seekerMessages: 2,
  });
  for (let i = 0; i < 50 && !(await db()).counts.games; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual((await db()).counts, { games: 1, players: 2 });
  assert.equal((await (await call("database?table=players")).json()).rows[0].messages, 11);
  console.log(
    "Passed isolated setup, legacy detection, rollback, reset, preservation and history checks",
  );
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await history?.close();
  await client.end();
  if (running) execFileSync("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  rmSync(root, { recursive: true, force: true });
}
