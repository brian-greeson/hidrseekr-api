import { randomUUID } from "node:crypto";
import express from "express";
import sharp from "sharp";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import type { Sessions } from "./sessions.js";

export interface PhotoStore {
  put(key: string, jpeg: Buffer): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  remove(key: string): Promise<void>;
}

export function spaces(): PhotoStore | undefined {
  const {
    S3_BUCKET: Bucket,
    S3_URL: endpoint,
    S3_ACCESS_KEY: accessKeyId,
    S3_SECRET_KEY: secretAccessKey,
  } = process.env;
  if (!Bucket || !endpoint || !accessKeyId || !secretAccessKey) return;
  const client = new S3Client({
    endpoint,
    region: "sfo3",
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return {
    async put(Key, Body) {
      await client.send(
        new PutObjectCommand({
          Bucket,
          Key,
          Body,
          ACL: "private",
          ContentType: "image/jpeg",
          CacheControl: "private, no-store",
        }),
      );
    },
    async get(Key) {
      const result = await client.send(new GetObjectCommand({ Bucket, Key }));
      return result.Body!.transformToByteArray();
    },
    async remove(Key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key }));
    },
  };
}

export async function discard(store: PhotoStore, key: string) {
  for (let i = 0; i < 3; i++) {
    try {
      await store.remove(key);
      return;
    } catch {
      if (i < 2) await new Promise((resolve) => setTimeout(resolve, 1000 * (i + 1)));
    }
  }
  console.warn("Question photo cleanup failed after retries");
}

export function photoRouter(sessions: Sessions, now: () => number) {
  const router = express.Router();
  const path = "/photos/:session/:round/:id";
  const store = sessions.store;
  const finding = new WeakSet<object>();
  const uploading = new Set<string>();
  router.all(path, (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    const s = sessions.photoSession(req.params.session);
    const auth = req.get("Authorization");
    const writer = req.params.id === "find" ? "seeker" : "host";
    if (
      !s ||
      String(s.game.roundId) !== req.params.round ||
      (req.method === "GET"
        ? ![s.tokens.host, s.tokens.seeker].some((token) => auth === "Bearer " + token)
        : auth !== "Bearer " + s.tokens[writer])
    )
      return res.sendStatus(403);
    if (!store) return res.sendStatus(503);
    if (req.method === "PUT" && req.params.id === "find") {
      const game = s.game;
      const received = now();
      game.tick(received);
      if (!game.canFind || finding.has(game.questions)) return res.sendStatus(409);
      const round = game.questions;
      finding.add(round);
      game.scoring.freeze(round.elapsedMs, received);
      res.once("close", () => {
        finding.delete(round);
        if (round === game.questions && game.find?.status !== "pending") game.scoring.release();
      });
    }
    next();
  });
  router.get(path, async (req, res) => {
    const s = sessions.photoSession(req.params.session);
    const key = s?.photos.get(req.params.id);
    if (!s || !key || !store) return res.sendStatus(404);
    try {
      const bytes = await store.get(key);
      if (s.photos.get(req.params.id) !== key) return res.sendStatus(404);
      res.type("image/jpeg").send(Buffer.from(bytes));
    } catch {
      res.sendStatus(503);
    }
  });
  router.put(path, express.raw({ type: "image/jpeg", limit: 1000000 }), async (req, res) => {
    const { session, round, id } = req.params;
    const isFind = id === "find";
    const lock = session + "/" + round + "/" + id;
    const s = sessions.photoSession(session);
    if (
      !s ||
      !store ||
      String(s.game.roundId) !== round ||
      (isFind ? !s.game.canFind : !s.game.questions.isPhoto(id)) ||
      s.game.status !== "playing" ||
      uploading.has(lock)
    )
      return res.sendStatus(409);
    if (!Buffer.isBuffer(req.body) || req.body[0] !== 255 || req.body[1] !== 216)
      return res.sendStatus(400);
    const env = process.env.NODE_ENV === "production" ? "production" : "local";
    const key = `question-photos/${env}/${session}/${round}/${randomUUID()}.jpg`;
    uploading.add(lock);
    try {
      const jpeg = await sharp(req.body, { limitInputPixels: 2048 ** 2 })
        .rotate()
        .resize(2048, 2048, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 90 })
        .toBuffer()
        .catch(() => null);
      if (!jpeg) return res.sendStatus(400);
      await store.put(key, jpeg);
      const time = now();
      s.game.tick(time);
      if (
        (isFind && res.destroyed) ||
        sessions.photoSession(session) !== s ||
        s.game.status !== "playing" ||
        String(s.game.roundId) !== round ||
        (isFind ? !s.game.canFind : !s.game.questions.answer(s.game.engine, id, "photo", time))
      ) {
        void discard(store, key);
        return res.sendStatus(409);
      }
      const photoId = isFind ? randomUUID() : id;
      if (isFind) s.game.find = { id: photoId, status: "pending" };
      s.photos.set(photoId, key);
      s.checkpoint(time);
      s.publish(time);
      s.afterSave(()=>res.sendStatus(201));
    } catch {
      void discard(store, key);
      res.sendStatus(503);
    } finally {
      uploading.delete(lock);
    }
  });
  return router;
}
