import express from "express";

export function createApp(admin?: express.Router, photos?: express.Router) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/up", (_req, res) => {
    res.json({ ok: true });
  });

  if (photos) app.use(photos);
  if (admin) app.use("/admin", admin);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  return app;
}
