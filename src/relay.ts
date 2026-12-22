import { applePush, type Device } from "./alerts.js";
import { photoRouter, spaces } from "./photos.js";
import { randomUUID } from "node:crypto";
import { adminRouter } from "./admin.js";
import type { Recovery } from "./recovery.js";
import { History } from "./history.js";
import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { createApp } from "./app.js";

import { Sessions, type Session } from "./sessions.js";
import { record, type Message } from "./game.js";

export class Client {
  readonly id = randomUUID();
  session?: Session;
  alerts?: Device;
  transit = 0;
  get open() {
    return this.socket.readyState === WebSocket.OPEN;
  }
  private windowStart = 0;
  private count = 0;

  constructor(
    readonly socket: WebSocket,
    readonly ip: string,
  ) {}

  allow(now: number) {
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.count = 0;
    }
    if (++this.count <= 24) return true;
    this.socket.close(1008, "rateLimited");
    return false;
  }

  send(message: Message) {
    const data = JSON.stringify(message);
    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount + Buffer.byteLength(data) > 65536) {
      this.socket.terminate();
      return;
    }
    this.socket.send(data);
  }

  error(code: string) {
    this.send({ type: "error", code });
  }
}

export function createRelayServer(
  now = () => performance.timeOrigin + performance.now(),
  store = spaces(),
  push = applePush(),
  recovery?: Recovery,
) {
  const clients = new Map<string, Client>();
  const history = new History(process.env.DATABASE_URL);
  const sessions = new Sessions(now, (game) => history.save(game), store, push, recovery);
  let ready = !recovery;
  const restored = sessions
    .restore()
    .then(() => {
      ready = true;
    })
    .catch((error) => {
      sessions.close();
      throw error;
    });
  const server = createServer(
    createApp(adminRouter(sessions, clients, history, now), photoRouter(sessions, now)),
  );
  server.once("close", () => {
    sessions.close();
    void history.close();
  });
  const ws = new WebSocketServer({
    noServer: true,
    maxPayload: 32768,
    perMessageDeflate: false,
    autoPong: false,
  });

  const beats = new Map<WebSocket, { due: number; waiting: boolean }>();
  const timer = setInterval(() => {
    if (!ready) return;
    const t = now();
    sessions.expire(t);
    sessions.tick(t);
    for (const [socket, beat] of beats) {
      if (socket.readyState !== WebSocket.OPEN || t < beat.due) continue;
      if (beat.waiting) socket.terminate();
      else {
        beat.waiting = true;
        beat.due = t + 15000;
        socket.ping();
      }
    }
  }, 50).unref();
  server.once("close", () => clearInterval(timer));
  server.on("upgrade", (req, socket, head) => {
    if (!ready || req.url !== "/relay" || ws.clients.size >= 128) {
      const status = req.url === "/relay" ? "503 Service Unavailable" : "404 Not Found";
      socket.end("HTTP/1.1 " + status + "\r\nConnection: close\r\n\r\n");
      return;
    }
    ws.handleUpgrade(req, socket, head, (socket) => {
      const client = new Client(socket, req.socket.remoteAddress ?? "unknown");
      clients.set(client.id, client);
      const beat = { due: now() + 15000, waiting: false };
      beats.set(socket, beat);
      socket.on("pong", () => {
        if (client.allow(now()) && beat.waiting) {
          client.transit = Math.max(0, (now() - beat.due + 15000) / 2);
          beat.waiting = false;
        }
      });
      socket.once("close", () => {
        clients.delete(client.id);
        beats.delete(socket);
        sessions.disconnect(client, now());
      });
      socket.on("error", () => socket.terminate());
      socket.on("ping", (data) => {
        if (client.allow(now())) socket.pong(data);
      });
      socket.on("message", (data, binary) => {
        if (socket.readyState !== WebSocket.OPEN || !client.allow(now())) return;
        if (binary) return client.error("binary");
        let m: unknown;
        try {
          m = JSON.parse(data.toString());
        } catch {
          return client.error("invalidJson");
        }
        if (!record(m) || typeof m.type !== "string") return client.error("invalidMessage");
        sessions.handle(client, m, now());
      });
    });
  });
  return Object.assign(server, { restored });
}
