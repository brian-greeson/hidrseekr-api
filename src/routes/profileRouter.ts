import { Router } from 'express';
import { getAuth } from './context.js';
import { getProfile, updateProfile } from '../services/profileService.js';
import { parseOrThrow } from '../domain/validation.js';
import { patchMeSchema } from '../validation/profileValidators.js';

const profileRouter = Router();
profileRouter.get(
  "/profile",
  async (req, res) => {
    const player = getAuth(req);
    res.status(200).json({ profile: await getProfile(player.player_id) });
  }
);

profileRouter.patch(
  "/profile",
  async (req, res) => {
    const player = getAuth(req);
    const input = parseOrThrow(patchMeSchema, req.body);
    res.status(200).json({ profile: await updateProfile(player.player_id, input) });
  });

export default profileRouter;