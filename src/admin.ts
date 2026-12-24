import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import express from "express";
import type { Sessions } from "./sessions.js";
import type { Client } from "./relay.js";
import type { History } from "./history.js";

const digest = (text: string) => createHash("sha256").update(text).digest();

export function adminRouter(
  sessions: Sessions,
  clients: Map<string, Client>,
  history: History,
  now: () => number,
) {
  const router = express.Router();
  const started = now();
  const password = process.env.ADMIN_PASSWORD;
  const logins = new Map<string, number>();
  const failures: number[] = [];
  router.use((req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
      "Referrer-Policy": "no-referrer",
    });
    if (
      req.method === "POST" &&
      (req.get("X-Admin") !== "1" ||
        !req.is("application/json") ||
        (req.get("Sec-Fetch-Site") && req.get("Sec-Fetch-Site") !== "same-origin"))
    )
      return res.sendStatus(403);
    next();
  });
  router.use(express.static("admin", { redirect: false, index: false }));
  router.get("/", (_req, res) => res.sendFile("index.html", { root: "admin" }));
  router.use(express.json({ limit: "2kb" }));
  router.use((req, res, next) => {
    if (!password) return res.sendStatus(503);
    const t = now();
    for (const [id, end] of logins) if (end <= t) logins.delete(id);
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)hsAdmin=([a-f0-9]{64})(?:;|$)/)?.[1] ?? "";
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(req.hostname);
    const options = { httpOnly: true, sameSite: "strict" as const, secure: !local, path: "/admin" };
    if (req.method === "POST" && req.path === "/login") {
      while (failures.length && failures[0]! <= t - 60000) failures.shift();
      if (failures.length >= 8) return res.sendStatus(429);
      if (
        typeof req.body?.password !== "string" ||
        !timingSafeEqual(digest(password), digest(req.body.password))
      ) {
        failures.push(t);
        return res.sendStatus(401);
      }
      logins.delete(cookie);
      if (logins.size >= 32) logins.delete(logins.keys().next().value!);
      const id = randomBytes(32).toString("hex");
      logins.set(id, t + 3600000);
      return res.cookie("hsAdmin", id, { ...options, maxAge: 3600000 }).sendStatus(204);
    }
    if (!logins.has(cookie)) return res.sendStatus(401);
    if (req.method === "POST" && req.path === "/logout") {
      logins.delete(cookie);
      return res.clearCookie("hsAdmin", options).sendStatus(204);
    }
    next();
  });
  router.get("/overview", (_req, res) => {
    const active = Array.from(clients.values(), (c) => ({
      id: c.id,
      game: c.session?.id,
      role: !c.session
        ? "unpaired"
        : c.session.host === c
          ? "host"
          : c.session.seeker === c
            ? "seeker"
            : "pending",
    }));
    res.json({ ...sessions.overview(), clients: active, started, now: now() });
  });
  router.get("/games/:id", (req, res) => {
    const detail = sessions.detail(req.params.id);
    if (!detail) return res.sendStatus(404);
    res.json(detail);
  });
  router.post("/games/:id/end", (req, res) =>
    res.sendStatus(sessions.stop(req.params.id) ? 204 : 404),
  );
  router.post("/clients/:id/disconnect", (req, res) => {
    const client = clients.get(req.params.id);
    if (!client) return res.sendStatus(404);
    client.socket.close(1008, "disconnected");
    res.sendStatus(204);
  });
  router.get("/cache", async (_req, res) => {
    res.json(await sessions.cacheStatus());
  });
  router.post("/cache/clear", async (req, res) => {
    if (typeof req.body?.preview !== "string") return res.sendStatus(400);
    const result = await sessions.clearStale(req.body.preview);
    if (!result) return res.sendStatus(409);
    res.json(result);
  });
  router.get("/database", async (req, res) => {
    const page = Number(req.query.page ?? 0);
    if (!Number.isInteger(page) || page < 0 || page > 100000) return res.sendStatus(400);
    res.json(
      await history.inspect(
        req.query.table === "players" || req.query.table === "rounds" ? req.query.table : "games",
        page,
      ),
    );
  });
  const handleError: express.ErrorRequestHandler = (_err, _req, res, _next) => {
    res.sendStatus(500);
  };
  router.use(handleError);
  return router;
}
