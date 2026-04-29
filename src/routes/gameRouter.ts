import { Router } from 'express';
import { getAuth } from './context.js';
import { createGame, getGameState, joinGame, startGame } from '../services/gameService.js';
import { validateCreateGame, validateGetGame, validateJoinGame, validateStartGame } from '../validation/gameValidators.js';

const gameRouter = Router();


gameRouter.post("/game",
  async (req, res) => {
    const hostPlayer = getAuth(req);
    const createGameData = validateCreateGame(req.body);
    const game = await createGame(hostPlayer, createGameData);
    res.status(201).json({ game });
  });

gameRouter.get("/game/:game_id",
  async (req, res) => {
    const gameId = validateGetGame(req.params.game_id);
    const game = await getGameState(gameId);
    res.status(200).json({ game });
  });

gameRouter.get("/game/join/:gameId",
  async (req, res) => {
    const player = getAuth(req);
    const joinGameData = validateJoinGame({ playerId: player.player_id, gameId: req.params.gameId })
    const game = await joinGame(joinGameData);
    res.status(200).json({ game });
  }
)

gameRouter.post("/game/start/:gameId",
  async (req, res) => {
    const player = getAuth(req);
    const startGameData = validateStartGame(req.params.gameId)
    const game = await startGame(startGameData);
    res.status(200).json({ game });
  }
)

export default gameRouter;