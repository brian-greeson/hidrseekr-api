import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { ApiError } from "../domain/errors.js";
import { requireAuth } from "./context.js";
import authRouter from './authRouter.js';
import profileRouter from './profileRouter.js';
import gameRouter from './gameRouter.js';

export function createV1Router() {
  const router = Router();
  router.use(authRouter);

  router.use(requireAuth);
  router.use(profileRouter);
  router.use(gameRouter);




// router.get(
//   "/games/:game_id/bootstrap",
//   asyncRoute(async (req, res) => {
//     const player = getAuth(req);
//     res.status(200).json({ state: await getGameState(requiredParam(req, "game_id"), player.player_id) });
//   }),
// );

// router.post(
//   "/games/:game_id/join",
//   asyncRoute(async (req, res) => {
//     const player = getAuth(req);
//     const input = parseOrThrow(joinGameSchema, req.body);
//     res.status(200).json({ state: await joinGame(requiredParam(req, "game_id"), player, input) });
//   }),
// );

// router.post(
//   "/games/:game_id/leave",
//   asyncRoute(async (req, res) => {
//     const player = getAuth(req);
//     parseOrThrow(emptyObjectSchema, req.body ?? {});
//     await leaveGame(requiredParam(req, "game_id"), player.player_id);
//     res.status(204).send();
//   }),
// );

// router.patch(
//   "/games/:game_id/rules",
//   asyncRoute(async (req, res) => {
//     const player = getAuth(req);
//     const input = parseOrThrow(gameRulesPatchSchema, req.body, "rule_validation_failed");
//     res.status(200).json({ state: await patchRules(requiredParam(req, "game_id"), player.player_id, input) });
//   }),
// );

// router.post(
//   "/games/:game_id/start",
//   asyncRoute(async (req, res) => {
//     const player = getAuth(req);
//     parseOrThrow(emptyObjectSchema, req.body ?? {});
//     res.status(200).json({ state: await startGame(requiredParam(req, "game_id"), player.player_id) });
//   }),
// );

// router.post(
//   "/games/:game_id/rounds/next",
//   asyncRoute(async (req, res) => {
//     const player = getAuth(req);
//     parseOrThrow(emptyObjectSchema, req.body ?? {});
//     res.status(200).json({ state: await startNextRound(requiredParam(req, "game_id"), player.player_id) });
//   }),
// );

//   router.post(
//     "/rounds/:round_id/locations",
//     asyncRoute(async (req, res) => {
//       const player = getAuth(req);
//       const input = parseOrThrow(locationHeartbeatSchema, req.body);
//       res.status(200).json(await recordLocation(requiredParam(req, "round_id"), player.player_id, input));
//     }),
//   );

//   router.post(
//     "/rounds/:round_id/questions/draw",
//     asyncRoute(async (req, res) => {
//       const player = getAuth(req);
//       parseOrThrow(emptyObjectSchema, req.body ?? {});
//       res.status(200).json({ state: await drawQuestion(requiredParam(req, "round_id"), player.player_id) });
//     }),
//   );

//   router.post(
//     "/questions/:question_run_id/unlock-checkins",
//     asyncRoute(async (req, res) => {
//       const player = getAuth(req);
//       const input = parseOrThrow(locationHeartbeatSchema, req.body);
//       res.status(200).json(await unlockQuestion(requiredParam(req, "question_run_id"), player.player_id, input));
//     }),
//   );

//   router.post(
//     "/questions/:question_run_id/answer",
//     asyncRoute(async (req, res) => {
//       const player = getAuth(req);
//       const input = parseOrThrow(questionAnswerSchema, req.body);
//       res.status(200).json({ state: await answerQuestion(requiredParam(req, "question_run_id"), player.player_id, input.answer) });
//     }),
//   );

//   router.post(
//     "/curse-instances/:curse_instance_id/play",
//     asyncRoute(async (req, res) => {
//       const player = getAuth(req);
//       parseOrThrow(emptyObjectSchema, req.body ?? {});
//       res.status(200).json({ state: await playCurse(requiredParam(req, "curse_instance_id"), player.player_id) });
//     }),
//   );

//   router.post(
//     "/rounds/:round_id/found-attempts",
//     asyncRoute(async (req, res) => {
//       const player = getAuth(req);
//       parseOrThrow(emptyObjectSchema, req.body ?? {});
//       res.status(200).json({ state: await startFoundAttempt(requiredParam(req, "round_id"), player.player_id) });
//     }),
//   );

//   router.post(
//     "/found-attempts/:found_attempt_id/confirm",
//     asyncRoute(async (req, res) => {
//       const player = getAuth(req);
//       parseOrThrow(emptyObjectSchema, req.body ?? {});
//       res.status(200).json({ state: await confirmFound(requiredParam(req, "found_attempt_id"), player.player_id) });
//     }),
//   );

//   router.use((_req, _res, next) => next(notFound("Endpoint was not found.")));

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

// function asyncRoute(handler: (req: Request, res: Response) => Promise<void>) {
//   return (req: Request, res: Response, next: NextFunction) => {
//     handler(req, res).catch(next);
//   };
// }

// function requiredParam(req: Request, name: string): string {
//   const value = req.params[name];
//   if (!value || Array.isArray(value)) {
//     throw new ApiError(422, "invalid_request", `Missing route parameter ${name}.`);
//   }
//   return value;
// }
