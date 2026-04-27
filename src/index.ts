import { createServer } from "node:http";
import { createApp } from "./app.js";
import { config } from "./config.js";
// import { attachRealtimeServer } from "./realtime/realtimeServer.js";
// import { startScheduler } from "./services/scheduler.js";

const app = createApp();
const server = createServer(app);
// attachRealtimeServer(server);
// startScheduler();

server.listen(config.port, () => {
  console.log(`HidrSeekr API listening on :${config.port}`);
});
