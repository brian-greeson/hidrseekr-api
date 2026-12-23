import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
// This test creates its own PostgreSQL cluster and never reads DATABASE_URL.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Client } from "pg";
import journal from "../drizzle/meta/_journal.json" with { type: "json" };
import { createRelayServer } from "../dist/src/relay.js";
import { Sessions } from "../dist/src/sessions.js";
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
  const migrate = () =>
    execFileSync(process.execPath, ["dist/src/migrate.js"], {
      env: { ...process.env, DATABASE_URL: url },
      encoding: "utf8",
      stdio: "pipe",
    });
  cookie = (await call("login", { password: process.env.ADMIN_PASSWORD })).headers
    .get("set-cookie")
    .split(";")[0];
  assert.equal((await db()).status, "empty");
  const count = journal.entries.length;
  assert.ok(migrate().includes(`Applied ${count} migrations, verified ${count}.`));
  assert.equal((await db()).status, "ready");
  history = new History(url);
  // Exercise the relay's actual archive callback, including role changes.
  let now = 0,
    game;
  const sessions = new Sessions(
    () => now,
    (summary) => {
      game = summary;
      history.save(summary);
    },
  );
  const phone = () => ({
    open: true,
    ip: "127.0.0.1",
    transit: 0,
    send() {},
    error(code) {
      assert.fail(code);
    },
    socket: { close() {} },
  });
  const host = phone(),
    friend = phone();
  sessions.handle(host, { type: "create", protocolVersion: 3, consent: true, hide: gameRules, name: "First" }, now);
  const session = host.session;
  sessions.handle(friend, { type: "join", protocolVersion: 3, consent: true, code: session.code, name: "Second" }, now);
  const input = (phone, action, extra = {}) => {
    const role = phone === session.host ? "host" : "seeker";
    sessions.handle(
      phone,
      {
        type: "input",
        sessionId: session.id,
        roundId: session.game.roundId,
        seq: session.game.next[role],
        payload: { action, ...extra },
      },
      now,
    );
  };
  input(host, "headStart", { minutes: 0 });
  for (const player of [host, friend]) input(player, "source", { source: "Manual" });
  for (const duration of [1999, 2200, 1001]) {
    if (session.game.status === "complete") input(host, "nextRound");
    now += 100;
    input(session.host, "start");
    now += duration;
    session.game.tick(now);
    session.game.scoring.freeze(session.game.questions.elapsedMs, now);
    session.game.find = { id: "found", status: "pending" };
    now += 500;
    input(session.host, "confirmFind", { findId: "found" });
  }
  input(host, "endGame");
  assert.equal(game.reason, "finished");
  for (let i = 0; i < 50 && !(await db()).counts.games; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual((await db()).counts, { games: 1, players: 2, rounds: 3 });
  assert.equal(await history.save(game), true, "an archive retry after commit must succeed");
  assert.deepEqual((await db()).counts, { games: 1, players: 2, rounds: 3 });
  const players = async () => (await (await call("database?table=players")).json()).rows;
  assert.deepEqual(
    (await players()).map((p) => [p.player_name, Number(p.hiding_ms), p.messages]),
    [
      ["Player-1", 3000, 9],
      ["Player-2", 2200, 3],
    ],
  );
  const rows = (await (await call("database?table=rounds")).json()).rows;
  assert.deepEqual(
    rows.map((r) => [r.hider_number, Number(r.hiding_ms)]),
    [
      [1, 1999],
      [2, 2200],
      [1, 1001],
    ],
  );
  const user = (await client.query("INSERT INTO users DEFAULT VALUES RETURNING id")).rows[0].id;
  await client.query("INSERT INTO user_identities VALUES ('apple','abc',$1), ('other','abc',$1)", [
    user,
  ]);
  await assert.rejects(
    client.query("INSERT INTO user_identities SELECT 'apple','abc',id FROM users"),
    /duplicate key/,
  );
  await client.query("INSERT INTO user_profiles(user_id,display_name) VALUES ($1,'Avery')", [user]);
  await client.query("UPDATE game_players SET user_id=$1 WHERE player_number=1", [user]);
  assert.equal((await players())[0].player_name, "Avery");
  await client.query("UPDATE user_profiles SET display_name='Sam'");
  assert.equal((await players())[0].player_name, "Sam");
  assert.equal(Number((await players())[0].hiding_ms), 3000);
  await assert.rejects(client.query("UPDATE rounds SET hider_number=3"), /foreign key/);
  await assert.rejects(client.query("UPDATE rounds SET hiding_ms=-1"), /check constraint/);
  await assert.rejects(
    client.query("UPDATE rounds SET ended_at=started_at - interval '1 second'"),
    /check constraint/,
  );
  history.save({ ...game, id: randomUUID(), rounds: [{ ...game.rounds[0], hider: 3 }] });
  for (let i = 0; i < 50 && !(await history.inspect("games", 0)).failedWrites; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.equal((await history.inspect("games", 0)).failedWrites, 1);
  assert.deepEqual((await db()).counts, { games: 1, players: 2, rounds: 3 });
  assert.ok(migrate().includes(`Applied 0 migrations, verified ${count}.`));
  async function rejectDrift(change, message, repair) {
    await client.query("ALTER TABLE game_players " + change);
    assert.throws(migrate, message);
    assert.equal((await db()).status, "unknown");
    await client.query("ALTER TABLE game_players " + repair);
    assert.equal((await db()).status, "ready");
  }
  await rejectDrift(
    "ALTER COLUMN messages TYPE bigint",
    /Incompatible column game_players.messages/,
    "ALTER COLUMN messages TYPE integer",
  );
  await rejectDrift(
    "ADD COLUMN extra integer NOT NULL DEFAULT 0",
    /Unexpected required column/,
    "DROP COLUMN extra",
  );
  await rejectDrift(
    "ALTER COLUMN messages DROP NOT NULL",
    /Incompatible column game_players.messages/,
    "ALTER COLUMN messages SET NOT NULL",
  );
  await rejectDrift(
    "ADD CONSTRAINT positive CHECK (messages > 0)",
    /Incompatible constraints/,
    "DROP CONSTRAINT positive",
  );
  await client.query("UPDATE __hidrseekr_migrations SET hash='changed'");
  assert.throws(migrate, /Migration history differs/);
  console.log("Passed fresh migration, replay, history, profiles, rollback and schema drift checks");
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await history?.close();
  await client.end();
  if (running) execFileSync("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  rmSync(root, { recursive: true, force: true });
}
