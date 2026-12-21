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
  const setup = async (confirm = "CREATE") => (await call("database/setup", { confirm })).status;
  assert.equal(await setup(), 401);
  cookie = (await call("login", { password: process.env.ADMIN_PASSWORD })).headers
    .get("set-cookie")
    .split(";")[0];
  assert.equal((await db()).status, "empty");
  assert.equal(await setup(""), 400);
  assert.equal(await setup(), 204);
  assert.equal((await db()).status, "ready");
  assert.equal(await setup(), 409);
  history = new History(url);
  history.save({
    id: randomUUID(),
    started: 1000,
    ended: 2000,
    reason: "admin",
    rounds: 2,
    players: [{ id: 2, name: "Avery", seconds: 91 }, { id: 1, name: "O’Neil", seconds: 75 }],
    hostMessages: 11,
    seekerMessages: 2,
  });
  for (let i = 0; i < 50 && !(await db()).counts.games; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual((await db()).counts, { games: 1, players: 2 });
  assert.equal((await (await call("database?table=players")).json()).rows[0].messages, 11);
  const result = (await (await call("database?table=players")).json()).rows;
  assert.deepEqual(result.map(p => [p.player_name, p.hiding_seconds]), [["O’Neil",75],["Avery",91]]);
  await client.query("ALTER TABLE phase1_players DROP COLUMN player_name, DROP COLUMN hiding_seconds");
  await client.query((await import("node:fs")).readFileSync(new URL("./scoring.sql", import.meta.url), "utf8"));
  assert.equal((await db()).counts.players, 2);
  console.log("Passed isolated setup, duplicate setup rejection and history checks");
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await history?.close();
  await client.end();
  if (running) execFileSync("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  rmSync(root, { recursive: true, force: true });
}
