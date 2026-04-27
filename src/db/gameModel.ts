import { db } from './client.js';
const excludeMetaData = { createdAt: false, updatedAt: false }
export async function getGameById(gameId: string) {
  return await db.query.games.findFirst(
    {
      where: { gameId: gameId },
      with: {
        players: {
          columns: {
            email: false,
            notificationPreferences: false,
            ...excludeMetaData
          }
        }
      }
    })
}
