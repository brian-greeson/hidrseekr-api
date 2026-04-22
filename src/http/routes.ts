import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { exchangeAppleCredentials, passwordSignup } from "../auth/authService.js";
import { ApiError, notFound } from "../domain/errors.js";
import {
  authAppleExchangeSchema,
  createGameSchema,
  emptyObjectSchema,
  gameRulesPatchSchema,
  joinGameSchema,
  locationHeartbeatSchema,
  parseOrThrow,
  passwordSignupSchema,
  patchMeSchema,
  questionAnswerSchema,
} from "../domain/validation.js";
import { getAuth, requireAuth } from "./context.js";
import {
  answerQuestion,
  confirmFound,
  createGame,
  drawQuestion,
  getGameState,
  joinGame,
  leaveGame,
  patchRules,
  playCurse,
  recordLocation,
  startFoundAttempt,
  startGame,
  startNextRound,
  unlockQuestion,
} from "../services/gameService.js";
import { getProfile, updateProfile } from "../services/profileService.js";

export function createV1Router() {
  const router = Router();

  router.post(
    "/auth/apple/exchange",
    asyncRoute(async (req, res) => {
      const input = parseOrThrow(authAppleExchangeSchema, req.body);
      res.status(200).json(await exchangeAppleCredentials(input));
    }),
  );

  router.post("/auth/login", async (req, res) => {
    // const input = parseOrThrow(authAppleExchangeSchema, req.body);
    console.log("login")
    return res.status(200)
  })

  router.post("/auth/signup",
    async (req, res) => {
      const input = parseOrThrow(passwordSignupSchema, req.body)
      const player = await passwordSignup(input);
      return res.status(200).json({ player });
    }
  )

  router.use(requireAuth);

  router.get(
    "/me",
    async (req, res) => {
      const player = getAuth(req);
      res.status(200).json({ profile: await getProfile(player.player_id) });
    },
  );

  router.patch(
    "/me",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      const input = parseOrThrow(patchMeSchema, req.body);
      res.status(200).json({ profile: await updateProfile(player.player_id, input) });
    }),
  );

  router.post(
    "/games",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      const input = parseOrThrow(createGameSchema, req.body);
      res.status(201).json({ state: await createGame(player, input) });
    }),
  );

  router.get(
    "/games/:game_id",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      res.status(200).json({ state: await getGameState(requiredParam(req, "game_id"), player.player_id) });
    }),
  );

  router.get(
    "/games/:game_id/bootstrap",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      res.status(200).json({ state: await getGameState(requiredParam(req, "game_id"), player.player_id) });
    }),
  );

  router.post(
    "/games/:game_id/join",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      const input = parseOrThrow(joinGameSchema, req.body);
      res.status(200).json({ state: await joinGame(requiredParam(req, "game_id"), player, input) });
    }),
  );

  router.post(
    "/games/:game_id/leave",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      parseOrThrow(emptyObjectSchema, req.body ?? {});
      await leaveGame(requiredParam(req, "game_id"), player.player_id);
      res.status(204).send();
    }),
  );

  router.patch(
    "/games/:game_id/rules",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      const input = parseOrThrow(gameRulesPatchSchema, req.body, "rule_validation_failed");
      res.status(200).json({ state: await patchRules(requiredParam(req, "game_id"), player.player_id, input) });
    }),
  );

  router.post(
    "/games/:game_id/start",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      parseOrThrow(emptyObjectSchema, req.body ?? {});
      res.status(200).json({ state: await startGame(requiredParam(req, "game_id"), player.player_id) });
    }),
  );

  router.post(
    "/games/:game_id/rounds/next",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      parseOrThrow(emptyObjectSchema, req.body ?? {});
      res.status(200).json({ state: await startNextRound(requiredParam(req, "game_id"), player.player_id) });
    }),
  );

  router.post(
    "/rounds/:round_id/locations",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      const input = parseOrThrow(locationHeartbeatSchema, req.body);
      res.status(200).json(await recordLocation(requiredParam(req, "round_id"), player.player_id, input));
    }),
  );

  router.post(
    "/rounds/:round_id/questions/draw",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      parseOrThrow(emptyObjectSchema, req.body ?? {});
      res.status(200).json({ state: await drawQuestion(requiredParam(req, "round_id"), player.player_id) });
    }),
  );

  router.post(
    "/questions/:question_run_id/unlock-checkins",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      const input = parseOrThrow(locationHeartbeatSchema, req.body);
      res.status(200).json(await unlockQuestion(requiredParam(req, "question_run_id"), player.player_id, input));
    }),
  );

  router.post(
    "/questions/:question_run_id/answer",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      const input = parseOrThrow(questionAnswerSchema, req.body);
      res.status(200).json({ state: await answerQuestion(requiredParam(req, "question_run_id"), player.player_id, input.answer) });
    }),
  );

  router.post(
    "/curse-instances/:curse_instance_id/play",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      parseOrThrow(emptyObjectSchema, req.body ?? {});
      res.status(200).json({ state: await playCurse(requiredParam(req, "curse_instance_id"), player.player_id) });
    }),
  );

  router.post(
    "/rounds/:round_id/found-attempts",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      parseOrThrow(emptyObjectSchema, req.body ?? {});
      res.status(200).json({ state: await startFoundAttempt(requiredParam(req, "round_id"), player.player_id) });
    }),
  );

  router.post(
    "/found-attempts/:found_attempt_id/confirm",
    asyncRoute(async (req, res) => {
      const player = getAuth(req);
      parseOrThrow(emptyObjectSchema, req.body ?? {});
      res.status(200).json({ state: await confirmFound(requiredParam(req, "found_attempt_id"), player.player_id) });
    }),
  );

  router.use((_req, _res, next) => next(notFound("Endpoint was not found.")));

  return router;
}

export function errorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (error instanceof ApiError) {
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
      },
    });
    return;
  }

  console.error(error);
  res.status(500).json({
    error: {
      code: "invalid_request",
      message: "Internal server error.",
      details: null,
    },
  });
}

function asyncRoute(handler: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };
}

function requiredParam(req: Request, name: string): string {
  const value = req.params[name];
  if (!value || Array.isArray(value)) {
    throw new ApiError(422, "invalid_request", `Missing route parameter ${name}.`);
  }
  return value;
}
