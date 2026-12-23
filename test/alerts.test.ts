import gameRules from "../docs/fixtures/rules.json" with { type: "json" };
import { expect, test, vi } from "vitest";
import { Session, Sessions } from "../src/sessions.js";
import type { Client } from "../src/relay.js";
import type { Device } from "../src/alerts.js";

test("only paired background devices receive pushes, with local fallback on rejection", async () => {
  const push = vi.fn(async (_device: Device, _body: string) => true);
  const sessions = new Sessions(Date.now, undefined, undefined, push);
  const send = vi.fn(),
    error = vi.fn();
  const host = { open: true, send, error } as unknown as Client;
  const seeker = { open: true, send: vi.fn() } as unknown as Client;
  const device = { token: "ab".repeat(32), sandbox: true, background: true };
  const registration = { type: "alerts", ...device };
  sessions.handle(host, registration, 0);
  expect(error).toHaveBeenCalledWith("unauthorized");
  const session = new Session(host, "123456", 5000, gameRules, push);
  session.paired = true;
  session.game.sharing = true;
  session.seeker = seeker;
  host.session = seeker.session = session;
  sessions.handle(host, { ...registration, token: "bad" }, 0);
  expect(error).toHaveBeenCalledWith("invalidMessage");
  sessions.handle(host, registration, 0);
  sessions.handle(seeker, { ...registration, background: false }, 0);
  session.publish(0, true);
  const game = session.game;
  expect(game.questions.ask("short")).toBe(true);
  session.publish(100);
  expect(push).toHaveBeenCalledWith(device, "New question.");
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ pushed: true }));
  expect(seeker.send).not.toHaveBeenCalledWith(expect.objectContaining({ pushed: true }));
  session.publish(200);
  session.publish(300, true);
  expect(push).toHaveBeenCalledTimes(1);
  push.mockResolvedValueOnce(false);
  expect(game.questions.answer(game.engine, game.questions.open!.id, "submit", 400)).toBe(true);
  session.publish(400);
  expect(push).toHaveBeenLastCalledWith(device, "Question answered.");
  await vi.waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "sound",
        reason: "Question answered.",
        sessionId: session.id,
        roundId: 1,
      }),
    ),
  );
  expect(push).toHaveBeenCalledTimes(2);
});
