import { once, on } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { WebSocket } from "ws";
import { createRelayServer } from "../dist/src/relay.js";
import fixtures from "../docs/fixtures/relay.json" with { type: "json" };

const server = createRelayServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "127.0.0.1:" + server.address().port;
const sockets = new Set();
const stats = new Map();
const watchdog = setTimeout(() => {
  console.error("Smoke timed out");
  process.exit(1);
}, 90000);
function check(ok, label) {
  if (!ok) throw Error(label);
}

async function phone() {
  const socket = new WebSocket("ws://" + base + "/v1/relay");
  sockets.add(socket);
  const inbox = on(socket, "message");
  await once(socket, "open");
  return {
    socket,
    send(type, fields = {}) {
      const data = JSON.stringify({ v: 1, type, ...fields });
      socket.send(data);
      return Buffer.byteLength(data);
    },
    async read(type) {
      const raw = (await inbox.next()).value[0];
      const m = JSON.parse(raw.toString());
      check(m.v === 1 && m.type === type, "Expected " + type);
      return { m, size: raw.length };
    },
  };
}

async function measure(label, from, to, message, expected = message) {
  const start = performance.now();
  const sent = from.send(message.type, message);
  const { m, size } = await to.read(expected.type);
  const elapsed = performance.now() - start;
  check(isDeepStrictEqual(m, expected), "Mismatch in " + label);
  const row = stats.get(label) ?? { sent: 0, received: 0, ms: [] };
  row.sent += sent;
  row.received += size;
  row.ms.push(elapsed);
  stats.set(label, row);
}

async function run() {
  for (const path of ["/up", "/v1/up", "/missing"]) {
    const res = await fetch("http://" + base + path);
    const missing = path === "/missing";
    check(
      res.status === (missing ? 404 : 200) &&
        isDeepStrictEqual(await res.json(), missing ? { error: "Not found" } : { ok: true }),
      path,
    );
  }
  console.log("Compiled server HTTP checks passed");
  const host = await phone();
  let seeker = await phone();
  host.send("create");
  const { sessionId, code } = (await host.read("created")).m;
  seeker.send("join", { code });
  const { requestId } = (await seeker.read("pending")).m;
  check((await host.read("joinRequested")).m.requestId === requestId, "Request mismatch");
  host.send("decide", { requestId, approve: true });
  const { token } = (await seeker.read("paired")).m;
  await host.read("paired");
  await host.read("syncRequired");
  let h = 1,
    s = 1;
  const state = () =>
    measure("full state", host, seeker, {
      ...fixtures.state,
      sessionId,
      seq: h++,
      payload: { ...fixtures.state.payload, points },
    });
  const position = (label) =>
    measure(label, seeker, host, { ...fixtures.position, sessionId, seq: s++ });
  const heartbeat = (p) => measure("heartbeat", p, p, fixtures.ping, fixtures.pong);
  let points = [];
  await state();
  function change(i, label) {
    points = fixtures.outline.payload.points.map(([x, y]) => [x + i, y]);
    return measure(label, host, seeker, {
      ...fixtures.outline,
      sessionId,
      seq: h++,
      payload: { ...fixtures.outline.payload, points },
    });
  }
  const start = performance.now();
  for (let i = 0; i < 260; i++) {
    await wait(Math.max(0, start + 250 * i - performance.now()));
    const tasks = [];
    if (i < 240) tasks.push(change(i, "moving outline"));
    if (i % 4 === 0) tasks.push(position(i < 240 ? "moving position" : "quiet position"));
    if (i % 4 === 2) tasks.push(heartbeat(host));
    await Promise.all(tasks);
    if (i % 4 === 2) await heartbeat(seeker);
  }
  await wait(Math.max(0, start + 65000 - performance.now()));
  console.log("Elapsed ms", Math.round(performance.now() - start));
  await change(240, "after quiet");
  const lost = performance.now();
  seeker.socket.terminate();
  check(!(await host.read("peerStatus")).m.connected, "Missing disconnect");
  seeker = await phone();
  seeker.send("resume", { sessionId, token });
  check((await seeker.read("resumed")).m.nextSeq === s, "Wrong next sequence");
  await host.read("peerStatus");
  await host.read("syncRequired");
  await state();
  await position("after resume");
  console.log(
    "Recovery through fresh state and position ms",
    (performance.now() - lost).toFixed(2),
  );
  host.send("leave");
  await seeker.read("ended");
  await host.read("ended");
  for (const [label, { sent, received, ms }] of stats) {
    ms.sort((a, b) => a - b);
    console.log(
      label,
      ms.length,
      sent,
      received,
      ...[0.5, 0.95, 1].map((p) => ms[Math.ceil(p * ms.length) - 1].toFixed(3)),
    );
  }
}
try {
  await run();
} finally {
  clearTimeout(watchdog);
  for (const s of sockets) s.terminate();
  server.close();
}
