import { Recovery } from "./recovery.js";
import { createRelayServer } from "./relay.js";

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

if (!process.env.VALKEY_URL) console.warn("VALKEY_URL missing: active games are memory-only");
if (process.env.VALKEY_URL && !process.env.DATABASE_URL)
  console.warn("DATABASE_URL missing: completed games will wait in Valkey");
const recovery = process.env.VALKEY_URL ? new Recovery(process.env.VALKEY_URL) : undefined;
const relay = createRelayServer(undefined, undefined, undefined, recovery);
await relay.restored;
relay.listen(port, () => {
  console.log(`HidrSeekr API listening on port ${port}`);
});
