// import type { IncomingMessage, Server } from "node:http";
// import { WebSocketServer } from "ws";
// import { authenticateAccessToken } from "../services/authService.js";
// import { unauthorized } from "../domain/errors.js";
// import type { PlayerProfile, RealtimeEventEnvelope } from "../domain/types.js";
// import { getGameState } from "../services/gameService.js";

// type Client = {
//   gameId: string;
//   player: PlayerProfile;
//   socket: import("ws").WebSocket;
// };

// export function attachRealtimeServer(server: Server) {
//   const wss = new WebSocketServer({ noServer: true });
//   const clients = new Set<Client>();

//   server.on("upgrade", async (request, socket, head) => {
//     try {
//       const url = new URL(request.url ?? "", "http://localhost");
//       if (url.pathname !== "/v1/realtime") {
//         socket.destroy();
//         return;
//       }
//       const gameId = url.searchParams.get("game_id");
//       if (!gameId) {
//         throw unauthorized("game_id is required.");
//       }
//       const player = await authenticateUpgrade(request);
//       await getGameState(gameId, player.player_id);
//       wss.handleUpgrade(request, socket, head, (ws) => {
//         const client = { gameId, player, socket: ws };
//         clients.add(client);
//         ws.on("close", () => clients.delete(client));
//       });
//     } catch {
//       socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
//       socket.destroy();
//     }
//   });

//   const unsubscribe = onRealtimeEvent((event, aggregate) => {
//     for (const client of clients) {
//       if (client.gameId !== event.game_id || !isVisibleToClient(event, aggregate, client.player.player_id)) {
//         continue;
//       }
//       if (client.socket.readyState === client.socket.OPEN) {
//         client.socket.send(JSON.stringify(event));
//       }
//     }
//   });

//   return {
//     close: () => {
//       unsubscribe();
//       wss.close();
//     },
//   };
// }

// async function authenticateUpgrade(request: IncomingMessage): Promise<PlayerProfile> {
//   const header = request.headers.authorization;
//   const value = Array.isArray(header) ? header[0] : header;
//   const match = /^Bearer\s+(.+)$/i.exec(value ?? "");
//   if (!match?.[1]) {
//     throw unauthorized();
//   }
//   return authenticateAccessToken(match[1]);
// }

// function isVisibleToClient(event: RealtimeEventEnvelope, aggregate: GameAggregate, viewerPlayerId: string): boolean {
//   try {
//     serializeGameState(aggregate, viewerPlayerId, event.occurred_at);
//   } catch {
//     return false;
//   }

//   const viewerRole = aggregate.current_round_id
//     ? aggregate.rounds.find((round) => round.round_id === aggregate.current_round_id)?.hider_player_id === viewerPlayerId
//       ? "hider"
//       : "seeker"
//     : "lobby";

//   if (
//     event.type === "hider.zone.updated" ||
//     event.type === "hider.breach.warning" ||
//     event.type === "hider.breach.countdown_started" ||
//     event.type === "hider.breach.cleared" ||
//     event.type === "curse.earned"
//   ) {
//     return viewerRole === "hider";
//   }

//   if (event.type === "player.location_public_updated") {
//     const payload = event.payload as { player_id?: string; round_role?: string };
//     if (payload.round_role === "hider") {
//       return payload.player_id === viewerPlayerId;
//     }
//     if (payload.round_role === "seeker") {
//       return viewerRole === "seeker";
//     }
//   }

//   return true;
// }
