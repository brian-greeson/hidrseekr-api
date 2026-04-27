import { GameRow } from '../db/types.js';

export type GameLobbyResponse = {
  rules: unknown;
  title: string | null;
  gameId: string;
  inviteCode: string;
  inviteToken: string;
  inviteLink: string | null;
  createdAt: Date;
  updatedAt: Date;
  state: string;
  currentRoundId: string | null;
  gameEnd: Date | null;
  gameStart: Date | null;
  // startCoordinate: [number, number]; // TODO: Geojson point type
}
export function serializeGameLobby(game: GameRow): GameLobbyResponse {

  const { hostId, rulesSchema, ...rest } = game;
  return {
    ...rest
  }
}

export type GameStateResponse = {
  rules: unknown;
  title: string | null;
  gameId: string;
  inviteCode: string;
  inviteToken: string;
  inviteLink: string | null;
  createdAt: Date;
  updatedAt: Date;
  state: string;
  currentRoundId: string | null;
  gameEnd: Date | null;
  gameStart: Date | null;
  // startCoordinate: [number, number]; // TODO: Geojson point type
  // // Members?
};

export function serializeGameState(game: GameRow): GameStateResponse {
  const { hostId, rulesSchema, ...rest } = game;
  return {
    ...rest
  }
 
}