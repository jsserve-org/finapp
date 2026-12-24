import { z } from "zod";

// Published in this repository's history, so anyone can use them.
const publicSecrets = ["0000000000000000000000000000000000000000000000000000000000000001", "replace-with-another-long-random-secret"];

export const configSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_API_URL: z.string().url().default("http://localhost:3000"),
  CONVEX_URL: z.string().url().default("http://localhost:3210"),
  PUBLIC_CONVEX_URL: z.string().url().default("http://localhost:3210"),
  API_SERVICE_SECRET: z.string().min(32).refine((value) => !publicSecrets.includes(value), "Generate a private value with: openssl rand -hex 32"),
  ALLOW_REGISTRATION: z.string().default("false").transform((value) => value === "true"),
  API_VERSION: z.string().default("0.6.12"),
  SYNC_PROTOCOL_VERSION: z.coerce.number().int().positive().default(2),
  MINIMUM_APP_VERSION: z.string().default("0.4.0"),
  LATEST_APP_VERSION: z.string().default("0.6.12"),
});

export const config = configSchema.parse(process.env);
