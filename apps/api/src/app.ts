import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "hono/bun";
import { HTTPException } from "hono/http-exception";
import { rateLimiter } from "hono-rate-limiter";
import { z } from "zod";
import { config } from "./config";
import { syncRequest } from "./syncRequest";
import { convexMutation, convexQuery, normalizedURL, sha256 } from "./convex";

type Session = { userId: string; username: string; syncSessionId: string; readOnly?: boolean };
type Variables = { sessionToken: string; session: Session };
export const app = new Hono<{ Variables: Variables }>();

app.use("*", async (c, next) => {
  const startedAt = performance.now();
  await next();
  if (c.req.method === "GET" && c.req.path === "/health/live" && c.res.status === 200) return;
  console.log(JSON.stringify({
    event: "request",
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    durationMs: Math.round(performance.now() - startedAt),
  }));
});

app.use("*", bodyLimit({ maxSize: 4 * 1024 * 1024 }));
app.use("/v1/auth/*", bodyLimit({ maxSize: 16 * 1024 }));

const credentials = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,40}$/),
  password: z.string().min(10).max(128),
  convexUrl: z.string().url(),
});

const currency = z.enum(["TWD", "USD", "JPY", "PHP", "EUR", "GBP", "CNY", "HKD", "SGD", "KRW", "AUD", "CAD", "THB", "MYR", "VND", "INR", "IDR"]);
const apiKeyInput = z.object({ name: z.string().trim().min(1).max(80), readOnly: z.boolean().default(false) });
const bill = z.discriminatedUnion("type", [
  z.object({
    id: z.string().uuid().optional(), type: z.literal("oneTime"), name: z.string().trim().min(1).max(120),
    amountMinor: z.number().int().positive(), currency, settlementAmountMinor: z.number().int().positive().optional(), date: z.string().datetime({ offset: true }),
    accountId: z.string().min(1), category: z.string().trim().min(1).max(80).default("Bills"),
  }),
  z.object({
    id: z.string().uuid().optional(), type: z.literal("recurring"), name: z.string().trim().min(1).max(120),
    amountMinor: z.number().int().positive(), currency, frequency: z.enum(["weekly", "everyTwoWeeks", "monthly", "yearly", "everyTwoYears"]),
    nextDate: z.string().datetime({ offset: true }), accountId: z.string().min(1).optional(), category: z.string().trim().min(1).max(80).default("Bills"),
  }),
]);

function requireDeployment(requested: string) {
  if (normalizedURL(requested) !== normalizedURL(config.PUBLIC_CONVEX_URL)) {
    throw new HTTPException(400, { message: "The Convex URL does not belong to this API server" });
  }
}

// The proxy's address when one is in front, because forwarded headers can be forged by the client.
function clientAddress(c: Context) {
  try { return getConnInfo(c).remote.address ?? "unknown"; } catch { return "unknown"; }
}

const tooManyAttempts = { error: "too_many_attempts", message: "Too many attempts. Try again later." };
const registerLimit = rateLimiter({ windowMs: 60 * 60_000, limit: 10, keyGenerator: clientAddress, message: tooManyAttempts });
// Per username as well, so one person's failures don't lock out everyone behind the same proxy.
const loginLimit = rateLimiter({
  windowMs: 15 * 60_000, limit: 10, skipSuccessfulRequests: true, message: tooManyAttempts,
  keyGenerator: async (c) => `${clientAddress(c)}:${credentials.parse(await c.req.json()).username}`,
});

const hashOptions = { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 } as const;
// Verified when the username is unknown, so both failures take the same time.
const unknownUserHash = Bun.password.hash(crypto.randomUUID(), hashOptions);

// Each hash uses 64 MB, so cap how many can run at once.
let activeHashes = 0;
async function withHashSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeHashes >= 4) throw new HTTPException(503, { message: "Server is busy. Try again shortly." });
  activeHashes++;
  try { return await work(); } finally { activeHashes--; }
}

app.get("/health/live", (c) => c.json({ status: "ok" }));
app.get("/v1/config", (c) => c.json({
  registrationEnabled: config.ALLOW_REGISTRATION,
  convexUrl: normalizedURL(config.PUBLIC_CONVEX_URL),
  serverVersion: config.API_VERSION,
  syncProtocolVersion: config.SYNC_PROTOCOL_VERSION,
  minimumAppVersion: config.MINIMUM_APP_VERSION,
  latestAppVersion: config.LATEST_APP_VERSION,
}));
app.get("/health/ready", async (c) => {
  try {
    await convexQuery("system:health", {});
    return c.json({ status: "ready", convexUrl: normalizedURL(config.PUBLIC_CONVEX_URL) });
  } catch { return c.json({ status: "unavailable" }, 503); }
});

app.post("/v1/auth/register", registerLimit, zValidator("json", credentials), async (c) => {
  if (!config.ALLOW_REGISTRATION) throw new HTTPException(403, { message: "Registration is disabled" });
  const body = c.req.valid("json");
  requireDeployment(body.convexUrl);
  const passwordHash = await withHashSlot(() => Bun.password.hash(body.password, hashOptions));
  try { await convexMutation("auth:createUser", { username: body.username, passwordHash }); }
  catch (error) {
    if (error instanceof Error && error.message.includes("USERNAME_TAKEN")) throw new HTTPException(409, { message: "Username is already registered" });
    throw error;
  }
  return c.json({ created: true }, 201);
});

app.post("/v1/auth/login", zValidator("json", credentials), loginLimit, async (c) => {
  const body = c.req.valid("json");
  requireDeployment(body.convexUrl);
  const credential = await convexQuery<{ userId: string; passwordHash: string } | null>("auth:getCredential", { username: body.username });
  const passwordHash = credential?.passwordHash ?? await unknownUserHash;
  const matches = await withHashSlot(() => Bun.password.verify(body.password, passwordHash));
  if (!credential || !matches) throw new HTTPException(401, { message: "Invalid username or password" });
  const token = crypto.randomUUID() + crypto.randomUUID();
  const tokenHash = await sha256(token);
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const context = { apiUrl: normalizedURL(config.PUBLIC_API_URL), convexUrl: normalizedURL(config.PUBLIC_CONVEX_URL) };
  const session = await convexMutation<{ syncSessionId: string }>("auth:createSession", { userId: credential.userId, tokenHash, expiresAt, context });
  return c.json({
    token, user: { username: body.username },
    context: { ...context, syncSessionId: session.syncSessionId, expiresAt: new Date(expiresAt).toISOString() },
  });
});

app.use("/v1/*", async (c, next) => {
  const authorization = c.req.header("authorization");
  if (!authorization?.startsWith("Bearer ")) throw new HTTPException(401, { message: "Missing session" });
  const token = authorization.slice(7);
  const session = await convexQuery<Session | null>("auth:validateSession", { tokenHash: await sha256(token), now: Date.now() });
  if (!session) throw new HTTPException(401, { message: "Session expired" });
  if (session.readOnly && c.req.method !== "GET") throw new HTTPException(403, { message: "This API key is read-only" });
  c.set("sessionToken", token); c.set("session", session); await next();
});

app.post("/v1/auth/logout", async (c) => {
  await convexMutation("auth:revokeSession", { tokenHash: await sha256(c.get("sessionToken")) });
  return c.body(null, 204);
});

app.post("/v1/sync", zValidator("json", syncRequest), async (c) => {
  const body = c.req.valid("json");
  if (body.protocolVersion !== config.SYNC_PROTOCOL_VERSION) {
    throw new HTTPException(426, { message: `Update Ledgerly: this server requires sync protocol ${config.SYNC_PROTOCOL_VERSION}` });
  }
  return c.json(await convexMutation("sync:exchange", { tokenHash: await sha256(c.get("sessionToken")), cursor: body.cursor ?? "0", operations: body.operations ?? [], now: Date.now() }));
});

app.get("/v1/accounts", async (c) => c.json(await convexQuery("bills:listAccounts", { tokenHash: await sha256(c.get("sessionToken")), now: Date.now() })));

app.get("/v1/dashboard", async (c) => c.json(await convexQuery("dashboard:snapshot", { tokenHash: await sha256(c.get("sessionToken")), now: Date.now() })));

app.get("/v1/api-keys", async (c) => c.json(await convexQuery("apiKeys:list", { tokenHash: await sha256(c.get("sessionToken")), now: Date.now() })));

app.post("/v1/api-keys", zValidator("json", apiKeyInput), async (c) => {
  const { name, readOnly } = c.req.valid("json");
  const key = `ledgerly_${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
  const prefix = key.slice(0, 16);
  const record = await convexMutation<{ id: string; name: string; prefix: string; createdAt: number; readOnly: boolean }>("apiKeys:create", {
    tokenHash: await sha256(c.get("sessionToken")), now: Date.now(), name, keyHash: await sha256(key), prefix, readOnly,
  });
  return c.json({ ...record, key }, 201);
});

app.delete("/v1/api-keys/:id", async (c) => {
  await convexMutation("apiKeys:revoke", { tokenHash: await sha256(c.get("sessionToken")), now: Date.now(), id: c.req.param("id") });
  return c.body(null, 204);
});

app.post("/v1/bills", zValidator("json", bill), async (c) => {
  const input = c.req.valid("json");
  const id = input.id ?? crypto.randomUUID();
  const dateFields = input.type === "oneTime"
    ? { ...input, id }
    : { ...input, id, nextDate: (new Date(input.nextDate).getTime() - Date.UTC(2001, 0, 1)) / 1000 };
  try {
    return c.json(await convexMutation("bills:create", { tokenHash: await sha256(c.get("sessionToken")), now: Date.now(), bill: dateFields }), 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("ACCOUNT_NOT_FOUND")) throw new HTTPException(404, { message: "Account not found" });
    if (message.includes("SETTLEMENT_AMOUNT_REQUIRED")) throw new HTTPException(409, { message: "Provide the amount charged in the account currency" });
    throw error;
  }
});

app.onError((error, c) => {
  if (error.message.includes("INVALID_SYNC_VALUE")) return c.json({ error: "Invalid sync record", message: error.message }, 400);
  if (error instanceof HTTPException) return error.getResponse();
  if (error instanceof Error && error.message.includes("FORBIDDEN_API_KEY_MANAGEMENT")) return c.json({ error: "API key management requires a user session" }, 403);
  console.error(JSON.stringify({ event: "request_error", message: error instanceof Error ? error.message : "unknown" }));
  return c.json({ error: "internal_error" }, 500);
});
