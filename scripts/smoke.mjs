import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
import { once, on } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { WebSocket } from "ws";
import { insideOutline } from "../dist/src/geometry.js";
import { createRelayServer } from "../dist/src/relay.js";
import fixtures from "../docs/fixtures/relay.json" with { type: "json" };

const server = createRelayServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "127.0.0.1:" + server.address().port;
const sockets = new Set();

const watchdog = setTimeout(() => {
  console.error("Smoke timed out");
  process.exit(1);
}, 90000);
function check(ok, label) {
  if (!ok) throw Error(label);
}

async function phone() {
  const socket = new WebSocket("ws://" + base + "/relay");
  sockets.add(socket);
  const inbox = on(socket, "message");
  await once(socket, "open");
  return {
    socket,
    send(type, fields = {}) {
      const data = JSON.stringify({ type, ...fields });
      socket.send(data);
      return Buffer.byteLength(data);
    },
    async read(type) {
      const raw = (await inbox.next()).value[0];
      const m = JSON.parse(raw.toString());
      check(m.type === type, "Expected " + type);
      return { m, size: raw.length };
    },
  };
}

async function run() {
  for (const path of ["/up", "/v1/up", "/missing"]) {
    const res = await fetch("http://" + base + path);
    const missing = path !== "/up";
    check(
      res.status === (missing ? 404 : 200) &&
        isDeepStrictEqual(await res.json(), missing ? { error: "Not found" } : { ok: true }),
      path,
    );
  }
  console.log("Compiled server HTTP checks passed");
  const host = await phone();
  let seeker = await phone();
  host.send("create", { protocolVersion: 3, consent: true, hide: gameRules });
  const { sessionId, code } = (await host.read("created")).m;
  seeker.send("join", { protocolVersion: 3, consent: true, code });
  const { token } = (await seeker.read("paired")).m;
  await host.read("paired");
  let h = 1,
    s = 1,
    seq = 0;
  const input = (socket, payload) =>
    socket.send("input", { sessionId, roundId: 1, seq: socket === host ? h++ : s++, payload });
  async function map() {
    let [{ m: a }, { m: b }] = await Promise.all([host.read("state"), seeker.read("state")]);
    // Private clock, marker and receipt frames can precede the next shared map.
    while (a.seq < b.seq) {
      check(a.seq > seq && !a.payload.points, "unexpected private geometry");
      a = (await host.read("state")).m;
    }
    check(a.seq === b.seq && a.seq > seq, "map order");
    seq = a.seq;
    check(
      isDeepStrictEqual(a.payload.points, b.payload.points) &&
        isDeepStrictEqual(a.payload.zone, b.payload.zone),
      "shared geometry",
    );
    check(
      !("settings" in b.payload || "seeker" in b.payload || "mode" in b.payload),
      "private field",
    );
    return a.payload;
  }
  await map();
  input(host, { action: "headStart", minutes: 0 });
  await map();
  input(host, { action: "start" });
  check((await map()).preparing, "waiting for GPS");
  input(host, fixtures.hostGPS.payload);
  await map();
  input(seeker, fixtures.seekerGPS.payload);
  check((await map()).status === "playing", "start");
  input(host, { ...fixtures.hostGPS.payload, coordinate: [45.5201, -122.62],
    speedMps: 1, capturedMs: fixtures.hostGPS.payload.capturedMs + 1000 });
  // The private moving flag changes before the first shared boundary update.
  const moving = (await host.read("state")).m;
  check(moving.payload.moveClock.moving && !moving.payload.points, "private movement");
  let previous = [];
  for (let i = 0; i < 6; i++) {
    const { points } = await map();
    check(points.length >= 3 && points.every(p => insideOutline(previous, p)), "chase");
    previous = points;
  }
  input(host, { ...fixtures.hostGPS.payload, coordinate: [45.5201,-122.62],
    speedMps: 0, capturedMs: fixtures.hostGPS.payload.capturedMs + 2000 });
  await host.read("state");
  seeker.socket.terminate();
  await host.read("peerStatus");
  seeker = await phone();
  seeker.send("resume", { protocolVersion: 3, sessionId, token });
  check((await seeker.read("resumed")).m.nextSeq === s, "resume sequence");
  await host.read("peerStatus");
  await map();
  const fresh = {
    ...fixtures.hostGPS.payload,
    capturedMs: fixtures.hostGPS.payload.capturedMs + 20000,
  };
  input(host, { ...fresh, speedMps: 0 });
  input(seeker, fresh);
  check((await map()).phase === "endgame", "contact after recovery");
  host.send("leave");
  await seeker.read("ended");
  await host.read("ended");
  console.log("Matched", seq, "server snapshots, GPS recovery and Endgame");
}
try {
  await run();
} finally {
  clearTimeout(watchdog);
  for (const s of sockets) s.terminate();
  server.close();
}
