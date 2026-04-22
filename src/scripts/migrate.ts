import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "../db/client.js";

console.log("url: ",process.env.DATABASE_URL);
await migrate(db, { migrationsFolder: "migrations" });
await pool.end();
