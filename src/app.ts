import express from "express";
import { createV1Router, errorHandler } from "./routes/routes.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb", type: "application/json" }));
  app.get("/healthz", (req, res) => {
    console.log(req.headers);
    return res.status(200).json({ ok: true });
  });
  app.use("/v1", createV1Router());
  app.use(errorHandler);
  return app;
}
