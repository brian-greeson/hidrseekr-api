import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { generateDrizzleJson } from "drizzle-kit/api";
import { readMigrationFiles } from "drizzle-orm/migrator";
import * as schema from "../src/db/schema.ts";

const files = readMigrationFiles({ migrationsFolder: "./drizzle" });
if (!files.length) throw new Error("Missing migration files");
const index = String(files.length - 1).padStart(4, "0");
const snapshot = JSON.parse(readFileSync(`drizzle/meta/${index}_snapshot.json`, "utf8"));
// Compare the serialized schema, excluding migration lineage and rename hints.
function definition({ id, prevId, _meta, ...rest }) {
  return rest;
}
const current = JSON.parse(JSON.stringify(generateDrizzleJson(schema)));
if (!isDeepStrictEqual(definition(current), definition(snapshot))) {
  throw new Error(
    "Missing migration for src/db/schema.ts. Run npm run db:generate and review the SQL.",
  );
}
