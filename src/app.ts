import express, { Request, Response, NextFunction } from "express";
import { createV1Router, errorHandler } from "./routes/routes.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb", type: "application/json" }));
  
  app.use(requestLogger);
  app.get("/v1/up", (req, res) => {
    console.log(req.headers);
    return res.status(200).json({ ok: true });
  });
  app.use("/v1", createV1Router());
  app.use(errorHandler);
  return app;
}


const requestLogger = (req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  console.log(`${req.method} ${req.url}`);
  res.on("finish", () => {
    const duration = Date.now() - start;
    console.log(`${req.method} ${req.url} ${res.statusCode} ${duration}ms`);
  });
  next();

}