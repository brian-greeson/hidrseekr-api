import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().url().default("postgres://postgres:postgres@localhost:5432/hidrseekr"),
  JWT_SECRET: z.string().min(32).default("dev-only-replace-this-secret-32-chars"),
  APPLE_CLIENT_IDS: z.string().default("com.mountainsentry.hidrseekr"),
  INVITE_BASE_URL: z.string().url().default("https://example.com/invite"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
});

const parsed = envSchema.parse(process.env);

export const config = {
  databaseUrl: parsed.DATABASE_URL,
  jwtSecret: parsed.JWT_SECRET,
  appleClientIds: parsed.APPLE_CLIENT_IDS.split(",").map((value) => value.trim()).filter(Boolean),
  inviteBaseUrl: parsed.INVITE_BASE_URL.replace(/\/+$/, ""),
  port: parsed.PORT,
};
