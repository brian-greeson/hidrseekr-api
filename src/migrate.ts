import { alphaCutover } from "./db/alpha-cutover.js";
import { Client } from "pg";
import { migrateHistory } from "./db/migrations.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required for migrations");
const url = URL.parse(connectionString);
if (!url) throw new Error("Invalid DATABASE_URL");
const ca = process.env.DATABASE_CA_CERT?.replaceAll("\\n", "\n");
if (ca) {
  // pg connection-string SSL options otherwise replace the explicit CA below.
  for (const key of ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey"])
    url.searchParams.delete(key);
}
const client = new Client({
  connectionString: url.href,
  ...(ca && { ssl: { ca, rejectUnauthorized: true } }),
  connectionTimeoutMillis: 15000,
  statement_timeout: 60000,
});
try {
  await client.connect();
  await alphaCutover(client);
  await migrateHistory(client);
} catch (error) {
  // Avoid printing connection strings or query parameters into deployment logs.
  const cause = error instanceof Error && error.cause ? error.cause : error;
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : "unknown";
  console.error(
    "History migration failed",
    code,
    cause instanceof Error ? cause.message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]") : "",
  );
  process.exitCode = 1;
} finally {
  await client.end();
}
