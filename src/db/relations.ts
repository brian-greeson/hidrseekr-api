import { defineRelations } from 'drizzle-orm';
import * as schema from "./schema.js"

export const relations = defineRelations(schema, (r) => ({
  players: {
    password: r.one.playerPasswords(),
    sessions: r.many.appSessions(),
    games: r.many.games({
      from: r.players.playerId.through(r.gameMembers.playerId),
      to: r.games.gameId.through(r.gameMembers.gameId),
    }),
  },
  games: {
    players: r.many.players(),
  },
  appSessions: {
    player: r.one.players({
      from: r.appSessions.playerId,
      to: r.players.playerId
    })
  },
  playerPasswords: {
    player: r.one.players({
      from: r.playerPasswords.playerId,
      to: r.players.playerId,
    })
  }
}
));