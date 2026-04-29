import z from 'zod';
import { secsPerDay } from '../utils/general.js';
import { parseOrThrow } from '../domain/validation.js';

const transportModeSchema = z.enum(["any", "foot", "bike", "car", "transit", "flight"]);

const gameRulesSchema = z.object({
  game_duration_sec: z.number().int().min(1).max(secsPerDay * 5),
  hide_duration_sec: z.number().int().min(1).max(secsPerDay * 5),
  round_duration_sec: z.number().int().min(1).max(secsPerDay * 5),
  // min_distance_from_start_m: z.number().int().min(5).max(50_000),
  // max_hide_distance_from_start_m: z.number().int().min(5).max(4_000_000),
  // allowed_transport_modes: z.array(transportModeSchema).nonempty(),
  // hider_inventory_slots: z.number().int().min(1).max(5),
}).superRefine((data, ctx) => {
  if (data.hide_duration_sec >= data.round_duration_sec) {
    ctx.addIssue({
      code: "custom",
      message: "Hide duration must be less than round duration",
      path: ["hide_duration_sec"],
    });
  }

  if (data.round_duration_sec > data.game_duration_sec) {
    ctx.addIssue({
      code: "custom",
      message: "Round duration must be less than game duration",
      path: ["round_duration_sec"]
    })
  }
})

const coordinateSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

const createGameSchema = z.object({
  title: z.string(),
  start_coordinate: coordinateSchema,
  rules: gameRulesSchema,
});

export function validateCreateGame(createGameData: unknown) {
  return parseOrThrow(createGameSchema, createGameData);
}

const getGameSchema = z.uuid()

export function validateGetGame(getGameData: unknown) {
  return parseOrThrow(getGameSchema, getGameData);
}

const joinGameSchema = z.object({
  gameId: z.uuid(),
  playerId: z.uuid()
});

export function validateJoinGame(joinGameData: unknown) {
  return parseOrThrow(joinGameSchema, joinGameData);
}

const startGameSchema = z.uuid()

export function validateStartGame(startGameData: unknown) {
  return parseOrThrow(startGameSchema, startGameData)
}