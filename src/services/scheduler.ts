// import { setInterval } from "node:timers";
// import { advanceActiveGames } from "./gameService.js";

// export function startScheduler(intervalMs = 1000) {
//   const timer = setInterval(() => {
//     advanceActiveGames().catch((error) => {
//       console.error("Scheduler tick failed", error);
//     });
//   }, intervalMs);

//   timer.unref();
//   return () => clearInterval(timer);
// }
