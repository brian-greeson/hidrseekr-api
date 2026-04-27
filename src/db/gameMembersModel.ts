import { and, eq } from 'drizzle-orm';
import { db } from './client.js';
import { gameMembers } from './schema.js';

export async function deleteGameMember(where: { gameId: string, playerId: string }) {
  await db.delete(gameMembers).where(and(eq(gameMembers.gameId, where.gameId), eq(gameMembers.playerId, where.playerId)));
  
}