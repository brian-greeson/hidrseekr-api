import { gameMembers, games, players } from './schema.js';

export type InsertPlayer = typeof players.$inferInsert;
export type InsertGame = typeof games.$inferInsert;
export type InsertGameMember = typeof gameMembers.$inferInsert;

export type GameRow = typeof games.$inferSelect;
export type GameMemberRow = typeof gameMembers.$inferSelect
export type PlayerRow = typeof players.$inferSelect