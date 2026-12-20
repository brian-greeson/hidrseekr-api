import express from "express";

export function createApp(admin?: express.Router, photos?: express.Router) {
  const app = express();
  app.disable("x-powered-by");

  app.get("/up", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/.well-known/apple-app-site-association", (_req, res) => {
    res.json({
      applinks: {
        details: [
          {
            appIDs: ["27C878UH3T.com.hidrseekr.app"],
            components: [{ "/": "/join/*" }],
          },
        ],
      },
    });
  });

  // Preview crawlers must never redeem an invitation.
  app.get("/join/:code", (req, res) => {
    const { code } = req.params;
    if (!/^[0-9]{6}$/.test(code)) return res.sendStatus(404);
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).type("html")
      .send(`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Join my HidrSeekr game</title>
      <body style="font:18px system-ui;text-align:center;padding:12vh 20px">
      <h1>HidrSeekr</h1><p>You’ve been invited to play as the seeker.</p>
      <a style="display:inline-block;background:#0765d0;color:white;border-radius:16px;padding:14px 24px;text-decoration:none"
        href="hidrseekr://join/${code}">Open in HidrSeekr</a>
      <p>Or enter <b>${code}</b> in Join Game.</p></body></html>`);
  });

  if (photos) app.use(photos);
  if (admin) app.use("/admin", admin);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  return app;
}
