import express from "express";

export function createApp(admin?: express.Router) {
  const app = express();
  app.disable("x-powered-by");

  app.get(["/up", "/v1/up"], (_req, res) => {
    res.json({ ok: true });
  });

  if (admin) app.use("/admin", admin);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  return app;
}
