import type { NextFunction, Request, Response } from "express";
import { authenticateAccessToken } from "../services/authService.js";
import { unauthorized } from "../domain/errors.js";
import type { PlayerProfile } from "../domain/types.js";

export type AuthenticatedRequest = Request & {
  player: PlayerProfile;
};

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.header("authorization");
    const match = /^Bearer\s+(.+)$/i.exec(header ?? "");
    if (!match?.[1]) {
      throw unauthorized();
    }

    (req as AuthenticatedRequest).player = await authenticateAccessToken(match[1]);
    next();
  } catch (error) {
    next(error);
  }
}

export function getAuth(req: Request): PlayerProfile {
  return (req as AuthenticatedRequest).player;
}
