import { createPrivateKey, sign } from "node:crypto";
import { connect, type ClientHttp2Session } from "node:http2";
import type { Game } from "./game.js";

export type Device = { token: string; sandbox: boolean; background: boolean };
export type Push = (device: Device, body: string) => Promise<boolean>;

export class GameEvents {
  private previous?: ReturnType<GameEvents["snapshot"]>;

  private snapshot(game: Game) {
    return {
      round: game.roundId,
      status: game.status,
      phase: game.engine.phase,
      waiting: !!game.headStart,
      question: game.questions.open?.id,
      answers: game.questions.history.length,
      find: game.find?.status,
    };
  }

  change(game: Game, resync: boolean) {
    const old = this.previous;
    const next = (this.previous = this.snapshot(game));
    if (!old || resync) return;
    if (next.round !== old.round) return "A new round is ready.";
    if (next.status === "complete" && old.status !== "complete")
      return "Found confirmed. Round complete.";
    if (old.waiting && !next.waiting) return next.phase === "endgame" ? "Seekers released! Endgame started." : "Seekers released!";
    if (next.phase !== old.phase)
      return next.phase === "endgame" ? "Endgame started." : "Chase started.";
    if (next.status !== old.status) {
      if (next.status === "playing")
        return old.status === "paused" ? "Game resumed." : "Round started.";
      if (next.status === "paused") return "Game paused.";
    }
    if (next.find !== old.find) {
      if (next.find === "pending") return "Found photo ready for review.";
      if (next.find === "rejected") return "Found rejected. Keep playing.";
    }
    if (next.question && next.question !== old.question) return "New question.";
    if (old.question && !next.question)
      return game.questions.result?.id === old.question && game.questions.result.kind === "expired"
        ? "Question expired." : next.answers > old.answers ? "Question answered." : "Question declined.";
  }
}

function encode(value: object) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function applePush(): Push | undefined {
  const { APNS_KEY_ID: kid, APNS_TEAM_ID: iss, APNS_PRIVATE_KEY: pem } = process.env;
  if (!kid || !iss || !pem) return;
  const key = createPrivateKey(pem.replaceAll("\\n", "\n"));
  const connections = new Map<boolean, ClientHttp2Session>();
  let issued = 0;
  let bearer = "";
  return async ({ token, sandbox }, body) => {
    const now = Math.floor(Date.now() / 1000);
    if (now - issued >= 3000) {
      const data = encode({ alg: "ES256", kid }) + "." + encode({ iss, iat: now });
      const signature = sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" });
      bearer = data + "." + signature.toString("base64url");
      issued = now;
    }
    let client = connections.get(sandbox);
    if (!client || client.closed || client.destroyed) {
      const session = connect(
        sandbox ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com",
      );
      session.on("error", () => session.destroy());
      session.setTimeout(60000, () => session.close());
      client = session;
      connections.set(sandbox, session);
    }
    const stream = client.request({
      ":method": "POST",
      ":path": "/3/device/" + token,
      authorization: "bearer " + bearer,
      "apns-topic": "com.hidrseekr.app",
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-expiration": "0",
    });
    return new Promise<boolean>((resolve) => {
      stream.once("response", (headers) => resolve(headers[":status"] === 200));
      stream.once("error", () => resolve(false));
      stream.once("close", () => resolve(false));
      stream.setTimeout(5000, () => stream.destroy());
      stream.resume();
      stream.end(
        JSON.stringify({ aps: { alert: { title: "HidrSeekr", body }, sound: "default" } }),
      );
    });
  };
}
